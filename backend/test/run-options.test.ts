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
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { classOf } from '../src/agent/run-failure';
import { AgentRuntime, HOST_WRITE_DENIALS } from '../src/agent/runtime';
import { repos, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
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
    expect(JSON.stringify(options?.systemPrompt)).toContain(billing.dir);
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

describe('What a run may not do (ADR 0002)', () => {
  it('denies the hosts’ merge endpoints to every run, not only the merge commands', async () => {
    const daemon = await start();
    await converse(daemon, daemon.createSession(), 'go');
    const denied = daemon.sdk.calls.at(-1)?.options.disallowedTools ?? [];
    expect(denied).toEqual(
      expect.arrayContaining([
        'Bash(gh pr merge:*)',
        'Bash(*pulls/*/merge*)',
        'Bash(*merge_requests/*/merge*)',
        'Bash(*pullrequests/*/merge*)',
        'Bash(*mergePullRequest*)',
        'Bash(*enablePullRequestAutoMerge*)',
      ]),
    );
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

  it('holds a Verification away from Git host writes and writable Connections', async () => {
    const daemon = await start();
    const runtime = daemon.app.get(AgentRuntime);
    await runtime.runFor(daemon.createSession(), 'verify', null, { purpose: RunPurpose.Verify }).finished;
    const verify = daemon.sdk.calls.at(-1)?.options.disallowedTools ?? [];
    expect(verify).toEqual(expect.arrayContaining(HOST_WRITE_DENIALS));
    await runtime.runFor(daemon.createSession(), 'chat', null, {}).finished;
    expect(daemon.sdk.calls.at(-1)?.options.disallowedTools).not.toContain('Bash(git push:*)');
  });

  it('gives a read-only run no edit tools', async () => {
    const daemon = await start();
    const runtime = daemon.app.get(AgentRuntime);
    await runtime.runFor(daemon.createSession(), 'answer', null, { readOnly: true }).finished;
    const call = daemon.sdk.calls.at(-1);
    expect(call?.options.disallowedTools).toEqual(
      expect.arrayContaining(['Edit', 'MultiEdit', 'NotebookEdit', 'Write']),
    );
  });
});

describe('&name in a message', () => {
  /** Sends `text` and waits for the run to end. */
  async function tell(daemon: AgentDaemon, sessionId: string, text: string): Promise<void> {
    daemon.sdk.script({ text: 'ok' });
    expect((await api(daemon).post(`/sessions/${sessionId}/messages`, { text })).status).toBe(202);
    await until(
      async () => (await api(daemon).get(`/sessions/${sessionId}`)).body.data.state,
      (state) => state === 'idle' || state === 'failed',
      'the run to end',
    );
  }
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

  it('does not list the Session’s own Repo as another', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const own = (await api(daemon).get(`/sessions/${id}`)).body.data.repo_id as string;
    const name = daemon.app.get<Store>(STORE).db.select().from(repos).where(eq(repos.id, own)).get()?.name ?? '';
    await tell(daemon, id, `look at &${name}`);
    expect(await opened(daemon, id)).toEqual([]);
  });

  it('opens nothing in a PR Session, for a job the console starts, or from a message the agent sent to a Session it spawned', async () => {
    const daemon = await start();
    await addRepo(daemon, 'billing', null);
    const pr = daemon.createSession();
    daemon.app
      .get<Store>(STORE)
      .write((tx) => tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, pr)).run());
    await tell(daemon, pr, 'look at &billing');
    expect(await opened(daemon, pr)).toEqual([]);

    const id = daemon.createSession();
    const runtime = daemon.app.get(AgentRuntime);
    await runtime.runFor(id, 'read &billing', null, { purpose: RunPurpose.Verify }).finished;
    expect(await opened(daemon, id)).toEqual([]);
    daemon.sdk.script({ text: 'ok' });
    runtime.send(id, 'read &billing', undefined, { spawned: true });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect(await opened(daemon, id)).toEqual([]);
  });
});
