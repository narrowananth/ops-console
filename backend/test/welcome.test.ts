import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReposModule } from '../src/repos/repos.module';
import { readClaudeHead, readCodexHead, titleOf } from '../src/welcome/past-work';
import { WelcomeModule } from '../src/welcome/welcome.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(await realpath(await tempDir('ops-console-git-')), name);
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

const jsonl = (...entries: object[]) => `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;

/** A Claude Code transcript for `cwd`, as its CLI writes one. */
async function claudeConversation(home: string, cwd: string, id: string, prompt: string, at = new Date()) {
  const dir = path.join(home, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(
    file,
    jsonl(
      { type: 'user', isMeta: true, cwd, sessionId: id, message: { role: 'user', content: '<command-name>/init' } },
      {
        type: 'user',
        cwd,
        sessionId: id,
        gitBranch: 'feature/a',
        timestamp: '2026-12-01T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: `${prompt}\nmore detail` }] },
      },
      {
        type: 'assistant',
        cwd,
        sessionId: id,
        message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      },
    ),
  );
  await utimes(file, at, at);
  return file;
}

async function codexConversation(home: string, cwd: string, id: string, prompt: string) {
  const dir = path.join(home, 'sessions', '2026', '12', '02');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-02T09-00-00-${id}.jsonl`);
  await writeFile(
    file,
    jsonl(
      { type: 'session_meta', payload: { id, cwd, timestamp: '2026-12-02T09:00:00Z', git: { branch: 'main' } } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>' }] },
      },
      { type: 'event_msg', payload: { type: 'user_message', message: prompt } },
    ),
  );
  return file;
}

async function start() {
  const claude = await tempDir('ops-console-claude-home-');
  const codex = await tempDir('ops-console-codex-home-');
  const daemon = await startAgentDaemon({
    modules: [ReposModule.forRoot(), WelcomeModule.forRoot({ folders: { claude, codex } })],
  });
  running.push(daemon);
  return { daemon, claude, codex };
}

describe('reading a conversation file', () => {
  it("takes Claude Code's folder, branch and first typed prompt, skipping what the CLI adds", () => {
    const read = readClaudeHead([
      JSON.stringify({ type: 'user', cwd: '/w', sessionId: 's1', message: { content: 'Caveat: the messages below' } }),
      JSON.stringify({
        type: 'user',
        cwd: '/w',
        sessionId: 's1',
        gitBranch: 'HEAD',
        message: { content: 'Fix the login' },
      }),
    ]);
    expect(read).toEqual({ id: 's1', cwd: '/w', title: 'Fix the login', branch: null, startedAt: null });
  });

  it('names a Claude Code conversation by its summary once it has one', () => {
    const read = readClaudeHead([
      JSON.stringify({ type: 'summary', summary: 'Login fix' }),
      JSON.stringify({ type: 'user', cwd: '/w', sessionId: 's1', message: { content: 'Fix the login' } }),
    ]);
    expect(read?.title).toBe('Login fix');
  });

  it("takes Codex's thread id and folder from its session_meta line", () => {
    const read = readCodexHead([
      JSON.stringify({ type: 'session_meta', payload: { id: 't1', cwd: '/w', git: { branch: 'dev' } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Add tests' } }),
    ]);
    expect(read).toEqual({ id: 't1', cwd: '/w', title: 'Add tests', branch: 'dev', startedAt: null });
  });

  it('cuts a long title and drops a file with no prompt', () => {
    expect(titleOf('x'.repeat(200))?.length).toBe(80);
    expect(readClaudeHead([JSON.stringify({ type: 'user', cwd: '/w', sessionId: 's' })])).toBeNull();
  });
});

describe('Welcome', () => {
  it('is due on a fresh console, and done once completed', async () => {
    const { daemon } = await start();
    expect((await api(daemon).get('/welcome')).body.data).toEqual({ completed_at: null, fresh: true });
    const done = await api(daemon).post('/welcome/complete');
    expect(done.status).toBe(200);
    expect(done.body.data.completed_at).toEqual(expect.any(String));
    expect((await api(daemon).get('/settings')).body.data.welcome_completed_at).toBe(done.body.data.completed_at);
  });

  it('lists the folders the CLIs worked in, newest first, and picks a git folder with recent work', async () => {
    const { daemon, claude, codex } = await start();
    const repo = await makeRepo('orders-api');
    const plain = await realpath(await tempDir('ops-console-plain-'));
    const old = new Date(Date.now() - 90 * 86_400_000);
    for (const id of ['c1', 'c2', 'c3']) await claudeConversation(claude, repo, id, `Task ${id}`);
    await claudeConversation(claude, plain, 'c4', 'Notes', old);
    await codexConversation(codex, repo, 'x1', 'Codex task');

    const work = (await api(daemon).get('/welcome/past-work')).body.data;
    expect(work.agents.map((one: { found: boolean }) => one.found)).toEqual([true, true]);
    expect(work.projects.map((one: { path: string }) => one.path)).toEqual([repo, plain]);
    const [first, second] = work.projects;
    expect(first).toMatchObject({ name: 'orders-api', exists: true, git: true, repo_id: null, recent: true });
    expect(first.conversations).toHaveLength(4);
    expect(first.conversations.find((one: { id: string }) => one.id === 'c1')).toMatchObject({
      agent: 'claude',
      title: 'Task c1',
      branch: 'feature/a',
      session_id: null,
    });
    expect(second).toMatchObject({ git: false, recent: false });
  });

  it('imports the Repo and its conversations as Sessions that resume them, once', async () => {
    const { daemon, claude, codex } = await start();
    const repo = await makeRepo('orders-api');
    const plain = await realpath(await tempDir('ops-console-plain-'));
    await claudeConversation(claude, repo, 'c1', 'Fix the login');
    await codexConversation(codex, repo, 'x1', 'Codex task');

    const answer = await api(daemon).post('/welcome/import', { paths: [repo, plain], conversations: true });
    expect(answer.status).toBe(200);
    expect(answer.body.data.repos).toBe(1);
    expect(answer.body.data.sessions).toBe(1);
    expect(answer.body.data.skipped).toEqual([
      { path: repo, reason: '1 Codex conversation: no Codex account to hold them' },
      { path: plain, reason: 'Not a git repository' },
    ]);

    const listed = (await api(daemon).get('/sessions?kind=repo')).body.data;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ title: 'Fix the login', workspace_mode: 'folder', agent: 'claude' });
    const copy = path.join(daemon.home, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), 'c1.jsonl');
    expect(existsSync(copy)).toBe(true);
    expect(await readFile(copy, 'utf8')).toContain('Fix the login');

    const again = await api(daemon).post('/welcome/import', { paths: [repo], conversations: true });
    expect(again.body.data).toMatchObject({ repos: 0, sessions: 0 });
    const work = (await api(daemon).get('/welcome/past-work')).body.data;
    expect(work.projects[0].repo_id).toEqual(expect.any(String));
    expect(work.projects[0].conversations.find((one: { id: string }) => one.id === 'c1').session_id).toBe(listed[0].id);
    expect((await api(daemon).get('/welcome')).body.data.fresh).toBe(false);
  });

  it('imports only the Repo when conversations stay behind', async () => {
    const { daemon, claude } = await start();
    const repo = await makeRepo('billing-api');
    await claudeConversation(claude, repo, 'c1', 'Fix the login');
    const answer = await api(daemon).post('/welcome/import', { paths: [repo], conversations: false });
    expect(answer.body.data).toEqual({ repos: 1, sessions: 0, skipped: [] });
    expect((await api(daemon).get('/sessions?kind=repo')).body.data).toEqual([]);
  });

  it('refuses an empty import', async () => {
    const { daemon } = await start();
    expect((await api(daemon).post('/welcome/import', { paths: [], conversations: true })).status).toBe(400);
  });

  it("imports the conversations picked one by one, each in its own folder's Repo, once", async () => {
    const { daemon, claude, codex } = await start();
    const orders = await makeRepo('orders-api');
    const billing = await makeRepo('billing-api');
    await claudeConversation(claude, orders, 'c1', 'Fix the login');
    await claudeConversation(claude, orders, 'c2', 'Left behind');
    await claudeConversation(claude, billing, 'c3', 'Refund flow');
    await codexConversation(codex, billing, 'x1', 'Codex task');
    const picked = {
      conversations: [
        { agent: 'claude', id: 'c1' },
        { agent: 'claude', id: 'c3' },
        { agent: 'codex', id: 'x1' },
        { agent: 'claude', id: 'gone' },
      ],
    };

    const answer = await api(daemon).post('/welcome/import-conversations', picked);
    expect(answer.status).toBe(200);
    expect(answer.body.data).toEqual({
      repos: 2,
      sessions: 2,
      skipped: [
        { path: billing, reason: '1 Codex conversation: no Codex account to hold them' },
        { path: 'claude:gone', reason: "Not found in the agent's history" },
      ],
    });
    const titles = (await api(daemon).get('/sessions?kind=repo')).body.data.map((one: { title: string }) => one.title);
    expect(titles.sort()).toEqual(['Fix the login', 'Refund flow']);

    const again = await api(daemon).post('/welcome/import-conversations', picked);
    expect(again.body.data).toMatchObject({ repos: 0, sessions: 0 });
    expect((await api(daemon).get('/sessions?kind=repo')).body.data).toHaveLength(2);
  });

  it('refuses an empty pick', async () => {
    const { daemon } = await start();
    expect((await api(daemon).post('/welcome/import-conversations', { conversations: [] })).status).toBe(400);
  });
});
