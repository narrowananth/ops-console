import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  ACCESS_LIMIT_HEADER,
  ActionActor,
  ActionKind,
  ActionOutcome,
  EnvironmentCapability,
  ErrorCode,
  HANDOFF_HEADER,
  HANDOFF_MAX_BYTES,
  type HandoffManifest,
  handoffManifestSchema,
  LinkState,
  lowerAccess,
  type MachineHandoffResult,
  type Message,
  SessionKind,
} from '@ops-console/shared';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { AgentRuntime } from '../agent/runtime';
import { SessionKinds } from '../agent/session-kinds';
import { SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import type { Principal } from '../remote/principal';
import { accessLimitOf, EnvironmentHost, messageText } from './environment-host';
import { EnvironmentIdentity } from './environment-identity';
import { LinkedEnvironments, remoteError } from './linked-environments';

const run = promisify(execFile);

/** The conversation a Machine handoff carries, newest kept first, at most this many characters. */
const HANDOFF_CHARS = 48_000;

const git = async (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  (
    await run('git', args, {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    })
  ).stdout.trim();

/** The conversation so far as a note the new Session opens with, newest turns kept when it is long. */
export function handoffConversation(messages: Message[]): string {
  const turns = messages
    .map((message) => ({ who: message.role === 'user' ? 'Operator' : 'Agent', text: messageText(message) }))
    .filter((turn) => turn.text !== '');
  const kept: string[] = [];
  let size = 0;
  for (const turn of turns.toReversed()) {
    const block = `${turn.who}: ${turn.text}`;
    if (size + block.length > HANDOFF_CHARS) {
      kept.push(`(${turns.length - kept.length} earlier turns left out)`);
      break;
    }
    kept.push(block);
    size += block.length;
  }
  return kept.toReversed().join('\n\n');
}

/** The branch name a handoff lands on: its own, or with a suffix when the Repo here has that branch already. */
export async function freeBranch(repoPath: string, branch: string): Promise<string> {
  for (let n = 0; n < 50; n++) {
    const name = n === 0 ? branch : `${branch}-moved-${n + 1}`;
    const taken = await git(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).then(
      () => true,
      () => false,
    );
    if (!taken) return name;
  }
  return `${branch}-moved-${randomBytes(3).toString('hex')}`;
}

/**
 * Machine handoff: moves a Repo Session to a Linked environment. Its branch and uncommitted work travel as a git bundle
 * (the uncommitted tree as a commit on top of the branch, never committed here), and its conversation as a note the new
 * Session there opens with. The Session here stays, with a note of where it went.
 */
@Injectable()
export class MachineHandoffs {
  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(LinkedEnvironments) private readonly links: LinkedEnvironments,
    @Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity,
    @Inject(EnvironmentHost) private readonly host: EnvironmentHost,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
  ) {}

  /** Sends the Session to `environmentId`. */
  async move(sessionId: string, environmentId: string): Promise<MachineHandoffResult> {
    const session = this.sessions.get(sessionId);
    if (session.kind !== SessionKind.Repo || session.repoId === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'Only a Session in a Repo moves to another machine: its work travels by git',
      );
    }
    if (this.runtime.busy(sessionId)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Stop the run first: a Session moves between turns');
    }
    const link = this.links.get(environmentId);
    if (link.state !== LinkState.Connected) {
      throw new ApiError(502, ErrorCode.EnvironmentUnreachable, `${link.label} is not connected`);
    }
    if (!link.capabilities.includes(EnvironmentCapability.Handoff)) {
      throw new ApiError(409, ErrorCode.InvalidState, `${link.label} runs a console too old to take a Session`);
    }
    const kind = this.kinds.get(SessionKind.Repo);
    if (!kind) throw new ApiError(409, ErrorCode.InvalidState, 'Repo Sessions are not set up here');
    const dir = kind.workingDir(session);
    const origin = await git(dir, ['remote', 'get-url', 'origin']).catch(() => {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Repo has no origin remote, so the other machine cannot find it',
      );
    });
    const head = await git(dir, ['rev-parse', 'HEAD']);
    const branch = session.branch ?? (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']));
    const snapshot = await this.snapshot(dir, head);
    const work = path.join(this.dataDir, 'handoffs', randomBytes(6).toString('hex'));
    await mkdir(work, { recursive: true });
    const bundle = path.join(work, 'session.bundle');
    const tip = `refs/ops-console/handoff/${path.basename(work)}`;
    try {
      await git(dir, ['update-ref', tip, snapshot ?? head]);
      await git(dir, ['bundle', 'create', '--quiet', bundle, tip]);
      await git(dir, ['update-ref', '-d', tip]).catch(() => undefined);
      const size = (await stat(bundle)).size;
      if (size > HANDOFF_MAX_BYTES) {
        throw new ApiError(
          413,
          ErrorCode.ValidationFailed,
          `The branch's history is ${Math.round(size / 1024 / 1024)} MB: more than a Session moves with`,
        );
      }
      const manifest: HandoffManifest = {
        origin,
        repo_name: path.basename(origin).replace(/\.git$/, ''),
        branch: branch === 'HEAD' ? `moved-${session.id.slice(-6)}` : branch,
        head,
        snapshot,
        title: session.title,
        handoff: handoffConversation(await this.runtime.messages(sessionId)),
        from: this.identity.describeNow().label,
        access_mode: session.accessMode,
      };
      const response = await this.links.request(link.id, 'POST', '/handoffs', {
        body: Readable.toWeb(createReadStream(bundle)) as unknown as RequestInit['body'],
        duplex: true,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(size),
          [HANDOFF_HEADER]: Buffer.from(JSON.stringify(manifest)).toString('base64'),
          [ACCESS_LIMIT_HEADER]: session.accessMode,
        },
      });
      const json: unknown = await response.json().catch(() => null);
      if (!response.ok) throw remoteError(link.label, response.status, json);
      const remoteSessionId = z.object({ data: z.object({ session_id: z.string() }) }).parse(json).data.session_id;
      const action = this.actions.start({
        sessionId,
        kind: ActionKind.Access,
        target: link.label,
        command: `move Session to ${link.label} (${manifest.branch})`,
        actor: ActionActor.Operator,
      });
      this.actions.finish(action, ActionOutcome.Ok);
      return { environment_id: link.id, remote_session_id: remoteSessionId };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /** A commit holding the worktree's uncommitted changes on top of `head`; null when it is clean. Leaves the index alone. */
  private async snapshot(dir: string, head: string): Promise<string | null> {
    const status = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
    if (status === '') return null;
    const index = path.join(this.dataDir, 'handoffs', `index-${randomBytes(6).toString('hex')}`);
    await mkdir(path.dirname(index), { recursive: true });
    try {
      const env = { GIT_INDEX_FILE: index };
      await git(dir, ['read-tree', head], env);
      await git(dir, ['add', '-A'], env);
      const tree = await git(dir, ['write-tree'], env);
      return await git(dir, [
        '-c',
        'user.name=Ops Console',
        '-c',
        'user.email=ops-console@example.com',
        'commit-tree',
        tree,
        '-p',
        head,
        '-m',
        'Uncommitted work, moved with the Session',
      ]);
    } finally {
      await rm(index, { force: true });
    }
  }

  /**
   * Takes a Session another console moved here: finds the Repo by its origin, fetches the bundle into a branch of its
   * own, makes the Session's worktree there with the uncommitted work laid back on top, and starts the Session with the
   * conversation so far.
   */
  async receive(
    principal: Principal,
    headers: { manifest: string | undefined; limit: string | undefined },
    body: Readable,
  ): Promise<{ session_id: string; branch: string }> {
    let manifest: HandoffManifest;
    try {
      manifest = handoffManifestSchema.parse(
        JSON.parse(Buffer.from(headers.manifest ?? '', 'base64').toString('utf8')),
      );
    } catch {
      throw new ApiError(400, ErrorCode.ValidationFailed, `The ${HANDOFF_HEADER} header is missing or unreadable`);
    }
    const repo = this.host.repoOf(manifest.origin);
    const work = path.join(this.dataDir, 'handoffs', `in-${randomBytes(6).toString('hex')}`);
    await mkdir(work, { recursive: true });
    const bundle = path.join(work, 'session.bundle');
    try {
      let size = 0;
      await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > HANDOFF_MAX_BYTES)
              throw new ApiError(413, ErrorCode.ValidationFailed, 'The bundle is too large');
            yield chunk;
          }
        },
        createWriteStream(bundle),
      );
      await git(repo.path, ['bundle', 'verify', '--quiet', bundle]).catch(() => {
        throw new ApiError(400, ErrorCode.ValidationFailed, 'The bundle does not fit this Repo, or it is damaged');
      });
      const heads = (await git(repo.path, ['bundle', 'list-heads', bundle])).split('\n');
      const tip = heads[0]?.split(' ')[1];
      if (!tip) throw new ApiError(400, ErrorCode.ValidationFailed, 'The bundle holds no branch');
      const branch = await freeBranch(repo.path, manifest.branch);
      await git(repo.path, ['fetch', '--quiet', bundle, `${tip}:refs/ops-console/incoming/${path.basename(work)}`]);
      await git(repo.path, ['branch', branch, manifest.head]);
      await git(repo.path, ['update-ref', '-d', `refs/ops-console/incoming/${path.basename(work)}`]).catch(
        () => undefined,
      );
      const limit = headers.limit === undefined ? manifest.access_mode : accessLimitOf(headers.limit);
      const access = lowerAccess(
        this.sessions.defaultsFor(repo.id).access_mode,
        lowerAccess(manifest.access_mode, limit),
      );
      const session = this.sessions.create({ kind: SessionKind.Repo, repoId: repo.id, branch, access_mode: access });
      const kind = this.kinds.get(SessionKind.Repo);
      if (kind?.prepare) await kind.prepare(this.sessions.get(session.id));
      if (manifest.snapshot !== null && kind) {
        // The snapshot commit came in the bundle's history; lay its tree on the worktree, unstaged.
        const dir = kind.workingDir(this.sessions.get(session.id));
        await git(dir, ['read-tree', '-m', '-u', 'HEAD', manifest.snapshot]);
        await git(dir, ['reset', '--quiet']);
      }
      this.sessions.update(session.id, { title: manifest.title });
      const note = `This Session moved here from ${manifest.from}, where it was "${manifest.title}". Its branch is ${branch}${manifest.snapshot ? ', with the uncommitted work laid back on top, unstaged' : ''}. The conversation so far:\n\n${manifest.handoff}\n\nCarry on where it left off: check the worktree first, then say in a line or two where things stand.`;
      this.runtime.send(session.id, note);
      const who = principal.kind === 'device' ? principal.device.name : 'a linked console';
      const action = this.actions.start({
        sessionId: session.id,
        kind: ActionKind.Access,
        target: repo.name,
        command: `take Session "${manifest.title}" from ${manifest.from} (${who})`,
        actor: ActionActor.Agent,
      });
      this.actions.finish(action, ActionOutcome.Ok);
      return { session_id: session.id, branch };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}
