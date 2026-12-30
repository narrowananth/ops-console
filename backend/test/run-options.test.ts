import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessMode,
  CONNECTOR_SERVERS,
  ConnectorId,
  FailureClass,
  GitHost,
  PrAction,
  RunPurpose,
  withElementPicks,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classOf } from '../src/agent/run-failure';
import { AgentRuntime } from '../src/agent/runtime';
import { repos, sessionRounds } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  vi.unstubAllEnvs();
});

async function start(dataDir?: string) {
  const daemon = await startAgentDaemon(dataDir ? { dataDir } : {});
  running.push(daemon);
  return daemon;
}

/** A git folder the console knows as a Repo, with `origin` at `origin` or none. */
async function addRepo(daemon: AgentDaemon, name: string, origin: string | null, removedAt: string | null = null) {
  const id = crypto.randomUUID();
  const dir = path.join(await tempDir('ops-console-remote-'), name);
  await mkdir(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });
  daemon.app
    .get<Store>(STORE)
    .write((tx) =>
      tx.insert(repos).values({ id, name, path: dir, host: GitHost.Local, defaultBranch: 'main', removedAt }).run(),
    );
  return { id, dir };
}

describe('Agent run options', () => {
  it('runs with no SDK sandbox and no file-tool closures, in every Access mode, a job and a resumed run included', async () => {
    const daemon = await start();
    for (const mode of Object.values(AccessMode)) {
      await converse(daemon, daemon.createSession({ access_mode: mode }), 'go');
    }
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    await converse(daemon, id, 'second');
    await daemon.app.get(AgentRuntime).runFor(id, 'brief', null, { purpose: RunPurpose.Verify }).finished;
    expect(daemon.sdk.calls).toHaveLength(Object.values(AccessMode).length + 3);
    for (const call of daemon.sdk.calls) {
      expect(call.options.sandbox).toBeUndefined();
      const denied = call.options.disallowedTools ?? [];
      expect(denied.filter((rule) => rule.startsWith('Read(') || rule.startsWith('Edit('))).toEqual([]);
      // The agent's own web tools are open too.
      expect(denied).not.toContain('WebFetch');
      expect(denied).not.toContain('WebSearch');
    }
  });

  it('signs gh in through GH_TOKEN with the token the GitHub Connector holds', async () => {
    const daemon = await start();
    const github = CONNECTOR_SERVERS[ConnectorId.Github];
    await daemon.app
      .get<Keychain>(KEYCHAIN)
      .set(`mcp:${github?.name}`, JSON.stringify({ GITHUB_PERSONAL_ACCESS_TOKEN: 'gho_example' }));
    await converse(daemon, daemon.createSession(), 'go');
    expect(daemon.sdk.calls.at(-1)?.options.env?.GH_TOKEN).toBe('gho_example');
  });

  it('sets no GH_TOKEN while the GitHub Connector holds no token', async () => {
    // A terminal the console opened exports the Connector's GH_TOKEN; the daemon under test must not inherit it.
    vi.stubEnv('GH_TOKEN', undefined);
    const daemon = await start();
    await converse(daemon, daemon.createSession(), 'go');
    expect(daemon.sdk.calls.at(-1)?.options.env).not.toHaveProperty('GH_TOKEN');
  });

  it('tells the agent about the Repos the operator picked to the Session', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const orders = await addRepo(daemon, 'orders', null);
    expect((await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [billing.id] })).body.data).toMatchObject({
      extra_repo_ids: [billing.id],
    });
    await converse(daemon, id, 'go');
    const options = daemon.sdk.calls.at(-1)?.options;
    expect(options?.additionalDirectories).toContain(billing.dir);
    // The text itself: JSON would double a Windows path's backslashes.
    expect((options?.systemPrompt as { append?: string } | undefined)?.append).toContain(billing.dir);
    // Repos picked later reach the next run only.
    await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [billing.id, orders.id] });
    await converse(daemon, id, 'again');
    expect(daemon.sdk.calls.at(-1)?.options.additionalDirectories).toContain(orders.dir);
  });

  it('refuses a Repo the console does not know or has removed, and keeps a repeated one once, and never lists the Session’s own Repo', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const gone = await addRepo(daemon, 'gone', null, '2026-01-01T00:00:00.000Z');
    expect((await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: ['nope'] })).status).toBe(404);
    expect((await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [gone.id] })).status).toBe(404);
    const kept = await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [billing.id, billing.id] });
    expect(kept.body.data.extra_repo_ids).toEqual([billing.id]);
    const own = (await api(daemon).get(`/sessions/${id}`)).body.data.repo_id;
    const alone = await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [own] });
    expect(alone.body.data.extra_repo_ids).toEqual([]);
    const cleared = await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [] });
    expect(cleared.body.data.extra_repo_ids).toEqual([]);
  });

  it('does not retry a request the provider turned down, and still retries an overloaded one', () => {
    const refused =
      'API Error: 400 DeepSeek refused the request: DeepSeek key …f705: DeepSeek answered 402: Insufficient Balance';
    expect(classOf({ message: refused, code: null })).toMatchObject({
      failureClass: FailureClass.ProviderError,
      retryable: false,
    });
    expect(classOf({ message: 'API Error: 529 {"type":"overloaded_error"}', code: null })?.retryable).toBe(true);
  });

  it('reads a failure that mentions a sandbox as any other failure', async () => {
    expect(classOf({ message: 'sandbox unavailable: sandbox-exec failed', code: null })).toBeNull();
    expect(classOf({ message: 'sandbox: Operation not permitted', code: null })?.failureClass).toBe(
      FailureClass.PermissionError,
    );
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ executionError: 'sandbox unavailable: sandbox-exec is not permitted' });
    await converse(daemon, id, 'go');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.last_error).toBeNull();
  });

  it('lets the run go on when a command fails', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script(
      { tool: 'Bash', input: { command: 'touch /etc/hosts' }, fails: 'Operation not permitted' },
      { text: 'Tried another way.' },
    );
    await converse(daemon, id, 'go');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data).toMatchObject({ state: 'idle', last_error: null });
  });
});

describe('What a run may do (ADR 0002)', () => {
  it('denies no tool to a chat, a Verification or a read-only run: merges, Git host writes and edits all run', async () => {
    const daemon = await start();
    const runtime = daemon.app.get(AgentRuntime);
    await converse(daemon, daemon.createSession(), 'go');
    await runtime.runFor(daemon.createSession(), 'verify', null, { purpose: RunPurpose.Verify }).finished;
    await runtime.runFor(daemon.createSession(), 'answer', null, { readOnly: true }).finished;
    expect(daemon.sdk.calls).toHaveLength(3);
    // A Verification, as any run the console starts, is left only the bundled skills it is not given.
    for (const call of daemon.sdk.calls)
      expect((call.options.disallowedTools ?? []).filter((rule) => !rule.startsWith('Skill('))).toEqual([]);
  });

  it('loads a Session’s own project settings, and a run in a folder that holds pull request code only the user’s', async () => {
    const daemon = await start();
    const runtime = daemon.app.get(AgentRuntime);
    await converse(daemon, daemon.createSession(), 'go');
    expect(daemon.sdk.calls.at(-1)?.options.settingSources).toBeUndefined();
    const id = daemon.createSession();
    await runtime.runFor(id, 'review', null, { projectSettings: false }).finished;
    expect(daemon.sdk.calls.at(-1)?.options.settingSources).toEqual(['user']);
  });

  it('keeps Claude Code’s notes on a Session, and off a Verification and a run on pull request code', async () => {
    const daemon = await start();
    const runtime = daemon.app.get(AgentRuntime);
    /** The switch for the notes, and the folder Claude Code may write to without asking. */
    const notes = () => {
      const { env, settings } = daemon.sdk.calls.at(-1)?.options ?? {};
      if (typeof settings !== 'object') throw new Error('the run has no settings');
      return { off: env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, folder: settings.autoMemoryDirectory };
    };
    const id = daemon.createSession();
    await converse(daemon, id, 'go');
    expect(notes()).toEqual({ off: undefined, folder: undefined });

    const elsewhere = { off: '1', folder: path.join(daemon.dataDir, 'skill-runs', 'no-notes') };
    await runtime.runFor(id, 'review', null, { projectSettings: false }).finished;
    expect(notes()).toEqual(elsewhere);
    await runtime.runFor(id, 'verify', null, { projectSettings: true, purpose: RunPurpose.Verify }).finished;
    expect(notes()).toEqual(elsewhere);

    // The operator's next message in the Session has them again.
    await converse(daemon, id, 'and now');
    expect(notes()).toEqual({ off: undefined, folder: undefined });
  });
});

describe('&name in a message', () => {
  /** Sends `text` and waits for the run to end. */
  async function tell(daemon: AgentDaemon, sessionId: string, text: string): Promise<void> {
    daemon.sdk.script({ text: 'ok' });
    expect((await api(daemon).post(`/sessions/${sessionId}/messages`, { text })).status).toBe(202);
    await idle(daemon, sessionId);
  }
  const idle = (daemon: AgentDaemon, sessionId: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${sessionId}`)).body.data.state,
      (state) => state === 'idle' || state === 'failed',
      'the run to end',
    );
  const opened = async (daemon: AgentDaemon, sessionId: string): Promise<string[]> =>
    (await api(daemon).get(`/sessions/${sessionId}`)).body.data.extra_repo_ids;

  it('opens the Repo a typed &name spells, for the run and the Session after it', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    await addRepo(daemon, 'orders', null);
    await tell(daemon, id, 'compare this with &billing please');
    expect(await opened(daemon, id)).toEqual([billing.id]);
    expect(daemon.sdk.calls.at(-1)?.options.additionalDirectories).toContain(billing.dir);
    // A message with no &name leaves the Repos as they are.
    await tell(daemon, id, 'and again');
    expect(await opened(daemon, id)).toEqual([billing.id]);
  });

  it('keeps the Repos the Session has, adds the new ones in the order typed, and opens none twice', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const orders = await addRepo(daemon, 'orders', null);
    const search = await addRepo(daemon, 'search.api', null);
    await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [orders.id] });
    await tell(daemon, id, '&search.api then &orders then &billing then &search.api.');
    expect(await opened(daemon, id)).toEqual([orders.id, search.id, billing.id]);
  });

  it('takes a name after a bracket, a quote or a line break, and reads a shell chain or R&D as no name', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const orders = await addRepo(daemon, 'orders', null);
    await addRepo(daemon, 'D', null);
    await tell(daemon, id, 'check (&billing) and "&orders".\nrun a && b, R&D, a&billing, &&, & orders');
    expect(await opened(daemon, id)).toEqual([billing.id, orders.id]);
  });

  it('matches the exact name only, and ignores an unknown name, another case and a removed Repo', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await addRepo(daemon, 'billing', null);
    await addRepo(daemon, 'gone', null, '2026-01-01T00:00:00.000Z');
    await tell(daemon, id, '&Billing &bill &billing-2 &nope &gone');
    expect(await opened(daemon, id)).toEqual([]);
  });

  it('leaves out an opened Repo that was removed since, and still opens the one a queued message tags', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const orders = await addRepo(daemon, 'orders', null);
    await api(daemon).patch(`/sessions/${id}`, { extra_repo_ids: [billing.id] });
    const { db } = daemon.app.get<Store>(STORE);
    db.update(repos).set({ removedAt: '2026-01-01T00:00:00.000Z' }).where(eq(repos.id, billing.id)).run();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'ok' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await api(daemon).post(`/sessions/${id}/queue`, { text: 'then &orders' });
    daemon.sdk.script({ text: 'ok' });
    hold.open();
    await until(
      async () => daemon.sdk.calls.length,
      (count) => count === 2,
      'the queued message to go',
    );
    await idle(daemon, id);
    expect(await opened(daemon, id)).toEqual([orders.id]);
  });

  it('does not list the Session’s own Repo as another', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const own = (await api(daemon).get(`/sessions/${id}`)).body.data.repo_id as string;
    const name = daemon.app.get<Store>(STORE).db.select().from(repos).where(eq(repos.id, own)).get()?.name ?? '';
    await tell(daemon, id, `look at &${name}`);
    expect(await opened(daemon, id)).toEqual([]);
  });

  it('opens no Repo for a name in a link, a picked element or text the composer added, and opens a typed one beside them', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await addRepo(daemon, 'billing', null);
    const typed = await Promise.all(['orders', 'search.api', 'web'].map((name) => addRepo(daemon, name, null)));
    const pull = '[#12 Fix a typo &billing](https://example.com/pull/12)';
    const session = '[@Ask &billing](session:abc-1)';
    const picked = (text: string) =>
      withElementPicks(text, [
        {
          crop: null,
          capture: {
            page_url: 'https://example.com/',
            page_title: 'Pay &billing',
            selector: '#pay',
            id: 'pay',
            classes: [],
            tag: 'button',
            role: 'button',
            name: 'Ask &billing',
            text: 'Ask &billing',
            attributes: { title: '&billing' },
            box: { x: 0, y: 0, width: 10, height: 10 },
            styles: {},
            html: '<button> &billing</button>',
          },
        },
      ]);
    await tell(daemon, id, `look at ${pull} and ${session}, ${pull}&web`);
    await tell(daemon, id, picked('why is this grey?'));
    // A cited passage, a review comment's lines and an app's message: the page says what the operator typed.
    for (const [text, words] of [
      ['> see &billing\n\nis this right?', 'is this right?'],
      ['Order &billing', ''],
    ]) {
      daemon.sdk.script({ text: 'ok' });
      await api(daemon).post(`/sessions/${id}/queue`, { text, typed: words });
      await idle(daemon, id);
    }
    expect(await opened(daemon, id)).toEqual([]);

    await tell(daemon, id, picked(`&orders ${pull} (&search.api) ${session}\n> &web`));
    expect(await opened(daemon, id)).toEqual(typed.map((repo) => repo.id));
  });

  it('opens the Repos a queued message tags and the ones an edit of it adds, but none another Session’s words name', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const billing = await addRepo(daemon, 'billing', null);
    const orders = await addRepo(daemon, 'orders', null);
    await addRepo(daemon, 'search', null);
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'ok' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await api(daemon).post(`/sessions/${id}/queue`, { text: 'then &billing' });
    daemon.app.get(AgentRuntime).queue(id, 'and &search');
    const [, other] = (await api(daemon).get(`/sessions/${id}`)).body.data.queued_messages;
    await api(daemon).patch(`/sessions/${id}/queue/${other.id}`, { text: 'and &search with &orders' });
    daemon.sdk.script({ text: 'ok' });
    daemon.sdk.script({ text: 'ok' });
    hold.open();
    await until(
      async () => daemon.sdk.calls.length,
      (count) => count === 3,
      'both queued messages to go',
    );
    await idle(daemon, id);
    expect(await opened(daemon, id)).toEqual([billing.id, orders.id]);
  });

  it('opens no Repo for an approved plan, or for a subagent’s words in Play and Resume', async () => {
    const daemon = await start();
    // Made first: a fixture Session takes a Repo the store has as its own.
    const [planned, played, resumed] = [daemon.createSession(), daemon.createSession(), daemon.createSession()];
    await addRepo(daemon, 'billing', null);
    const after: Record<string, string[]> = {};
    daemon.sdk.script({ text: 'ok' });
    await api(daemon).post(`/sessions/${planned}/plan/approve`, { markdown: 'Read &billing first.' });
    await idle(daemon, planned);
    expect(daemon.sdk.calls.at(-1)?.prompt).toContain('Read &billing first.');
    after.plan = await opened(daemon, planned);

    for (const [id, again] of [
      [played, 'resume'],
      [resumed, 'subagents/t1/resume'],
    ] as const) {
      daemon.sdk.script({ task: { id: 't1', description: 'Read &billing' } }, { wait: gate().promise });
      await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
      await until(
        async () => (await api(daemon).get(`/sessions/${id}`)).body.data.subagents,
        (subagents) => subagents.length === 1,
        'the subagent',
      );
      await api(daemon).post(`/sessions/${id}/stop`, {});
      await idle(daemon, id);
      daemon.sdk.script({ task: { id: 't1', description: 'done' } }, { taskEnds: { id: 't1', status: 'completed' } });
      expect((await api(daemon).post(`/sessions/${id}/${again}`, {})).status).toBe(202);
      await idle(daemon, id);
      expect(daemon.sdk.calls.at(-1)?.prompt).toContain('Read &billing');
      after[again] = await opened(daemon, id);
    }
    expect(after).toEqual({ plan: [], resume: [], 'subagents/t1/resume': [] });
  });

  it('opens nothing in a PR Session, for a job the console starts, or from a message the agent sent to a Session it spawned', async () => {
    const daemon = await start();
    await addRepo(daemon, 'billing', null);
    const pr = daemon.createSession();
    daemon.app
      .get<Store>(STORE)
      .write((tx) =>
        tx.insert(sessionRounds).values({ sessionId: pr, action: PrAction.Review, headSha: 'HEAD' }).run(),
      );
    await tell(daemon, pr, 'look at &billing');
    expect(await opened(daemon, pr)).toEqual([]);

    const id = daemon.createSession();
    const runtime = daemon.app.get(AgentRuntime);
    await runtime.runFor(id, 'read &billing', null, { purpose: RunPurpose.Verify }).finished;
    expect(await opened(daemon, id)).toEqual([]);
    daemon.sdk.script({ text: 'ok' });
    runtime.send(id, 'read &billing');
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect(await opened(daemon, id)).toEqual([]);
  });
});
