import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessMode,
  type ProjectAction,
  parseProjectFile,
  projectFileJsonSchema,
  type Repo,
  SessionKind,
  type SessionProcess,
  stripLenientJson,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionKinds } from '../src/agent/session-kinds';
import { SessionsService } from '../src/agent/sessions.service';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ProcessesModule } from '../src/processes/processes.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { WorkspaceSessionsService } from '../src/workspace/workspace-sessions.service';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'protocol.file.allow=always', ...args],
    { cwd, stdio: 'pipe' },
  )
    .toString()
    .trim();

async function commitRepo(dir: string, files: Record<string, string>): Promise<void> {
  await mkdir(dir, { recursive: true });
  if (!existsSync(path.join(dir, '.git'))) git(dir, 'init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'change');
}

/** A daemon with Repos, worktrees and Session processes, and a Repo holding `files` on `main`. */
async function start(files: Record<string, string> = {}, policy?: object) {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    ...(policy === undefined ? {} : { policy }),
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost(), opener: async () => undefined }),
      ProcessesModule.forRoot(),
    ],
  });
  running.push(daemon);
  const dir = path.join(await tempDir('ops-console-pf-'), 'orders-api');
  await commitRepo(dir, { 'README.md': 'hello\n', ...files });
  const http = api(daemon);
  const repo = (await http.post('/repos', { path: dir })).body.data as Repo;
  const session = async (body: Record<string, unknown> = {}) => {
    const answer = await http.post('/sessions', { repo_id: repo.id, branch: 'main', ...body });
    return answer;
  };
  const processes = async (sessionId: string): Promise<SessionProcess[]> =>
    (await http.get(`/sessions/${sessionId}/processes`)).body.data;
  return { daemon, http, dir, repo, session, processes };
}

const file = (value: unknown) => JSON.stringify(value, null, 2);

/** Scripts run in PowerShell on Windows, which reads a variable as `$env:NAME`, and in `sh` elsewhere. */
const WINDOWS = process.platform === 'win32';
const ENV_ACTION = WINDOWS
  ? 'echo "$($env:OPS_CONSOLE_SESSION_ID):$env:NO_COLOR"; (Get-Location).Path'
  : 'echo "$OPS_CONSOLE_SESSION_ID:$NO_COLOR"; pwd -P';

describe('the Project file as text', () => {
  it('reads comments, trailing commas and a byte-order mark, and keeps // inside strings', () => {
    const text = `﻿{
      // the dev server
      "scripts": [
        { "name": "Dev", "command": "echo http://localhost:3000", /* note */ },
      ],
    }`;
    const parsed = parseProjectFile(text);
    expect(parsed).toEqual({
      ok: true,
      file: { scripts: [{ name: 'Dev', command: 'echo http://localhost:3000' }] },
      unknownKeys: [],
    });
    expect(stripLenientJson('{"a": "x // y", }')).toBe('{"a": "x // y" }');
  });

  it('names the first error with its place in the file, and the keys it does not know', () => {
    expect(
      parseProjectFile(
        file({
          scripts: [
            { name: 'Dev', command: 'x' },
            { name: 'Lint', command: '' },
          ],
        }),
      ),
    ).toEqual({
      ok: false,
      error: expect.stringMatching(/^scripts\[1\]\.command: /),
    });
    expect(parseProjectFile(file({ scripts: [{ name: 'A', command: 'a', icon: 'rocket' }] }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^scripts\[0\]\.icon: /),
    });
    expect(parseProjectFile('{ not json')).toMatchObject({ ok: false, error: expect.stringMatching(/^not JSON/) });
    expect(parseProjectFile(file({ scripts: [], defaults: {}, sessions: 1 }))).toMatchObject({
      ok: true,
      unknownKeys: ['defaults', 'sessions'],
    });
    const fifty = Array.from({ length: 51 }, (_, n) => ({ name: `s${n}`, command: 'x' }));
    expect(parseProjectFile(file({ scripts: fifty }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^scripts:/),
    });
  });

  it('publishes the JSON Schema the site serves', async () => {
    const site = JSON.parse(
      await readFile(path.resolve(import.meta.dirname, '../../site/schema/ops-console.json'), 'utf8'),
    );
    expect(site).toEqual(projectFileJsonSchema());
  });
});

describe('the Repos page', () => {
  it('shows the file, an invalid one with its error, and none for a Repo without one', async () => {
    const { http, dir, repo } = await start({
      'ops-console.json': file({
        iconPath: 'brand/mark.svg',
        ignoreRepositories: ['vendor/big'],
        worktreeSubmodules: 'none',
        scripts: [{ name: 'Install', command: 'true', runOnWorktreeCreate: true }],
        extra: true,
      }),
    });
    expect(repo.project_file).toMatchObject({
      status: 'ok',
      script_count: 1,
      unknown_keys: ['extra'],
      icon_path: 'brand/mark.svg',
      worktree_submodules: 'none',
      ignore_repositories: ['vendor/big'],
    });
    await writeFile(path.join(dir, 'ops-console.json'), file({ scripts: [{ name: 'x' }] }));
    const invalid = (await http.get(`/repos/${repo.id}`)).body.data as Repo;
    expect(invalid.project_file).toMatchObject({
      status: 'invalid',
      error: expect.stringMatching(/^scripts\[0\]\.command/),
    });
    const text = await http.get(`/repos/${repo.id}/project-file`);
    expect(text.body.data.text).toContain('"name": "x"');
  });

  it('serves the icon the file names, then the usual places, and 404 for none', async () => {
    const { http, dir, repo } = await start({ 'public/favicon.svg': '<svg id="usual"/>' });
    const usual = await http.get(`/repos/${repo.id}/icon`);
    expect(usual.status).toBe(200);
    expect(usual.headers['content-type']).toContain('image/svg+xml');
    expect(String(usual.body)).toContain('usual');
    await commitRepo(dir, {
      'brand/mark.svg': '<svg id="mine"/>',
      'ops-console.json': file({ iconPath: 'brand/mark.svg' }),
    });
    expect(String((await http.get(`/repos/${repo.id}/icon`)).body)).toContain('mine');
    await writeFile(path.join(dir, 'ops-console.json'), file({ iconPath: '../../etc/passwd.svg' }));
    git(dir, 'rm', '-q', 'public/favicon.svg', 'brand/mark.svg');
    expect((await http.get(`/repos/${repo.id}/icon`)).status).toBe(404);
  });

  it('imports the repositories of a plain folder, leaving out what its file ignores', async () => {
    const { http } = await start();
    const top = await tempDir('ops-console-shop-');
    await commitRepo(path.join(top, 'api'), { 'a.txt': 'a' });
    await commitRepo(path.join(top, 'packages', 'web'), { 'b.txt': 'b' });
    await commitRepo(path.join(top, 'vendor', 'big'), { 'c.txt': 'c' });
    await writeFile(path.join(top, 'ops-console.json'), file({ ignoreRepositories: ['vendor/big'] }));
    const answer = await http.post('/repos/folder-imports', { path: top });
    expect(answer.status).toBe(201);
    expect(answer.body.data.imported.map((repo: Repo) => repo.name).sort()).toEqual(['api', 'web']);
    expect(answer.body.data.ignored).toEqual([path.join('vendor', 'big')]);
    const again = await http.post('/repos/folder-imports', { path: top });
    expect(again.body.data.skipped).toHaveLength(2);
  });
});

describe('Actions', () => {
  it("lists the Repo's own Actions first, then the file's, and runs one with the console's variables", async () => {
    const { http, repo, session, processes } = await start({
      'ops-console.json': file({
        scripts: [
          { name: 'Env', command: ENV_ACTION, icon: 'debug' },
          { name: 'Lint', command: 'echo from-file' },
        ],
      }),
    });
    const put = await http.put(`/repos/${repo.id}/actions`, {
      actions: [{ name: 'Lint', command: 'echo mine', icon: 'lint' }],
    });
    expect(put.body.data.actions).toHaveLength(1);
    const twice = await http.put(`/repos/${repo.id}/actions`, {
      actions: [
        { name: 'Lint', command: 'a' },
        { name: 'lint', command: 'b' },
      ],
    });
    expect(twice.status).toBe(400);

    const id = (await session()).body.data.id as string;
    const listed = await http.get(`/sessions/${id}/actions`);
    expect(listed.body.data.map((action: ProjectAction) => [action.id, action.source, action.command])).toEqual([
      ['lint', 'repo', 'echo mine'],
      ['env', 'ops-console.json', ENV_ACTION],
    ]);
    const scripts = (await http.get(`/sessions/${id}/scripts`)).body.data.scripts;
    expect(
      scripts
        .slice(0, 2)
        .map((script: { id: string; source: string; icon?: string }) => [script.id, script.source, script.icon]),
    ).toEqual([
      ['action:lint', 'Repo actions', 'lint'],
      ['action:env', 'ops-console.json', 'debug'],
    ]);

    const run = await http.post(`/sessions/${id}/actions/env/runs`, {});
    expect(run.status).toBe(201);
    expect(run.body.data).toMatchObject({ name: 'Env', action_id: 'env', role: null });
    const done = await until(
      () => processes(id),
      (list) => list.some((one) => one.id === run.body.data.id && one.state === 'exited'),
    );
    expect(done.find((one) => one.id === run.body.data.id)?.exit_code).toBe(0);
    // The dock's menu starts it by its script id too.
    const fromMenu = await http.post(`/sessions/${id}/processes`, { name: 'Lint', script: 'action:lint' });
    expect(fromMenu.body.data).toMatchObject({ action_id: 'lint', command: 'echo mine' });
    expect((await http.post(`/sessions/${id}/actions/nope/runs`, {})).status).toBe(404);
  });

  it("says why an invalid file adds no Actions, and keeps the Repo's own", async () => {
    const { http, repo, session } = await start({ 'ops-console.json': '{ "scripts": 3 }' });
    await http.put(`/repos/${repo.id}/actions`, { actions: [{ name: 'Test', command: 'true' }] });
    const id = (await session()).body.data.id as string;
    const listed = await http.get(`/sessions/${id}/actions`);
    expect(listed.body.data.map((action: ProjectAction) => action.id)).toEqual(['test']);
    expect(listed.body.meta.error).toMatch(/^scripts: /);
  });
});

describe('the Setup script', () => {
  it('starts when the worktree is made, with the env, and the agent is told', async () => {
    const { daemon, session, processes } = await start({
      'ops-console.json': file({
        scripts: [
          {
            name: 'Install',
            command: WINDOWS
              ? 'echo $env:OPS_CONSOLE_WORKTREE_PATH | Out-File -Encoding ascii installed.txt'
              : 'echo "$OPS_CONSOLE_WORKTREE_PATH" > installed.txt',
            runOnWorktreeCreate: true,
          },
          { name: 'Other', command: 'true', runOnWorktreeCreate: true },
        ],
      }),
    });
    const id = (await session()).body.data.id as string;
    const tree = path.join(daemon.dataDir, 'session-worktrees', id);
    const list = await until(
      () => processes(id),
      (found) => found.some((one) => one.state === 'exited'),
    );
    // t3code runs one Setup script: the first marked.
    expect(list.map((one) => [one.name, one.role])).toEqual([['Install', 'setup']]);
    expect((await readFile(path.join(tree, 'installed.txt'), 'utf8')).trim()).toBe(tree);
    const row = daemon.app.get(SessionsService).get(id);
    expect(daemon.app.get(SessionKinds).notesFor(row)).toMatch(/Install \(`echo .*`\): finished/);
  });

  it('holds the first run until a Setup script with async false exits', async () => {
    const { daemon, dir, session } = await start({
      'ops-console.json': file({
        scripts: [
          {
            name: 'Wait',
            command: WINDOWS
              ? 'while (-not (Test-Path "$env:OPS_CONSOLE_PROJECT_ROOT/go")) { Start-Sleep -Milliseconds 50 }'
              : 'while [ ! -f "$OPS_CONSOLE_PROJECT_ROOT/go" ]; do sleep 0.05; done',
            runOnWorktreeCreate: true,
            async: false,
          },
        ],
      }),
    });
    const id = (await session()).body.data.id as string;
    const row = daemon.app.get(SessionsService).get(id);
    let prepared = false;
    const prepare = daemon.app
      .get(SessionKinds)
      .get(SessionKind.Repo)
      ?.prepare?.(row)
      .then(() => {
        prepared = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(prepared).toBe(false);
    await writeFile(path.join(dir, 'go'), '');
    await prepare;
    expect(prepared).toBe(true);
  });

  it('shows the Setup card with the script’s lines, and Cancel stops it (29)', async () => {
    const { session, http } = await start({
      'ops-console.json': file({
        scripts: [
          {
            name: 'Install',
            command: WINDOWS
              ? 'Write-Output "fetching packages"; Start-Sleep -Seconds 30'
              : 'echo "fetching packages"; sleep 30',
            runOnWorktreeCreate: true,
          },
        ],
      }),
    });
    const id = (await session()).body.data.id as string;
    const running = await until(
      async () => (await http.get(`/sessions/${id}/worktree-setup`)).body.data,
      (card) => card?.state === 'setup' && card.lines.includes('fetching packages'),
      'the Setup card with the script running',
    );
    expect(running.script).toMatchObject({ name: 'Install', exit_code: null });
    const cancelled = await http.post(`/sessions/${id}/worktree-setup/cancel`);
    expect(cancelled.status).toBe(200);
    await until(
      async () => (await http.get(`/sessions/${id}/worktree-setup`)).body.data,
      (card) => card?.state === 'cancelled',
      'the Setup card cancelled',
    );
    expect((await http.post(`/sessions/${id}/worktree-setup/cancel`)).status).toBe(409);
  });

  it('does not run for a Session an agent started below Full access', async () => {
    const { daemon, repo, processes } = await start({
      'ops-console.json': file({ scripts: [{ name: 'Install', command: 'true', runOnWorktreeCreate: true }] }),
    });
    const sessions = daemon.app.get(SessionsService);
    const workspace = daemon.app.get(WorkspaceSessionsService);
    const parent = sessions.create({ kind: SessionKind.Anonymous });
    const child = (mode: AccessMode) =>
      sessions.create({
        kind: SessionKind.Repo,
        repoId: repo.id,
        branch: 'main',
        access_mode: mode,
        spawnedBy: { sessionId: parent.id, callId: `call-${mode}` },
      });
    const below = child(AccessMode.Supervised);
    await workspace.ensure(below);
    const full = child(AccessMode.Full);
    await workspace.ensure(full);
    await until(
      () => processes(full.id),
      (list) => list.length === 1,
    );
    expect(await processes(below.id)).toEqual([]);
  });
});

describe('a settle', () => {
  it('stops what stops on settle, then runs the Settle script, which leaves no terminal when it passes', async () => {
    const { http, session, processes } = await start({
      'ops-console.json': file({
        scripts: [
          { name: 'Dev', command: 'sleep 30', stopOnSettle: true, previewUrl: 'http://localhost:3000' },
          {
            name: 'Clean',
            command: WINDOWS ? 'if (Test-Path built.txt) { Remove-Item built.txt }' : 'rm -f built.txt',
            runOnSettle: true,
          },
        ],
      }),
    });
    const id = (await session()).body.data.id as string;
    const dev = (await http.post(`/sessions/${id}/actions/dev/runs`, {})).body.data as SessionProcess;
    expect(dev).toMatchObject({ stop_on_settle: true, preview_url: 'http://localhost:3000' });
    expect((await http.post(`/sessions/${id}/settle`, {})).status).toBe(200);
    const after = await until(
      () => processes(id),
      (list) => list.find((one) => one.id === dev.id)?.state === 'stopped' && list.length === 1,
    );
    expect(after.map((one) => one.name)).toEqual(['Dev']);
  });

  it('keeps a failed Settle script for the operator', async () => {
    const { http, session, processes } = await start({
      'ops-console.json': file({ scripts: [{ name: 'Clean', command: 'exit 4', runOnSettle: true }] }),
    });
    const id = (await session()).body.data.id as string;
    await http.post(`/sessions/${id}/settle`, {});
    const list = await until(
      () => processes(id),
      (found) => found.some((one) => one.state === 'exited'),
    );
    expect(list).toEqual([expect.objectContaining({ name: 'Clean', role: 'settle', exit_code: 4 })]);
  });
});

describe('making the worktree', () => {
  it('checks out only what the sparse patterns match, and refuses a pattern file the commit lacks', async () => {
    const { daemon, dir, session } = await start({
      'apps/web/index.ts': 'web',
      'apps/api/index.ts': 'api',
      '.sparse': '# web only\n/apps/web/\n/ops-console.json\n',
      'ops-console.json': file({ worktreeSparsePatternsPath: '.sparse' }),
    });
    const id = (await session()).body.data.id as string;
    const tree = path.join(daemon.dataDir, 'session-worktrees', id);
    expect(existsSync(path.join(tree, 'apps/web/index.ts'))).toBe(true);
    expect(existsSync(path.join(tree, 'apps/api/index.ts'))).toBe(false);

    await commitRepo(dir, { 'ops-console.json': file({ worktreeSparsePatternsPath: 'missing.txt' }) });
    const refused = await session();
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({
      code: 'project_file_invalid',
      message: expect.stringContaining('missing.txt'),
    });
  });

  it("fills submodules as the Repo's choice, this machine's, then the file's say", async () => {
    // The submodule comes from a folder on this machine, which git refuses to clone from unless told.
    Object.assign(process.env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'protocol.file.allow',
      GIT_CONFIG_VALUE_0: 'always',
    });
    const lib = path.join(await tempDir('ops-console-lib-'), 'lib');
    await commitRepo(lib, { 'lib.txt': 'lib' });
    const { daemon, http, dir, repo, session } = await start();
    git(dir, 'submodule', 'add', '-q', lib, 'lib');
    await commitRepo(dir, { 'ops-console.json': file({ worktreeSubmodules: 'none' }) });
    const tree = async () => path.join(daemon.dataDir, 'session-worktrees', (await session()).body.data.id);

    expect(existsSync(path.join(await tree(), 'lib', 'lib.txt'))).toBe(false);
    await http.patch(`/repos/${repo.id}`, { worktree_submodules: 'recursive' });
    expect(existsSync(path.join(await tree(), 'lib', 'lib.txt'))).toBe(true);
    await http.patch(`/repos/${repo.id}`, { worktree_submodules: 'inherit' });
    await http.patch('/settings', { worktree_submodules: 'top-level' });
    expect(existsSync(path.join(await tree(), 'lib', 'lib.txt'))).toBe(true);
    expect((await http.get(`/repos/${repo.id}`)).body.data.worktree_submodules).toBeNull();
  });
});

describe('a Worktree layout', () => {
  const create = WINDOWS
    ? 'git worktree add --detach "$env:OPS_CONSOLE_WORKTREE_PROJECT_PATH" $(if ($env:OPS_CONSOLE_WORKTREE_BASE) { $env:OPS_CONSOLE_WORKTREE_BASE } else { "HEAD" }); if ($LASTEXITCODE) { exit $LASTEXITCODE }; [IO.File]::WriteAllText("$env:OPS_CONSOLE_WORKTREE_ROOT/layout.txt", "laid`n")'
    : 'git worktree add --detach "$OPS_CONSOLE_WORKTREE_PROJECT_PATH" "${OPS_CONSOLE_WORKTREE_BASE:-HEAD}" && echo laid > "$OPS_CONSOLE_WORKTREE_ROOT/layout.txt"';
  const remove = WINDOWS
    ? 'Set-Content -Path "$env:OPS_CONSOLE_PROJECT_ROOT/removed.txt" -Value $env:OPS_CONSOLE_WORKTREE_BRANCH'
    : 'echo "$OPS_CONSOLE_WORKTREE_BRANCH" > "$OPS_CONSOLE_PROJECT_ROOT/removed.txt"';

  it('waits for the operator to approve its exact text, then makes the worktree with it', async () => {
    const { daemon, http, dir, repo, session } = await start({
      'ops-console.json': file({ worktreeLayout: { create, remove } }),
    });
    expect(repo.project_file.layout).toEqual([
      { kind: 'create', command: create, approved: false },
      { kind: 'remove', command: remove, approved: false },
    ]);
    const refused = await session();
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('layout_approval_required');

    const stale = await http.post(`/repos/${repo.id}/layout-approvals`, { kind: 'create', command: `${create} ` });
    expect(stale.status).toBe(409);
    expect((await http.post(`/repos/${repo.id}/layout-approvals`, { kind: 'create', command: create })).status).toBe(
      204,
    );
    expect((await http.post(`/repos/${repo.id}/layout-approvals`, { kind: 'remove', command: remove })).status).toBe(
      204,
    );

    const made = await session();
    expect(made.status).toBe(201);
    const tree = path.join(daemon.dataDir, 'session-worktrees', made.body.data.id);
    expect(await readFile(path.join(tree, 'layout.txt'), 'utf8')).toBe('laid\n');
    expect(existsSync(path.join(tree, 'README.md'))).toBe(true);

    await http.delete(`/sessions/${made.body.data.id}?worktree=remove`);
    await until(
      async () => existsSync(tree),
      (still) => !still,
    );
    expect((await readFile(path.join(dir, 'removed.txt'), 'utf8')).trim()).toBe('main');

    // One changed character asks again.
    await commitRepo(dir, { 'ops-console.json': file({ worktreeLayout: { create: `${create};`, remove } }) });
    expect((await session()).status).toBe(409);
  });

  it('runs none, approved or not, when the Managed policy turns layout commands off', async () => {
    const { http, repo, session } = await start(
      { 'ops-console.json': file({ worktreeLayout: { create } }) },
      { schemaVersion: 1, organization: 'Example Corp', limits: { worktreeLayoutCommands: false } },
    );
    expect(repo.project_file.layout_denied).toBe("Example Corp's policy does not allow worktree layout commands.");
    const approve = await http.post(`/repos/${repo.id}/layout-approvals`, { kind: 'create', command: create });
    expect(approve.status).toBe(403);
    const refused = await session();
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('policy_denied');
  });

  it('rolls back a layout that makes something other than a worktree of the Repo', async () => {
    const clone = WINDOWS
      ? 'git clone -q "$env:OPS_CONSOLE_PROJECT_ROOT" "$env:OPS_CONSOLE_WORKTREE_PROJECT_PATH/inner"; if ($LASTEXITCODE) { exit $LASTEXITCODE }; echo x'
      : 'git clone -q "$OPS_CONSOLE_PROJECT_ROOT" "$OPS_CONSOLE_WORKTREE_PROJECT_PATH/inner" && echo x';
    const { daemon, http, repo, session } = await start({
      'ops-console.json': file({ worktreeLayout: { create: clone } }),
    });
    await http.post(`/repos/${repo.id}/layout-approvals`, { kind: 'create', command: clone });
    const refused = await session();
    expect(refused.status).toBe(502);
    expect(refused.body.error.message).toMatch(/did not make a git worktree/);
    const left = path.join(daemon.dataDir, 'session-worktrees');
    expect(existsSync(left) ? await readdir(left) : []).toEqual([]);
  });
});
