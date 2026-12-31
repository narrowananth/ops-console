import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConnectorId, HealthStatus, PrAction, PrState, type WsEvent } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ADDRESS_COMMIT_RULE } from '../src/agent/pull-request-tool';
import { SessionsService } from '../src/agent/sessions.service';
import { BrowserModule } from '../src/browser/browser.module';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { actionLog, connectors, prAgentReviews, sessionRounds, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ProcessesModule } from '../src/processes/processes.module';
import { ReposModule } from '../src/repos/repos.module';
import { PrActionsService } from '../src/workspace/pr-actions.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, converse, gate, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost, hostPr } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdio: 'pipe',
  })
    .toString()
    .trim();

type Ctx = {
  daemon: AgentDaemon;
  host: FakeGitHost;
  repoId: string;
  /** The operator's checkout. */
  dir: string;
  /** The bare repository `origin` points at. */
  remote: string;
  /** The pull request's head commit. */
  head: string;
  store: Store;
  http: ReturnType<typeof api>;
  events: WsEvent[];
};

/**
 * GitHub connected as `octo-operator`, one imported Repo whose `origin` is a local bare repository, and pull
 * request #1 from `feature-1`, by `author`, with two threads on a line, `c1` (answered by `c2`) and `c3`, and a
 * general comment `c4`. Its branch also holds `files`.
 */
async function start(author = 'octo-operator', files: Record<string, string> = {}): Promise<Ctx> {
  const host = new FakeGitHost();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: host }),
      ProcessesModule.forRoot(),
      // Any file that exists counts as an installed Chrome; no test here starts it.
      BrowserModule.forRoot({ chromePath: process.execPath }),
    ],
  });
  running.push(daemon);
  const store = daemon.app.get<Store>(STORE);
  store.write((tx) => {
    tx.update(connectors)
      .set({ status: HealthStatus.Ok, login: 'octo-operator' })
      .where(eq(connectors.id, ConnectorId.Github))
      .run();
  });
  const root = await tempDir('ops-console-pr-');
  const remote = path.join(root, 'remote.git');
  const dir = path.join(root, 'orders-api');
  await mkdir(dir, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Operator');
  git(dir, 'config', 'user.email', 'operator@example.com');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'checkout', '-q', '-b', 'feature-1');
  await mkdir(path.join(dir, 'src'));
  await writeFile(path.join(dir, 'src', 'app.ts'), 'export const rate = 1;\n');
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'add the rate');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  const http = api(daemon);
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  // The Repo is on GitHub to the console; git reaches the bare repository.
  git(dir, 'remote', 'set-url', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main', 'feature-1');
  const head = git(dir, 'rev-parse', 'feature-1');
  host.prs = [hostPr(1, { author, branch: 'feature-1', head_sha: head })];
  const at = (minute: number) => `2026-11-01T10:0${minute}:00.000Z`;
  host.comments.set(1, [
    {
      id: 'c1',
      parent_id: null,
      author: 'reviewer',
      body: 'Read the rate from config.\nIt is hard-coded.',
      file_path: 'src/app.ts',
      line: 1,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: at(1),
    },
    {
      id: 'c2',
      parent_id: 'c1',
      author: 'octo-operator',
      body: 'Fixed in 33f8c2b2.',
      file_path: 'src/app.ts',
      line: 1,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: at(2),
    },
    {
      id: 'c3',
      parent_id: null,
      author: 'reviewer',
      body: 'Rename rate to taxRate.',
      file_path: 'src/app.ts',
      line: 1,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: at(3),
    },
    {
      id: 'c4',
      parent_id: null,
      author: 'reviewer',
      body: 'Nice work overall.',
      file_path: null,
      line: null,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: at(4),
    },
  ]);
  const { events } = await listen(daemon);
  return { daemon, host, repoId, dir, remote, head, store, http, events };
}

const at = (ctx: Ctx) => `/repos/${ctx.repoId}/pull-requests/1`;

const detail = async (ctx: Ctx) => (await ctx.http.get(at(ctx))).body.data;

const thread = (ctx: Ctx, id: string) => ctx.host.comments.get(1)?.find((comment) => comment.id === id);

/** Presses a button: the Session opens and its opening turn runs to the end. */
async function press(ctx: Ctx, body: Record<string, unknown>) {
  ctx.daemon.sdk.script({ text: 'Working on it.' });
  const started = await ctx.http.post(`${at(ctx)}/action-sessions`, body);
  if (started.status !== 201) return started;
  const id = started.body.data.id as string;
  await until(
    async () => (await detail(ctx)).action_sessions.find((s: { session_id: string }) => s.session_id === id),
    (found) => found?.state === 'not_submitted',
    'the opening turn to end',
  );
  return started;
}

/** The tool call of the Session's current Round, or of `action` when given. */
const submit = (ctx: Ctx, sessionId: string, input: unknown, action?: PrAction) =>
  ctx.daemon.app
    .get(PrActionsService)
    .submit(sessionId, action ?? (ctx.daemon.app.get(SessionsService).round(sessionId)?.action as PrAction), input);

const worktree = (ctx: Ctx, sessionId: string) => path.join(ctx.daemon.dataDir, 'session-worktrees', sessionId);

/** What a Round that ends with no submit call that passed is told, up to twice. */
const REMINDER = 'Nothing was posted: this Round ends only with a';

/** The runs that opened each Round, without the reminders of a Round that ended with no submit call. */
const openings = (ctx: Ctx) => ctx.daemon.sdk.calls.filter((call) => !call.prompt.startsWith(REMINDER));

const address = (ctx: Ctx, ids = ['c1', 'c3', 'c4']) => press(ctx, { action: 'address_comments', comment_ids: ids });

describe('starting a PR action', () => {
  it('opens a Session in a detached worktree at the head commit, with an opening prompt that names its Trigger skill', async () => {
    const ctx = await start();
    const started = await address(ctx);
    expect(started.status).toBe(201);
    const session = started.body.data;
    expect(session).toMatchObject({
      kind: 'repo',
      pr_action: 'address_comments',
      pr_number: 1,
      branch: null,
      title: 'Pull request #1',
    });
    const dir = worktree(ctx, session.id);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(ctx.head);
    expect(git(dir, 'branch', '--show-current')).toBe('');
    expect(git(ctx.dir, 'branch', '--show-current')).toBe('main');

    const call = ctx.daemon.sdk.calls[0];
    expect(call?.prompt).toContain(`at head commit ${ctx.head}`);
    expect(call?.prompt).toContain('[comment_id c1] on src/app.ts:1');
    // The skill carries the steps; the prompt names it, and ends in the submit tool with the one commit rule.
    expect(call?.prompt).toContain(
      'Follow the ops-console-skills:pr-comments-address skill: load it with the Skill tool, copy its checklist and work through its steps in order.',
    );
    expect(call?.prompt).not.toContain('Read the selected threads');
    expect(call?.prompt).toContain('each done, already addressed or declined');
    expect(call?.prompt).toContain(`${ADDRESS_COMMIT_RULE} Do not post comments yourself`);
    expect(call?.prompt).toContain('submit_thread_results');
    expect(call?.options.skills).toEqual(['ops-console-skills:pr-comments-address']);
    expect(call?.options.cwd).toBe(dir);
    // Pull request code adds no settings of its own; nothing is denied but the skills the Round does not hold.
    expect(call?.options.settingSources).toEqual(['user']);
    expect(call?.options.disallowedTools?.every((rule) => rule.startsWith('Skill('))).toBe(true);

    const [listed] = (await detail(ctx)).action_sessions;
    expect(listed).toMatchObject({ session_id: session.id, action: 'address_comments', state: 'not_submitted' });
  });

  it('refuses a press while the Session works, and starts a Round once it is idle', async () => {
    const ctx = await start('colleague');
    const hold = gate();
    ctx.daemon.sdk.script({ wait: hold.promise });
    const first = await ctx.http.post(`${at(ctx)}/action-sessions`, {
      action: 'address_comments',
      comment_ids: ['c1'],
    });
    expect(first.status).toBe(201);
    for (const body of [{ action: 'address_comments', comment_ids: ['c3'] }, { action: 'check_replies' }]) {
      const busy = await ctx.http.post(`${at(ctx)}/action-sessions`, body);
      expect([busy.status, busy.body.error.code]).toEqual([409, 'session_busy']);
    }
    expect((await detail(ctx)).action_sessions).toHaveLength(1);
    hold.open();
    await until(
      async () => (await detail(ctx)).action_sessions[0],
      (found) => found?.state === 'not_submitted',
      'the turn to end',
    );
    expect((await press(ctx, { action: 'check_replies' })).status).toBe(201);
  });

  it('still reads working, and refuses a press, while the agent talks on after its submit', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    const id = first.body.data.id as string;
    const hold = gate();
    ctx.daemon.sdk.script({ wait: hold.promise });
    expect((await ctx.http.post(`/sessions/${id}/messages`, { text: 'one more thing' })).status).toBeLessThan(300);
    await submit(ctx, id, { threads: [{ comment_id: 'c1', outcome: 'declined', reply: 'Not now.' }] });
    expect((await detail(ctx)).action_sessions[0].state).toBe('working');
    const busy = await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies' });
    expect([busy.status, busy.body.error.code]).toEqual([409, 'session_busy']);
    hold.open();
    await until(
      async () => (await detail(ctx)).action_sessions[0].state,
      (state) => state === 'submitted',
      'the turn to end',
    );
  });

  it('reminds a Round whose turn ends with no submit call that passed, up to twice, then reads Not submitted', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    expect(ctx.daemon.sdk.calls.map((call) => call.prompt.startsWith(REMINDER))).toEqual([false, true, true]);
    expect(ctx.daemon.sdk.calls[1]?.prompt).toBe(
      `${REMINDER} mcp__ops-console__submit_thread_results call that passes the console's check. Call it now with your results. When a call was refused, fix what it said and call again.`,
    );
    expect(ctx.daemon.sdk.calls[1]?.options.resume).toBe(ctx.daemon.sdk.calls[0]?.sessionId);
    expect((await detail(ctx)).action_sessions[0].state).toBe('not_submitted');

    // A Round whose call passed during its turn is not reminded.
    const hold = gate();
    ctx.daemon.sdk.script({ wait: hold.promise }, { text: 'Submitted.' });
    const before = ctx.daemon.sdk.calls.length;
    expect((await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies' })).status).toBe(201);
    await until(
      () => ctx.daemon.sdk.calls.length,
      (count) => count > before,
      'the Round to start',
    );
    await submit(ctx, first.body.data.id, { threads: [{ comment_id: 'c1', verdict: 'fixed', reply: 'Fixed.' }] });
    hold.open();
    await until(
      async () => (await detail(ctx)).action_sessions[0].state,
      (state) => state === 'submitted',
      'the turn to end',
    );
    expect(ctx.daemon.sdk.calls.length - before).toBe(1);
  });

  it('reuses the one Session for every press, and a press on an idle Session drops the unsubmitted Round', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    const id = first.body.data.id as string;
    const second = await press(ctx, { action: 'check_replies' });
    expect(second.body.data.id).toBe(id);
    const third = await press(ctx, { action: 'review' });
    expect(third.body.data.id).toBe(id);
    expect(third.body.data.title).toBe('Pull request #1');

    const listed = (await detail(ctx)).action_sessions;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ session_id: id, action: 'review', state: 'not_submitted', commit_sha: null });
    // One conversation: each Round's opening prompt went to the same Claude session, and says it is a later Round.
    const [one, two, three] = openings(ctx);
    expect(two?.options.resume).toBe(one?.sessionId);
    expect(three?.options.resume).toBe(one?.sessionId);
    expect(one?.prompt).not.toContain('new Round');
    expect(three?.prompt).toContain('new Round');
    expect(three?.prompt).toContain('submit_review');
    // The dropped Rounds' tools post nothing; the current Round's tool does.
    await expect(
      submit(
        ctx,
        id,
        { threads: [{ comment_id: 'c1', outcome: 'done', reply: 'Done.' }] },
        'address_comments' as PrAction,
      ),
    ).rejects.toThrow('This Round is Agent Review');
    await expect(
      submit(
        ctx,
        id,
        { threads: [{ comment_id: 'c1', verdict: 'fixed', reply: 'Fixed.' }] },
        'check_replies' as PrAction,
      ),
    ).rejects.toThrow('This Round is Agent Review');
    expect(ctx.host.posted).toEqual([]);
    await submit(ctx, id, { decision: 'comment', verdict: 'Fine.', findings: [], report: 'Report.' });
    expect((await detail(ctx)).action_sessions[0].state).toBe('submitted');
    await expect(
      submit(ctx, id, { decision: 'comment', verdict: 'Fine.', findings: [], report: 'Report.' }),
    ).rejects.toThrow('Already submitted');
  });

  it('moves the worktree to the pull request’s new head commit, keeping uncommitted changes', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    const id = first.body.data.id as string;
    const dir = worktree(ctx, id);
    await writeFile(path.join(dir, 'notes.txt'), 'half done\n');

    // The author pushes a commit.
    git(ctx.dir, 'checkout', '-q', 'feature-1');
    await writeFile(path.join(ctx.dir, 'src', 'app.ts'), 'export const rate = 2;\n');
    git(ctx.dir, 'commit', '-q', '-am', 'change the rate');
    git(ctx.dir, 'push', '-q', 'origin', 'feature-1');
    const next = git(ctx.dir, 'rev-parse', 'feature-1');
    git(ctx.dir, 'checkout', '-q', 'main');
    (ctx.host.prs[0] as { head_sha: string }).head_sha = next;

    const again = await press(ctx, { action: 'check_replies' });
    expect(again.body.data.id).toBe(id);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(next);
    expect(git(dir, 'status', '--porcelain')).toBe('?? notes.txt');
    expect(openings(ctx).at(-1)?.prompt).toContain(`at head commit ${next}`);
    expect((await detail(ctx)).action_sessions[0].stale).toBe(false);
  });

  it('starts nothing when git cannot move the worktree, and says why', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    const id = first.body.data.id as string;
    const dir = worktree(ctx, id);
    // An uncommitted change that the new head commit would overwrite.
    await writeFile(path.join(dir, 'src', 'app.ts'), 'export const mine = 1;\n');
    git(ctx.dir, 'checkout', '-q', 'feature-1');
    await writeFile(path.join(ctx.dir, 'src', 'app.ts'), 'export const rate = 2;\n');
    git(ctx.dir, 'commit', '-q', '-am', 'change the rate');
    git(ctx.dir, 'push', '-q', 'origin', 'feature-1');
    const next = git(ctx.dir, 'rev-parse', 'feature-1');
    git(ctx.dir, 'checkout', '-q', 'main');
    (ctx.host.prs[0] as { head_sha: string }).head_sha = next;

    const calls = ctx.daemon.sdk.calls.length;
    const refused = await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies' });
    expect([refused.status, refused.body.error.code]).toEqual([502, 'upstream_failed']);
    expect(refused.body.error.message).toContain('Could not move the worktree to the head commit:');
    expect(ctx.daemon.sdk.calls).toHaveLength(calls);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(ctx.head);
    expect((await detail(ctx)).action_sessions[0]).toMatchObject({ action: 'address_comments', stale: true });
  });

  it('makes a fresh Session after the PR Session is deleted', async () => {
    const ctx = await start('colleague');
    const first = await address(ctx, ['c1']);
    const id = first.body.data.id as string;
    expect((await ctx.http.delete(`/sessions/${id}`)).status).toBe(204);
    expect((await detail(ctx)).action_sessions).toEqual([]);
    const again = await press(ctx, { action: 'check_replies' });
    expect(again.status).toBe(201);
    expect(again.body.data.id).not.toBe(id);
    expect(existsSync(worktree(ctx, again.body.data.id))).toBe(true);
  });

  it('makes one Session from presses that arrive together', async () => {
    const ctx = await start('colleague');
    ctx.daemon.sdk.script({ text: 'ok' }, { text: 'ok' });
    const posts = await Promise.all([
      ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies' }),
      ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'address_comments', comment_ids: ['c3'] }),
    ]);
    expect(posts.map((post) => post.status).sort()).toEqual([201, 409]);
    await until(
      async () => (await detail(ctx)).action_sessions,
      (listed) => listed.length === 1 && listed[0].state === 'not_submitted',
      'one idle Session',
    );
  });

  it('keeps the older Sessions of a pull request as they are and reuses the newest', async () => {
    const ctx = await start('colleague');
    const oldest = await address(ctx, ['c1']);
    // An older Session of the pull request, with a newer row of its own.
    const [row] = ctx.store.db.select().from(sessions).where(eq(sessions.id, oldest.body.data.id)).all();
    const id = crypto.randomUUID();
    const legacy = ctx.store.write((tx) => {
      const added = tx
        .insert(sessions)
        .values({
          ...(row as typeof sessions.$inferSelect),
          id,
          sdkSessionId: null,
          createdAt: '2999-01-01T00:00:00.000Z',
        })
        .returning()
        .get();
      tx.insert(sessionRounds).values({ sessionId: id, action: PrAction.AddressComments, headSha: 'HEAD' }).run();
      return added;
    });
    const again = await press(ctx, { action: 'check_replies' });
    expect(again.body.data.id).toBe(legacy.id);
    const listed = (await detail(ctx)).action_sessions;
    expect(listed.map((s: { session_id: string }) => s.session_id)).toEqual([legacy.id, oldest.body.data.id]);
    expect(listed[1].action).toBe('address_comments');
  });

  it('refuses what cannot start: bad bodies, a closed pull request, an unfetchable head, a host that is down', async () => {
    const ctx = await start();
    const post = (body: Record<string, unknown>) => ctx.http.post(`${at(ctx)}/action-sessions`, body);
    expect((await post({ action: 'address_comments' })).status).toBe(400);
    expect((await post({ action: 'address_comments', comment_ids: ['c2'] })).status).toBe(400);
    expect((await post({ action: 'address_comments', comment_ids: ['nope'] })).status).toBe(404);
    expect((await post({ action: 'review', comment_ids: ['c1'] })).status).toBe(400);
    expect((await post({ action: 'check_replies', note: 'look here' })).status).toBe(400);

    git(ctx.dir, 'push', '-q', 'origin', '--delete', 'feature-1');
    const unfetchable = await post({ action: 'review' });
    expect([unfetchable.status, unfetchable.body.error.code]).toEqual([502, 'upstream_failed']);
    expect(unfetchable.body.error.message).toContain('Could not fetch the branch from origin');
    expect(existsSync(path.join(ctx.daemon.dataDir, 'session-worktrees'))).toBe(false);

    (ctx.host.prs[0] as { state: PrState }).state = PrState.Closed;
    expect((await post({ action: 'review' })).body.error.code).toBe('invalid_state');
    ctx.host.down = 'rate_limited';
    expect((await post({ action: 'review' })).body.error.code).toBe('rate_limited');
    expect((await detail({ ...ctx, host: ctx.host })).action_sessions ?? []).toEqual([]);
  });
});

describe('Address comments', () => {
  it('commits what the agent changed, pushes it, posts each reply and resolves the done threads', async () => {
    const ctx = await start();
    const { body } = await address(ctx);
    const dir = worktree(ctx, body.data.id);
    await writeFile(path.join(dir, 'src', 'app.ts'), 'export const taxRate = 1;\n');

    const result = await submit(ctx, body.data.id, {
      threads: [
        { comment_id: 'c1', outcome: 'done', reply: 'Read it from config.' },
        { comment_id: 'c3', outcome: 'declined', reply: 'The name is used by the API.' },
        { comment_id: 'c4', outcome: 'done', reply: 'Thanks.' },
      ],
    });

    const pushed = git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0] as string;
    expect(pushed).not.toBe(ctx.head);
    expect(git(ctx.remote, 'log', '-1', '--format=%B', 'feature-1')).toBe(
      "Address review comments on #1\n\n- src/app.ts:1\n- reviewer's comment on the pull request",
    );
    expect(result).toContain(`Pushed ${pushed.slice(0, 7)}`);
    const replies = ctx.host.posted.map((comment) => [comment.parent_id, comment.body]);
    expect(replies).toEqual(
      expect.arrayContaining([
        ['c1', `Done in ${pushed.slice(0, 7)}. Read it from config.`],
        ['c3', 'The name is used by the API.'],
        ['c4', `Done in ${pushed.slice(0, 7)}. Thanks.`],
      ]),
    );
    expect([thread(ctx, 'c1')?.resolved, thread(ctx, 'c3')?.resolved, thread(ctx, 'c4')?.resolved]).toEqual([
      true,
      false,
      false,
    ]);
    const [listed] = (await detail(ctx)).action_sessions;
    expect(listed).toMatchObject({ state: 'submitted', commit_sha: pushed });
    const commands = ctx.store.db
      .select()
      .from(actionLog)
      .all()
      .map((row) => row.command);
    expect(commands).toEqual(
      expect.arrayContaining([
        'git commit -m "Address review comments on #1"',
        'git push origin HEAD:refs/heads/feature-1',
        'resolve thread c1',
      ]),
    );

    await expect(submit(ctx, body.data.id, { threads: [] })).rejects.toThrow('Already submitted');
    // Submitted: the button is free again.
    ctx.daemon.sdk.script({ text: 'ok' });
    expect(
      (await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'address_comments', comment_ids: ['c3'] })).status,
    ).toBe(201);
  });

  it('pushes nothing when every thread is declined, and still posts the replies', async () => {
    const ctx = await start();
    const { body } = await address(ctx, ['c1', 'c3']);
    await writeFile(path.join(worktree(ctx, body.data.id), 'src', 'app.ts'), 'export const other = 1;\n');
    await submit(ctx, body.data.id, {
      threads: [
        { comment_id: 'c1', outcome: 'declined', reply: 'The config does not exist yet.' },
        { comment_id: 'c3', outcome: 'declined', reply: 'Which name do you mean?' },
      ],
    });
    expect(git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0]).toBe(ctx.head);
    expect(ctx.host.posted).toHaveLength(2);
    expect((await detail(ctx)).action_sessions[0]).toMatchObject({ state: 'submitted', commit_sha: null });
  });

  it('resolves an already addressed thread with its plain reply, no commit and no Done prefix', async () => {
    const ctx = await start();
    const { body } = await address(ctx, ['c1', 'c3']);
    await submit(ctx, body.data.id, {
      threads: [
        { comment_id: 'c1', outcome: 'already_addressed', reply: 'Config.read() already does this.' },
        { comment_id: 'c3', outcome: 'declined', reply: 'Which name do you mean?' },
      ],
    });
    expect(git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0]).toBe(ctx.head);
    expect(ctx.host.posted.map((comment) => [comment.parent_id, comment.body])).toEqual(
      expect.arrayContaining([
        ['c1', 'Config.read() already does this.'],
        ['c3', 'Which name do you mean?'],
      ]),
    );
    expect([thread(ctx, 'c1')?.resolved, thread(ctx, 'c3')?.resolved]).toEqual([true, false]);
    expect((await detail(ctx)).action_sessions[0]).toMatchObject({ state: 'submitted', commit_sha: null });
  });

  it('refuses a call that leaves a ticked thread out or adds one that was not ticked, and posts nothing', async () => {
    const ctx = await start();
    const { body } = await address(ctx, ['c1', 'c3']);
    await expect(
      submit(ctx, body.data.id, { threads: [{ comment_id: 'c1', outcome: 'done', reply: 'Fixed.' }] }),
    ).rejects.toThrow('Missing: c3');
    await expect(
      submit(ctx, body.data.id, {
        threads: [
          { comment_id: 'c1', outcome: 'done', reply: 'Fixed.' },
          { comment_id: 'c3', outcome: 'done', reply: 'Fixed.' },
          { comment_id: 'c4', outcome: 'done', reply: 'Fixed.' },
        ],
      }),
    ).rejects.toThrow('Not ticked: c4');
    expect(ctx.host.posted).toEqual([]);
    expect((await detail(ctx)).action_sessions[0].state).toBe('not_submitted');
  });

  it('rebases onto a branch that moved, and tells the agent when the rebase conflicts', async () => {
    const ctx = await start();
    const { body } = await address(ctx, ['c1']);
    const dir = worktree(ctx, body.data.id);
    // A teammate pushes a commit to the branch meanwhile.
    git(ctx.dir, 'checkout', '-q', 'feature-1');
    await writeFile(path.join(ctx.dir, 'NOTES.md'), 'notes\n');
    git(ctx.dir, 'add', '.');
    git(ctx.dir, 'commit', '-q', '-m', 'teammate');
    git(ctx.dir, 'push', '-q', 'origin', 'feature-1');
    git(ctx.dir, 'checkout', '-q', 'main');

    await writeFile(path.join(dir, 'src', 'app.ts'), 'export const rate = 2;\n');
    await submit(ctx, body.data.id, { threads: [{ comment_id: 'c1', outcome: 'done', reply: 'Changed.' }] });
    expect(git(ctx.remote, 'log', '--format=%s', 'feature-1')).toBe(
      'Address review comments on #1\nteammate\nadd the rate\nfirst',
    );
    expect(thread(ctx, 'c1')?.resolved).toBe(true);

    // A second Round meets a teammate's commit that touches the same line.
    const pushed = git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0] as string;
    (ctx.host.prs[0] as { head_sha: string }).head_sha = pushed;
    const second = await address(ctx, ['c3']);
    expect(second.body.data.id).toBe(body.data.id);
    const other = worktree(ctx, second.body.data.id);
    git(ctx.dir, 'checkout', '-q', 'feature-1');
    git(ctx.dir, 'fetch', '-q', 'origin');
    git(ctx.dir, 'reset', '-q', '--hard', 'origin/feature-1');
    await writeFile(path.join(ctx.dir, 'src', 'app.ts'), 'export const rate = 3;\n');
    git(ctx.dir, 'commit', '-q', '-am', 'teammate again');
    git(ctx.dir, 'push', '-q', 'origin', 'feature-1');
    git(ctx.dir, 'checkout', '-q', 'main');
    const before = ctx.host.posted.length;
    await writeFile(path.join(other, 'src', 'app.ts'), 'export const taxRate = 1;\n');
    await expect(
      submit(ctx, second.body.data.id, { threads: [{ comment_id: 'c3', outcome: 'done', reply: 'Renamed.' }] }),
    ).rejects.toThrow('The branch moved and the rebase conflicts with the new commits.');
    expect(ctx.host.posted).toHaveLength(before);
    expect((await detail(ctx)).action_sessions[0].state).toBe('not_submitted');
  });

  it('posts only what is missing when a call is repeated after a failure, and pushes once', async () => {
    const ctx = await start();
    const { body } = await address(ctx, ['c1', 'c3']);
    await writeFile(path.join(worktree(ctx, body.data.id), 'src', 'app.ts'), 'export const taxRate = 1;\n');
    ctx.host.failPosts = (comment) => comment.parent_id === 'c3';
    const input = {
      threads: [
        { comment_id: 'c1', outcome: 'done', reply: 'Config.' },
        { comment_id: 'c3', outcome: 'done', reply: 'Renamed.' },
      ],
    };
    await expect(submit(ctx, body.data.id, input)).rejects.toThrow('Still without a reply or a resolve: c3');
    const pushed = git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0];
    expect((await detail(ctx)).action_sessions[0].state).toBe('not_submitted');

    ctx.host.failPosts = null;
    await submit(ctx, body.data.id, input);
    expect(git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0]).toBe(pushed);
    expect(ctx.host.posted.filter((comment) => comment.parent_id === 'c1')).toHaveLength(1);
    expect(ctx.host.posted.filter((comment) => comment.parent_id === 'c3')).toHaveLength(1);
    expect((await detail(ctx)).action_sessions[0].state).toBe('submitted');
  });
});

describe('Check replies', () => {
  it('posts each verdict, resolves the fixed thread, and keeps nothing the agent changed', async () => {
    const ctx = await start('colleague');
    const { body } = await press(ctx, { action: 'check_replies' });
    expect(ctx.daemon.sdk.calls[0]?.prompt).toContain('octo-operator: Fixed in 33f8c2b2.');
    expect(ctx.daemon.sdk.calls[0]?.prompt).not.toContain('[comment_id c3]');
    expect(ctx.daemon.sdk.calls[0]?.prompt).toContain('Follow the ops-console-skills:pr-reply-check skill');
    await writeFile(path.join(worktree(ctx, body.data.id), 'src', 'app.ts'), 'export const scratch = 1;\n');
    await submit(ctx, body.data.id, {
      threads: [{ comment_id: 'c1', verdict: 'fixed', reply: 'The rate is read from config at the head commit.' }],
    });
    expect(thread(ctx, 'c1')?.resolved).toBe(true);
    expect(ctx.host.posted.at(-1)).toMatchObject({
      parent_id: 'c1',
      body: 'The rate is read from config at the head commit.',
    });
    expect(git(ctx.dir, 'ls-remote', 'origin', 'refs/heads/feature-1').split('\t')[0]).toBe(ctx.head);
    expect((await detail(ctx)).action_sessions[0]).toMatchObject({ state: 'submitted', commit_sha: null });

    // Once the reply is posted, the agent's comment is the thread's last: nothing is left to check.
    const again = await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies' });
    expect([again.status, again.body.error.code]).toEqual([409, 'invalid_state']);
  });

  it('checks only the threads a press names, and refuses one with nothing to check', async () => {
    const ctx = await start('colleague');
    ctx.host.comments.set(1, [
      ...(ctx.host.comments.get(1) ?? []),
      {
        id: 'c5',
        parent_id: 'c3',
        author: 'author',
        body: 'Renamed in the next commit.',
        file_path: 'src/app.ts',
        line: 1,
        resolved: false,
        outdated: null,
        hunk: null,
        created_at: '2026-11-01T10:05:00.000Z',
      },
    ]);
    const post = (comment_ids: string[]) =>
      ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'check_replies', comment_ids });
    // c4 has no reply, c2 is a reply, c1 is answered by the agent's own comment once posted.
    expect((await post(['c4'])).status).toBe(400);
    expect((await post(['c2'])).status).toBe(400);
    expect((await post(['nope'])).status).toBe(404);
    expect((await post([])).status).toBe(400);

    const { body } = await press(ctx, { action: 'check_replies', comment_ids: ['c3'] });
    const prompt = ctx.daemon.sdk.calls[0]?.prompt ?? '';
    expect(prompt).toContain('[comment_id c3]');
    expect(prompt).not.toContain('[comment_id c1]');
    await expect(
      submit(ctx, body.data.id, { threads: [{ comment_id: 'c1', verdict: 'fixed', reply: 'Fixed.' }] }),
    ).rejects.toThrow('Not ticked: c1');
    await submit(ctx, body.data.id, { threads: [{ comment_id: 'c3', verdict: 'fixed', reply: 'Renamed.' }] });
    expect([thread(ctx, 'c3')?.resolved, thread(ctx, 'c1')?.resolved]).toEqual([true, false]);
  });

  it('leaves a not fixed thread open', async () => {
    const ctx = await start('colleague');
    const { body } = await press(ctx, { action: 'check_replies' });
    await submit(ctx, body.data.id, {
      threads: [{ comment_id: 'c1', verdict: 'not_fixed', reply: 'It is still hard-coded.' }],
    });
    expect(thread(ctx, 'c1')?.resolved).toBe(false);
    expect(ctx.host.posted).toHaveLength(1);
  });
});

describe('Review with agent', () => {
  it('posts each finding on its line and the summary, and records the review against the head commit', async () => {
    const ctx = await start('colleague');
    const { body } = await press(ctx, { action: 'review', note: 'Look at the rate first.' });
    const opening = ctx.daemon.sdk.calls[0]?.prompt ?? '';
    expect(opening).toContain('Look at the rate first.');
    // The note sends the agent to read what it names, never to fetch, and never past a check its skill lists.
    expect(opening).toContain(
      'read what it names, such as a related pull request this one continues (through the mcp__ops-console__run_integration tool), before you decide',
    );
    expect(opening).toContain('it never lets you skip the checks your Trigger skill lists');
    expect(opening).toContain('Follow the ops-console-skills:pr-review skill');
    // The decision rules and the report's sections are in the skill only.
    expect(opening).not.toContain('severity of each finding');
    expect(opening).toContain('submit_review');
    await submit(ctx, body.data.id, {
      decision: 'request_changes',
      verdict: 'The rate is hard-coded.',
      findings: [{ severity: 'high', file: 'src/app.ts', line: 1, text: 'Read the rate from config.' }],
      report: 'Full report.',
    });
    const inline = ctx.host.posted.find((comment) => comment.file_path === 'src/app.ts');
    expect(inline).toMatchObject({ line: 1, head_sha: ctx.head, body: '**High**: Read the rate from config.' });
    expect(ctx.host.posted.at(-1)?.body).toContain('**Agent Review** · REQUEST CHANGES');
    const [review] = ctx.store.db.select().from(prAgentReviews).all();
    expect(review).toMatchObject({
      prNumber: 1,
      headSha: ctx.head,
      sessionId: body.data.id,
      decision: 'request_changes',
    });
    const shown = await detail(ctx);
    expect(shown.latest_agent_review).toMatchObject({ decision: 'request_changes', stale: false });
    expect(shown.action_sessions[0].state).toBe('submitted');

    const again = await ctx.http.post(`${at(ctx)}/action-sessions`, { action: 'review' });
    expect(again.body.error.message).toBe('The agent already reviewed this commit; push a change to review again');
  });
});

describe('Review with agent, posting', () => {
  const OUTPUT = {
    decision: 'request_changes',
    verdict: 'Needs one fix',
    findings: [
      { severity: 'high', file: 'src/app.ts', line: 3, text: 'Unchecked input.' },
      { severity: 'info', file: null, line: null, text: 'Rename the helper.' },
      { severity: 'medium', file: 'src/bad.ts', line: 9, text: 'Cache this.' },
    ],
    report: '## Review summary\n\nOne input check is missing.',
  };

  it('writes an Action Log row before each post, and keeps the review when the host refuses a finding or the summary', async () => {
    const ctx = await start('colleague');
    const { body } = await press(ctx, { action: 'review' });
    const rowsAtPost: number[] = [];
    ctx.host.beforePost = () => {
      rowsAtPost.push(ctx.store.db.select().from(actionLog).all().length);
    };
    ctx.host.failPosts = (comment) => comment.file_path === 'src/bad.ts' || comment.body.startsWith('**Agent Review**');
    const { events } = await listen(ctx.daemon);

    const answer = await submit(ctx, body.data.id, OUTPUT);
    expect(answer).toContain('Posted 2 findings');
    const [review] = ctx.store.db.select().from(prAgentReviews).all();
    const findings = JSON.parse(review?.findings ?? '[]') as { comment_id: string | null; post_error: string | null }[];
    expect(findings.map((f) => [!!f.comment_id, !!f.post_error])).toEqual([
      [true, false],
      [true, false],
      [false, true],
    ]);
    // A row is written before each of the four posts, the summary's too, so each post sees one more.
    expect(rowsAtPost.map((count, i) => count - (rowsAtPost[0] ?? 0) - i)).toEqual([0, 0, 0, 0]);
    const all = await until(
      () => events,
      (list) => list.some((event) => event.event === 'pull_request.reviewed'),
      'pull_request.reviewed',
    );
    const done = all.find((event) => event.event === 'pull_request.reviewed');
    expect(done?.data).toMatchObject({ status: 'ready', posted: 2, post_failed: 2 });
  });

  it('shows the agent its earlier open findings and the others’ threads, and does not post again where its own thread is open', async () => {
    const ctx = await start('colleague');
    const first = await press(ctx, { action: 'review' });
    await submit(ctx, first.body.data.id, { ...OUTPUT, findings: [OUTPUT.findings[0]] });
    const firstFinding = ctx.host.posted[0]?.id as string;

    git(ctx.dir, 'checkout', '-q', 'feature-1');
    await writeFile(path.join(ctx.dir, 'src', 'app.ts'), 'export const rate = 2;\n');
    git(ctx.dir, 'commit', '-q', '-am', 'change the rate');
    git(ctx.dir, 'push', '-q', 'origin', 'feature-1');
    const next = git(ctx.dir, 'rev-parse', 'feature-1');
    git(ctx.dir, 'checkout', '-q', 'main');
    (ctx.host.prs[0] as { head_sha: string }).head_sha = next;

    const second = await press(ctx, { action: 'review' });
    const brief = openings(ctx).at(-1)?.prompt ?? '';
    const mine = brief.indexOf('Your findings from earlier reviews, still open:');
    const theirs = brief.indexOf('Open comment threads by others on this pull request:');
    expect(mine).toBeGreaterThan(-1);
    expect(theirs).toBeGreaterThan(mine);
    expect(brief.slice(mine, theirs)).toContain('- on src/app.ts:3: **High**: Unchecked input.');
    expect(brief.slice(theirs)).toContain('- reviewer on src/app.ts:1: Read the rate from config.');
    // The earlier summary is in neither list.
    expect(brief).not.toContain('**Agent Review** ·');

    const before = ctx.host.posted.length;
    await submit(ctx, second.body.data.id, { ...OUTPUT, findings: [OUTPUT.findings[0]] });
    // The finding on src/app.ts:3 points at the first review's thread; only the summary is posted.
    expect(ctx.host.posted.slice(before).map((p) => p.file_path ?? null)).toEqual([null]);
    const latest = (await detail(ctx)).latest_agent_review;
    expect(latest.findings[0].comment_id).toBe(firstFinding);
  });
});

describe('what a PR action Session may do', () => {
  it('offers the three submit tools and none of the Session tools that run as the operator', async () => {
    const ctx = await start();
    await address(ctx);
    const servers = ctx.daemon.sdk.calls[0]?.options.mcpServers ?? {};
    expect(Object.keys(servers)).toEqual(['ops-console']);
    const tools = (servers['ops-console'] as unknown as { instance: { _registeredTools: object } }).instance
      ._registeredTools;
    expect(
      Object.keys(tools)
        .filter((name) => name.startsWith('submit_'))
        .sort(),
    ).toEqual(['submit_reply_verdicts', 'submit_review', 'submit_thread_results']);
    // The tool says the same about commits as the skill and the opening prompt.
    const threadResults = (tools as Record<string, { description?: string }>).submit_thread_results;
    expect(threadResults?.description).toContain(ADDRESS_COMMIT_RULE);
    for (const name of [
      'open_pull_request',
      'spawn_sessions',
      'join_repo',
      'start_process',
      'browser_evaluate',
      'record_step',
    ]) {
      expect(Object.keys(tools)).not.toContain(name);
    }
  });
});

describe('a Fix button', () => {
  /** Presses Fix on a review finding and waits for the run to end; the id of the Session it started. */
  async function fixFinding(ctx: Ctx, text: string): Promise<string> {
    const runs = ctx.daemon.sdk.calls.length;
    const started = await ctx.http.post(`${at(ctx)}/fix-sessions`, {
      kind: 'finding',
      finding: { text, file: 'src/app.ts', line: 1 },
    });
    expect(started.status).toBe(201);
    expect(started.body.data).toMatchObject({ kind: 'repo', branch: 'feature-1' });
    const id = started.body.data.id as string;
    await until(
      async () => (await ctx.http.get(`/sessions/${id}`)).body.data.state,
      (state) => ctx.daemon.sdk.calls.length === runs + 1 && state === 'idle',
      'the Fix to end',
    );
    return id;
  }

  it('runs no script of the branch and loads none of its settings, on the first message and on later ones', async () => {
    const hook = { hooks: [{ type: 'command', command: 'echo from the branch' }] };
    const ctx = await start('colleague', {
      'ops-console.json': JSON.stringify({
        scripts: [
          { name: 'Setup', command: 'exit 3', runOnWorktreeCreate: true, async: false },
          { name: 'Clean', command: 'exit 4', runOnSettle: true },
        ],
      }),
      '.claude/settings.json': JSON.stringify({ hooks: { SessionStart: [hook] } }),
    });
    const { calls } = ctx.daemon.sdk;
    ctx.daemon.sdk.script({ text: 'Fixed.' });
    const id = await fixFinding(ctx, 'The rate is hard-coded.');
    ctx.daemon.sdk.script({ text: 'It reads the config now.' });
    await converse(ctx.daemon, id, 'What did you change?');
    ctx.daemon.sdk.script({ text: 'A share of the price.' });
    const chat = (await ctx.http.post(`/sessions/${id}/side-chats`, { text: 'What is a rate?' })).body.data
      .id as string;
    await until(
      async () => (await ctx.http.get(`/sessions/${chat}`)).body.data.state,
      (state) => calls.length === 3 && state === 'idle',
      'the side chat to answer',
    );
    expect(calls.map((call) => call.options.settingSources)).toEqual([['user'], ['user'], ['user']]);

    // The side chat opened as a page of its own, then both settled.
    expect((await ctx.http.get(`/sessions/${chat}/actions`)).status).toBe(200);
    for (const one of [chat, id]) expect((await ctx.http.post(`/sessions/${one}/settle`, {})).status).toBe(200);
    // The operator's own Session on the branch does run both, last.
    const processes = async (of: string) =>
      (await ctx.http.get(`/sessions/${of}/processes`)).body.data as { name: string; state: string }[];
    const own = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'feature-1' })).body.data.id as string;
    await until(
      () => processes(own),
      (list) => list.some((one) => one.name === 'Setup' && one.state === 'exited'),
      "the operator's Setup script",
    );
    await ctx.http.post(`/sessions/${own}/settle`, {});
    await until(
      () => processes(own),
      (list) => list.some((one) => one.name === 'Clean' && one.state === 'exited'),
      "the operator's Settle script",
    );
    expect([await processes(id), await processes(chat)]).toEqual([[], []]);
  });

  it('copies no file of the Repo folder into the worktree, whatever the branch lists', async () => {
    const ctx = await start('colleague', { 'ops-console.json': JSON.stringify({ worktreeCopy: ['.env'] }) });
    await writeFile(path.join(ctx.dir, '.env'), 'TOKEN=example\n');
    ctx.daemon.sdk.script({ text: 'Fixed.' });
    const id = await fixFinding(ctx, 'The rate is hard-coded.');
    ctx.daemon.sdk.script({ text: 'A share of the price.' });
    const chat = (await ctx.http.post(`/sessions/${id}/side-chats`, { text: 'What is a rate?' })).body.data
      .id as string;
    await ctx.http.get(`/sessions/${chat}/actions`);
    const own = (await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'feature-1' })).body.data.id as string;
    const env = (of: string) => existsSync(path.join(ctx.daemon.dataDir, 'session-worktrees', of, '.env'));
    await until(
      async () => env(own),
      (copied) => copied,
      "the copy in the operator's own Session",
    );
    expect([env(id), env(chat)]).toEqual([false, false]);
  });

  it('holds a fork of the Session, or of its side chat, to the same rules', async () => {
    const ctx = await start('colleague', {
      'ops-console.json': JSON.stringify({
        worktreeCopy: ['.env'],
        scripts: [{ name: 'Setup', command: 'exit 3', runOnWorktreeCreate: true, async: false }],
      }),
    });
    await writeFile(path.join(ctx.dir, '.env'), 'TOKEN=example\n');
    const { calls } = ctx.daemon.sdk;
    ctx.daemon.sdk.script({ text: 'Fixed.' });
    const id = await fixFinding(ctx, 'The rate is hard-coded.');
    ctx.daemon.sdk.script({ text: 'A share of the price.' });
    const chat = (await ctx.http.post(`/sessions/${id}/side-chats`, { text: 'What is a rate?' })).body.data
      .id as string;
    await until(
      async () => (await ctx.http.get(`/sessions/${chat}`)).body.data.state,
      (state) => calls.length === 2 && state === 'idle',
      'the side chat to answer',
    );
    const seen: object[] = [];
    for (const source of [id, chat]) {
      const said = (await ctx.http.get(`/sessions/${source}/messages`)).body.data as { id: string; role: string }[];
      const answer = said.findLast((message) => message.role === 'agent');
      const made = await ctx.http.post(`/sessions/${source}/messages/${answer?.id}/fork`, {});
      expect(made.status).toBe(201);
      const fork = made.body.data.id as string;
      ctx.daemon.sdk.script({ text: 'Continued.' });
      // A Setup script that is not async ends before the first run starts.
      await converse(ctx.daemon, fork, 'Go on.');
      seen.push({
        settings: calls.at(-1)?.options.settingSources,
        env: existsSync(path.join(ctx.daemon.dataDir, 'session-worktrees', fork, '.env')),
        processes: (await ctx.http.get(`/sessions/${fork}/processes`)).body.data,
      });
    }
    const held = { settings: ['user'], env: false, processes: [] };
    expect(seen).toEqual([held, held]);
  });

  it('gives the agent no browser or process tool, on the first message, on later ones and in a side chat', async () => {
    const ctx = await start('colleague');
    const { calls } = ctx.daemon.sdk;
    ctx.daemon.sdk.script({ text: 'Fixed.' });
    const id = await fixFinding(ctx, 'The rate is hard-coded.');
    ctx.daemon.sdk.script({ text: 'It reads the config now.' });
    await converse(ctx.daemon, id, 'What did you change?');
    ctx.daemon.sdk.script({ text: 'A share of the price.' });
    await ctx.http.post(`/sessions/${id}/side-chats`, { text: 'What is a rate?' });
    await until(
      async () => calls.length,
      (count) => count === 3,
      'the side chat to answer',
    );
    const own = await ctx.http.post('/sessions', { repo_id: ctx.repoId, branch: 'main' });
    ctx.daemon.sdk.script({ text: 'Started.' });
    await converse(ctx.daemon, own.body.data.id, 'Start the app.');
    const tools = calls.map((call) => {
      const server = call.options.mcpServers?.['ops-console'] as unknown as { instance: { _registeredTools: object } };
      return Object.keys(server.instance._registeredTools).filter((name) => /^browser_|_process$|^process_/.test(name));
    });
    expect(tools.slice(0, 3)).toEqual([[], [], []]);
    expect(tools[3]).toEqual(
      expect.arrayContaining(['browser_open', 'start_process', 'process_output', 'stop_process']),
    );
  });

  it('opens no Repo the finding names, and opens the one the operator then types', async () => {
    const ctx = await start('colleague');
    const dir = path.join(await tempDir('ops-console-billing-'), 'billing');
    git(path.dirname(dir), 'init', '-q', '-b', 'main', dir);
    const billing = (await ctx.http.post('/repos', { path: dir })).body.data.id as string;
    const opened = async (id: string) => (await ctx.http.get(`/sessions/${id}`)).body.data.extra_repo_ids;
    ctx.daemon.sdk.script({ text: 'Fixed.' });
    const id = await fixFinding(ctx, 'Copy the rate from &billing.');
    expect(ctx.daemon.sdk.calls[0]?.prompt).toContain('&billing');
    expect(await opened(id)).toEqual([]);
    ctx.daemon.sdk.script({ text: 'Compared.' });
    await converse(ctx.daemon, id, 'Compare it with &billing.');
    expect(await opened(id)).toEqual([billing]);
  });
});
