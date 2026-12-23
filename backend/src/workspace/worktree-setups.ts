import { Inject, Injectable, Optional } from '@nestjs/common';
import { ErrorCode, ProcessState, type WorktreeSetup, WorktreeSetupState } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { STORE, type Store } from '../db/store';
import { ProcessesService } from '../processes/processes.service';

/** Lines of the Setup script the card shows. */
const CARD_LINES = 8;

type Made = { state: 'making' | 'made' | 'failed'; startedAt: string; error: string | null; cancelled: boolean };

/**
 * The Setup card (docs/specs/git-and-diffs.md): where the making of a Session worktree stands, then its Setup script, with
 * the script's last lines and a Cancel that stops it. Kept in memory: after a restart the card shows the script alone.
 */
@Injectable()
export class WorktreeSetups {
  private readonly made = new Map<string, Made>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Optional() @Inject(ProcessesService) private readonly processes?: ProcessesService,
  ) {}

  making(sessionId: string): void {
    this.made.set(sessionId, {
      state: 'making',
      startedAt: new Date().toISOString(),
      error: null,
      cancelled: false,
    });
    this.changed(sessionId);
  }

  done(sessionId: string, error: string | null = null): void {
    const kept = this.made.get(sessionId);
    if (!kept) return;
    kept.state = error === null ? 'made' : 'failed';
    kept.error = error;
    this.changed(sessionId);
  }

  /** The card; null for a Session whose worktree the console has not made since it started. */
  async read(sessionId: string): Promise<WorktreeSetup | null> {
    const kept = this.made.get(sessionId);
    const script = this.processes?.setupStates(sessionId).at(-1) ?? null;
    if (!kept && script === null) return null;
    const startedAt = kept?.startedAt ?? script?.started_at ?? new Date().toISOString();
    const base = { session_id: sessionId, started_at: startedAt, error: kept?.error ?? null };
    if (kept?.state === 'making') return { ...base, state: WorktreeSetupState.Making, script: null, lines: [] };
    if (kept?.state === 'failed') return { ...base, state: WorktreeSetupState.Failed, script: null, lines: [] };
    if (script === null) return { ...base, state: WorktreeSetupState.Done, script: null, lines: [] };
    const running = script.state === ProcessState.Running;
    const output = this.processes ? await this.processes.outputOf(sessionId, script.name, CARD_LINES) : '';
    const lines = output.split('\n').filter(Boolean);
    const state = running
      ? WorktreeSetupState.Setup
      : kept?.cancelled
        ? WorktreeSetupState.Cancelled
        : script.exit_code === 0
          ? WorktreeSetupState.Done
          : WorktreeSetupState.Failed;
    return {
      ...base,
      state,
      script: { process_id: script.id, name: script.name, command: script.command, exit_code: script.exit_code },
      lines,
    };
  }

  /** Stops the running Setup script; a run that waited on it starts. */
  async cancel(sessionId: string): Promise<WorktreeSetup | null> {
    const script = this.processes?.setupStates(sessionId).find((one) => one.state === ProcessState.Running);
    if (!script || !this.processes) throw new ApiError(409, ErrorCode.InvalidState, 'No Setup script is running');
    const kept = this.made.get(sessionId);
    if (kept) kept.cancelled = true;
    else this.made.set(sessionId, { state: 'made', startedAt: script.started_at, error: null, cancelled: true });
    await this.processes.stop(script.id);
    this.changed(sessionId);
    return this.read(sessionId);
  }

  private changed(sessionId: string): void {
    void this.read(sessionId).then((card) => {
      if (card) this.store.emit('worktree_setup.changed', card);
    });
  }
}
