import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type Milestone, MilestoneKind, type MilestonePage, type WsEvent } from '@ops-console/shared';
import { WsHub } from '../common/ws-hub';

/** How many Milestones the daemon keeps; an older cursor answers `reset`. */
export const MILESTONES_KEPT = 1_000;

/**
 * The Milestone feed (docs/specs/mcp-policy.md): a Session's run ended, or it waits for the operator. Kept in memory
 * only, so a cursor carries this start's id and one from an earlier start answers `reset`.
 */
@Injectable()
export class Milestones {
  private readonly boot = randomBytes(4).toString('base64url');
  private readonly kept: Milestone[] = [];
  private seq = 0;

  constructor(@Inject(WsHub) hub: WsHub) {
    hub.tap((event) => {
      const found = milestoneOf(event);
      if (found) this.add(found.kind, found.sessionId, found.detail, event.at);
    });
  }

  add(kind: MilestoneKind, sessionId: string, detail: string, at = new Date().toISOString()): Milestone {
    this.seq += 1;
    const milestone = { cursor: `${this.boot}:${this.seq}`, kind, session_id: sessionId, at, detail };
    this.kept.push(milestone);
    if (this.kept.length > MILESTONES_KEPT) this.kept.splice(0, this.kept.length - MILESTONES_KEPT);
    return milestone;
  }

  /** Those after `cursor`, oldest first; from the oldest kept when there is none or it is stale. */
  after(cursor: string | undefined, limit: number): MilestonePage {
    let start = 0;
    let reset = false;
    if (cursor !== undefined) {
      const [boot, seqText] = cursor.split(':');
      const seq = Number(seqText);
      const oldest = this.kept[0] ? Number(this.kept[0].cursor.split(':')[1]) : this.seq + 1;
      if (boot !== this.boot || !Number.isInteger(seq) || seq > this.seq || seq < oldest - 1) {
        reset = true;
      } else {
        start = seq - oldest + 1;
      }
    }
    const data = this.kept.slice(start, start + limit);
    // Nothing new: the same cursor again, so the next poll asks from the same place.
    const next = data.at(-1)?.cursor ?? (reset ? null : (cursor ?? null));
    return { data, meta: { next_cursor: next, reset } };
  }
}

function milestoneOf(event: WsEvent): { kind: MilestoneKind; sessionId: string; detail: string } | null {
  switch (event.event) {
    case 'session.finished':
      return {
        kind: MilestoneKind.Ended,
        sessionId: event.data.session_id,
        detail: event.data.outcome ?? event.data.status,
      };
    case 'approval.requested':
      return event.data.session_id === null
        ? null
        : { kind: MilestoneKind.NeedsInput, sessionId: event.data.session_id, detail: 'approval' };
    case 'question.asked':
      return { kind: MilestoneKind.NeedsInput, sessionId: event.data.session_id, detail: 'question' };
    case 'secret.requested':
      return { kind: MilestoneKind.NeedsInput, sessionId: event.data.session_id, detail: 'secret' };
    default:
      return null;
  }
}
