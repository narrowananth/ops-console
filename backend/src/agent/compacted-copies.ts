import { Inject, Injectable } from '@nestjs/common';
import { Agent } from '@ops-console/shared';
import { AgentRuntimeSettings } from './agent-runtime-settings';
import { HandoffSettings } from './handoff-settings';
import { type SessionRow, SessionsService } from './sessions.service';
import { Transcripts } from './transcripts';

/** Claude Code compacts this many tokens before the window's end (t3code's `autoCompactThreshold`). */
const COMPACT_RESERVE = 33_000;
/** The prepared copy takes over once the conversation is this close to the compaction point. */
export const APPLY_AT = 0.85;

/** The compacted copies background compaction prepares, as a Claude Code run takes one. */
@Injectable()
export class CompactedCopies {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntimeSettings) private readonly settings: AgentRuntimeSettings,
    @Inject(HandoffSettings) private readonly handoff: HandoffSettings,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
  ) {}

  /** The point Claude Code compacts the Session's conversation at, in tokens. */
  threshold(row: SessionRow): number {
    const window = this.settings.read().auto_compact_window ?? this.handoff.windowOf(row.model);
    return Math.max(window - COMPACT_RESERVE, 1);
  }

  /**
   * The compacted copy the Session's next run starts on, when one is ready, still matches its conversation and the
   * conversation is near its compaction point; the Session moves onto it. Null otherwise. A copy that no longer
   * matches is dropped.
   */
  async take(row: SessionRow, configDir: string): Promise<string | null> {
    if (row.preparedCopy === null || row.preparedFrom === null || row.sdkSessionId === null) return null;
    const [from, at] = row.preparedFrom.split('|');
    const current = await this.transcripts.lastEntry(row.sdkSessionId, configDir);
    if (from !== row.sdkSessionId || current === null || current !== at) {
      this.sessions.write(row.id, { preparedFrom: null, preparedCopy: null });
      return null;
    }
    const context = this.sessions.contextOf(row, Agent.Claude) ?? 0;
    if (context < APPLY_AT * this.threshold(row)) return null;
    if (!(await this.transcripts.exists(row.preparedCopy, configDir))) {
      this.sessions.write(row.id, { preparedFrom: null, preparedCopy: null });
      return null;
    }
    const copy = row.preparedCopy;
    this.sessions.write(row.id, { sdkSessionId: copy, preparedFrom: null, preparedCopy: null });
    return copy;
  }
}
