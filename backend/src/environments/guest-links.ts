import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateGuestProposal,
  ErrorCode,
  GUEST_ATTACHMENT_MAX_BYTES,
  GUEST_IMAGE_TYPES,
  GUEST_LINK_TTL_MS,
  GUEST_PENDING_MAX,
  type GuestProposal,
  GuestProposalState,
  type GuestShare,
  type GuestView,
  RemoteAccessMode,
  withAttachments,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { Attachments } from '../agent/attachments';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { guestProposals, guestShares } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GuestTokens } from '../remote/guest-tokens';
import { RemoteAccess } from '../remote/remote-access.service';
import { messageText } from './environment-host';

type ShareRow = typeof guestShares.$inferSelect;
type ProposalRow = typeof guestProposals.$inferSelect;
type GuestImageType = (typeof GUEST_IMAGE_TYPES)[number];

const storedAttachments = z.array(z.object({ name: z.string(), type: z.string(), size: z.number(), path: z.string() }));

/** A guest sees this many of the Session's newest turns. */
const VIEW_MESSAGES = 200;

const EXTENSION: Record<GuestImageType, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

/** An image's type from its first bytes; null for anything else, whatever its name says. */
export function sniffImage(bytes: Uint8Array): GuestImageType | null {
  const starts = (...expected: number[]) => expected.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif';
  }
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** A guest's file name as shown: its last segment, never a path, a network share or a URL (a drive letter is a path). */
export function guestFileName(name: string): string {
  if (/^(\\\\|\/\/)|^[a-z][a-z0-9+.-]+:/i.test(name.trim())) {
    throw new ApiError(400, ErrorCode.AttachmentRefused, 'An attachment is a file, not a network path or a link');
  }
  const last = name.split(/[\\/]/).pop()?.trim() ?? '';
  if (last === '' || last === '.' || last === '..') {
    throw new ApiError(400, ErrorCode.AttachmentRefused, 'An attachment needs a file name');
  }
  return last.slice(0, 200);
}

/**
 * Guest links: a 24-hour link that lets someone without a Device token watch one Session over Remote access and
 * propose messages, which the operator sends or dismisses. Its Guest token is never stored (`GuestTokens`).
 */
@Injectable()
export class GuestLinks {
  constructor(
    @Inject(GuestTokens) private readonly tokens: GuestTokens,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(RemoteAccess) private readonly remote: RemoteAccess,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
  ) {}

  /** Makes a Guest link to the Session, on the first Remote access address. Remote access must be on. */
  create(sessionId: string): GuestShare {
    const session = this.sessions.get(sessionId);
    const address = this.remote.mode() === RemoteAccessMode.Off ? undefined : this.remote.view(null).addresses[0];
    if (address === undefined) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'Turn Remote access on first: a guest opens the link through it, on your network or tailnet.',
      );
    }
    const id = `gsh_${randomBytes(9).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + GUEST_LINK_TTL_MS).toISOString();
    const row = this.store.write((tx) => tx.insert(guestShares).values({ id, sessionId, expiresAt }).returning().get());
    this.log(sessionId, `share "${session.title}" with a guest until ${expiresAt}`);
    return { ...this.shareView(row), link: `${address}/guest#guest=${this.tokens.token(id)}` };
  }

  list(sessionId: string): GuestShare[] {
    return this.store.db
      .select()
      .from(guestShares)
      .where(eq(guestShares.sessionId, sessionId))
      .all()
      .map((row) => this.shareView(row));
  }

  /** Ends a Guest link at once; its pending proposals stay for the operator. */
  revoke(id: string): GuestShare {
    const row = this.store.db.select().from(guestShares).where(eq(guestShares.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such Guest link');
    const next =
      row.revokedAt !== null
        ? row
        : this.store.write((tx) =>
            tx
              .update(guestShares)
              .set({ revokedAt: new Date().toISOString() })
              .where(eq(guestShares.id, id))
              .returning()
              .get(),
          );
    this.log(row.sessionId, 'revoke a Guest link');
    return this.shareView(next);
  }

  /** What the guest sees: the title, whether it works, and its turns' text. Secrets are masked on the way out. */
  async view(shareId: string): Promise<GuestView> {
    const share = this.live(shareId);
    const session = this.sessions.get(share.sessionId);
    const messages = (await this.runtime.messages(share.sessionId)).slice(-VIEW_MESSAGES);
    return {
      title: session.title,
      working: this.runtime.busy(share.sessionId),
      expires_at: share.expiresAt,
      messages: messages
        .map((message) => ({
          id: message.id,
          role: message.role === 'user' ? ('operator' as const) : ('agent' as const),
          at: message.created_at,
          text: messageText(message),
        }))
        .filter((message) => message.text !== ''),
    };
  }

  /** A guest's proposed message: kept for the operator, its images checked by their first bytes. */
  async propose(shareId: string, input: CreateGuestProposal): Promise<{ id: string }> {
    const share = this.live(shareId);
    const pending = this.store.db
      .select({ id: guestProposals.id })
      .from(guestProposals)
      .where(and(eq(guestProposals.shareId, share.id), eq(guestProposals.state, GuestProposalState.Pending)))
      .all().length;
    if (pending >= GUEST_PENDING_MAX) {
      throw new ApiError(429, ErrorCode.RateLimited, `${GUEST_PENDING_MAX} proposals already wait for the operator`);
    }
    const id = `gpr_${randomBytes(9).toString('base64url')}`;
    const folder = path.join(this.dataDir, 'guest', id);
    const files: z.infer<typeof storedAttachments> = [];
    try {
      for (const [index, attachment] of input.attachments.entries()) {
        const name = guestFileName(attachment.name);
        const bytes = Buffer.from(attachment.data, 'base64');
        if (bytes.length === 0 || bytes.length > GUEST_ATTACHMENT_MAX_BYTES) {
          throw new ApiError(400, ErrorCode.AttachmentRefused, `${name} is empty or larger than 5 MB`);
        }
        const type = sniffImage(bytes);
        if (type === null) {
          throw new ApiError(400, ErrorCode.AttachmentRefused, `${name} is not a PNG, JPEG, GIF or WebP image`);
        }
        await mkdir(folder, { recursive: true });
        const file = path.join(folder, `${index}${EXTENSION[type]}`);
        await writeFile(file, bytes, { mode: 0o600 });
        files.push({ name, type, size: bytes.length, path: file });
      }
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
    this.store.write((tx) =>
      tx
        .insert(guestProposals)
        .values({
          id,
          shareId: share.id,
          sessionId: share.sessionId,
          name: input.name,
          text: input.text,
          attachments: JSON.stringify(files),
          state: GuestProposalState.Pending,
        })
        .run(),
    );
    this.changed(id, share.sessionId);
    return { id };
  }

  /** The proposals waiting in a Session. */
  proposals(sessionId: string): GuestProposal[] {
    return this.store.db
      .select()
      .from(guestProposals)
      .where(and(eq(guestProposals.sessionId, sessionId), eq(guestProposals.state, GuestProposalState.Pending)))
      .all()
      .map((row) => proposalView(row));
  }

  /** The operator sends a guest's proposal as their own message, with its images attached. */
  async send(id: string): Promise<GuestProposal> {
    const row = this.pending(id);
    const files = [];
    for (const file of storedAttachments.parse(JSON.parse(row.attachments))) {
      const saved = await this.attachments.save(row.sessionId, file.name, Readable.from(await readFile(file.path)));
      files.push({ ...saved, type: file.type });
    }
    const text = withAttachments(`${row.name} (guest) proposed:\n\n${row.text}`, files);
    if (this.runtime.busy(row.sessionId)) this.runtime.queue(row.sessionId, text);
    else this.runtime.send(row.sessionId, text);
    return this.settle(row, GuestProposalState.Sent);
  }

  async dismiss(id: string): Promise<GuestProposal> {
    return this.settle(this.pending(id), GuestProposalState.Dismissed);
  }

  /** Drops the image files of a guest's proposal once it is sent or dismissed. */
  private async settle(row: ProposalRow, state: GuestProposalState): Promise<GuestProposal> {
    const next = this.store.write((tx) =>
      tx.update(guestProposals).set({ state }).where(eq(guestProposals.id, row.id)).returning().get(),
    );
    await rm(path.join(this.dataDir, 'guest', row.id), { recursive: true, force: true });
    this.changed(row.id, row.sessionId);
    return proposalView(next);
  }

  private pending(id: string): ProposalRow {
    const row = this.store.db.select().from(guestProposals).where(eq(guestProposals.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such proposal');
    if (row.state !== GuestProposalState.Pending)
      throw new ApiError(409, ErrorCode.InvalidState, 'That proposal was answered');
    return row;
  }

  private live(shareId: string): ShareRow {
    const row = this.store.db
      .select()
      .from(guestShares)
      .where(and(eq(guestShares.id, shareId), isNull(guestShares.revokedAt)))
      .get();
    if (!row || Date.parse(row.expiresAt) <= Date.now()) {
      throw new ApiError(401, ErrorCode.GuestLinkInvalid, 'This Guest link ended. Ask for a new one.');
    }
    return row;
  }

  private shareView(row: ShareRow): GuestShare {
    const pending = this.store.db
      .select({ id: guestProposals.id })
      .from(guestProposals)
      .where(and(eq(guestProposals.shareId, row.id), eq(guestProposals.state, GuestProposalState.Pending)))
      .all().length;
    return {
      id: row.id,
      session_id: row.sessionId,
      link: null,
      created_at: row.createdAt,
      expires_at: row.expiresAt,
      revoked: row.revokedAt !== null,
      pending_proposals: pending,
    };
  }

  private changed(id: string, sessionId: string): void {
    this.hub.publish(
      { event: 'guest_proposal.changed', at: new Date().toISOString(), data: { id, session_id: sessionId } },
      'loopback',
    );
  }

  private log(sessionId: string, command: string): void {
    const action = this.actions.start({
      sessionId,
      kind: ActionKind.Access,
      target: 'guest link',
      command,
      actor: ActionActor.Operator,
    });
    this.actions.finish(action, ActionOutcome.Ok);
  }
}

function proposalView(row: ProposalRow): GuestProposal {
  return {
    id: row.id,
    share_id: row.shareId,
    session_id: row.sessionId,
    name: row.name,
    text: row.text,
    attachments: storedAttachments
      .parse(JSON.parse(row.attachments))
      .map(({ name, type, size }) => ({ name, type, size })),
    state: row.state,
    created_at: row.createdAt,
  };
}
