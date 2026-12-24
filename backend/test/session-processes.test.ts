import { execFile } from 'node:child_process';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { GitHost, SessionKind, type WsEvent } from '@ops-console/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SessionsService } from '../src/agent/sessions.service';
import { repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { ProcessesService } from '../src/processes/processes.service';
import { PROCESS_ID_VAR, writeBrowserScript } from '../src/processes/terminal-browser';
import { type AgentDaemon, api, listen, until, WORKING_DIR } from './agent-fixtures';
import { tempDir } from './helpers';
import {
  alive,
  type Fixtures,
  gone,
  listProcesses,
  node,
  pidsIn,
  portIn,
  reach,
  startProcess,
  startProcessDaemon,
  watch,
  writeFixtures,
} from './process-fixtures';

const running: AgentDaemon[] = [];
let fixtures: Fixtures;
beforeAll(async () => {
  fixtures = await writeFixtures();
});
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});
afterAll(async () => {
  await rm(path.join(WORKING_DIR, 'package.json'), { force: true });
});

/** Windows runs commands in PowerShell, so a command the test types is written for that shell there. */
const WINDOWS = process.platform === 'win32';
/** The working folder, as the shell prints it: `pwd -P` resolves macOS's /var link to /private/var. */
const PWD = WINDOWS ? '(Get-Location).Path; echo pwd-done' : 'pwd -P; echo pwd-done';

async function start() {
  const daemon = await startProcessDaemon();
  running.push(daemon);
  return { daemon, sessionId: daemon.createSession() };
}

describe('a Session process', () => {
  it('runs a server the operator can read from and type into, and keeps its output for the next viewer', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'api', command: node(fixtures.server) });
    expect(started).toMatchObject({ name: 'api', state: 'running', exit_code: null, started_by: 'operator' });
    expect(started.folder).toBe(WORKING_DIR);

    const first = await watch(daemon, started.id);
    await first.wait('listening on');
    first.socket.send('not json');
    first.socket.send(JSON.stringify({ type: 'resize', cols: 1, rows: 1 }));
    // Enter, as xterm sends it: a carriage return, which the terminal turns into the line's end on every OS.
    first.socket.send(JSON.stringify({ type: 'input', data: 'hello\r' }));
    await first.wait('got:hello');

    const late = await watch(daemon, started.id);
    await late.wait('got:hello');
    expect(late.messages[0]?.type).toBe('output');
    expect((await listProcesses(daemon, sessionId)).map((p) => p.state)).toEqual(['running']);
  });

  it('refuses a socket without the session token', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'api', command: 'sleep 30' });
    await expect(watch(daemon, started.id, 'wrong-token')).rejects.toThrow(/401/);
  });

  it('stops the server and what it started, and lists it as stopped', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, {
      name: 'api',
      command: node(fixtures.server, '127.0.0.1', 'child'),
    });
    const view = await watch(daemon, started.id);
    const pids = pidsIn(await view.wait('pids '));
    expect(pids.every(alive)).toBe(true);

    const stopped = await api(daemon).post(`/processes/${started.id}/stop`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.data).toMatchObject({ state: 'stopped', exit_code: null });
    await gone(...pids);
  });

  it('ends a process that ignores the polite signals', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'stubborn', command: node(fixtures.stubborn) });
    const view = await watch(daemon, started.id);
    const pid = Number(/stubborn (\d+)/.exec(await view.wait('stubborn '))?.[1]);

    const stopped = await api(daemon).post(`/processes/${started.id}/stop`);
    expect(stopped.body.data.state).toBe('stopped');
    expect(alive(pid)).toBe(false);
  });

  it('shows a process that ends by itself as exited with its code, and its last output', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'job', command: 'echo finished-job; exit 3' });
    const exited = await reach(daemon, sessionId, started.id, 'exited');
    expect(exited?.exit_code).toBe(3);

    const view = await watch(daemon, started.id);
    await view.wait('finished-job');
    await until(
      () => view.messages,
      (all) => all.some((m) => m.type === 'exit'),
    );
    expect(view.messages.find((m) => m.type === 'exit')).toMatchObject({ code: 3 });
  });

  it('tells every open page as soon as a server it started listens', async () => {
    const { daemon, sessionId } = await start();
    const feed = await listen(daemon);
    const started = await startProcess(daemon, sessionId, {
      name: 'api',
      command: `sleep 1; ${node(fixtures.server)}`,
    });
    expect(started.state).toBe('running');
    const changes = () =>
      feed.events.filter((e) => e.event === 'browser.servers_changed' && e.data.session_id === sessionId).length;
    // The start announces once; the scan that follows finds the listener and announces again, with no browser asking.
    await until(changes, (count) => count >= 2, 'the servers event for the listener');
    feed.close();
  });

  it('tells every open page when a process starts and when it ends', async () => {
    const { daemon, sessionId } = await start();
    const feed = await listen(daemon);
    const started = await startProcess(daemon, sessionId, { name: 'job', command: 'exit 0' });
    const states = () =>
      feed.events.flatMap((e: WsEvent) => (e.event === 'process.changed' ? [e.data.process.state] : []));
    await until(states, (all) => all.some((state) => state === 'exited'), 'the exit event');
    expect(states()[0]).toBe('running');
    expect(feed.events.some((e) => e.event === 'browser.servers_changed' && e.data.session_id === sessionId)).toBe(
      true,
    );

    await api(daemon).delete(`/processes/${started.id}`);
    await until(
      () => feed.events,
      (all) => all.some((e) => e.event === 'process.removed' && e.data.process_id === started.id),
    );
    feed.close();
  });

  it('restarts the same command in the same row', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, {
      name: 'api',
      command: node(fixtures.server, '127.0.0.1', 'child'),
    });
    const before = pidsIn(await (await watch(daemon, started.id)).wait('pids '));

    const restarted = await api(daemon).post(`/processes/${started.id}/restart`);
    expect(restarted.body.data).toMatchObject({ id: started.id, state: 'running', command: started.command });
    await gone(...before);
    const after = pidsIn(await (await watch(daemon, started.id)).wait('pids '));
    expect(after[0]).not.toBe(before[0]);
    expect(await listProcesses(daemon, sessionId)).toHaveLength(1);
  });

  it('deletes a process, stopping it first when it runs', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, {
      name: 'api',
      command: node(fixtures.server, '127.0.0.1', 'child'),
    });
    const pids = pidsIn(await (await watch(daemon, started.id)).wait('pids '));

    expect((await api(daemon).delete(`/processes/${started.id}`)).status).toBe(204);
    await gone(...pids);
    expect(await listProcesses(daemon, sessionId)).toEqual([]);
    expect((await api(daemon).post(`/processes/${started.id}/stop`)).status).toBe(404);
  });

  it('names a second process like the first with a number', async () => {
    const { daemon, sessionId } = await start();
    await startProcess(daemon, sessionId, { name: 'dev', command: 'exit 0' });
    await startProcess(daemon, sessionId, { name: 'dev', command: 'exit 0' });
    const third = await startProcess(daemon, sessionId, { name: 'dev', command: 'exit 0' });
    expect(third.name).toBe('dev-3');
    expect((await listProcesses(daemon, sessionId)).map((p) => p.name)).toEqual(['dev', 'dev-2', 'dev-3']);
  });

  it('opens a shell for a new terminal the operator types in', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'shell' });
    expect(started.command).toBe('');
    const view = await watch(daemon, started.id);
    const typed = WINDOWS ? 'echo "typed-$(40 + 2)"' : 'echo typed-$((40 + 2))';
    view.socket.send(JSON.stringify({ type: 'input', data: `${typed}\r` }));
    await view.wait('typed-42');
  });
});

describe('what a process runs with', () => {
  it('gets the operator’s login environment and nothing of the daemon’s own', async () => {
    const { daemon, sessionId } = await start();
    const saved = { token: process.env.OPS_CONSOLE_TOKEN, claude: process.env.CLAUDE_CONFIG_DIR };
    process.env.OPS_CONSOLE_TOKEN = 'sentinel-session-token';
    process.env.CLAUDE_CONFIG_DIR = '/sentinel/claude';
    try {
      const listing = WINDOWS ? 'Get-ChildItem env: | ForEach-Object { "$($_.Name)=$($_.Value)" }' : 'env';
      const started = await startProcess(daemon, sessionId, { name: 'env', command: `${listing}; echo env-done` });
      const view = await watch(daemon, started.id);
      const all = await view.wait('env-done');
      // The operator's home: HOME on macOS and Linux, USERPROFILE on Windows.
      expect(all).toContain(WINDOWS ? `USERPROFILE=${process.env.USERPROFILE}` : `HOME=${process.env.HOME}`);
      expect(all).toMatch(/PATH=/i);
      // The one console variable is the process's own id, which `ops-console browser open` reads.
      expect(all).toContain(`OPS_CONSOLE_PROCESS_ID=${started.id}`);
      expect(all.replace(/OPS_CONSOLE_PROCESS_ID=\S+/, '')).not.toContain('OPS_CONSOLE');
      expect(all).not.toContain('sentinel');
    } finally {
      if (saved.token === undefined) delete process.env.OPS_CONSOLE_TOKEN;
      else process.env.OPS_CONSOLE_TOKEN = saved.token;
      if (saved.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved.claude;
    }
  });

  it('runs in the Session’s working folder, or in an Opened Repo’s, and nowhere else', async () => {
    const { daemon, sessionId } = await start();
    const here = await startProcess(daemon, sessionId, { name: 'here', command: PWD });
    const view = await watch(daemon, here.id);
    expect(await view.wait('pwd-done')).toContain(path.basename(WORKING_DIR));

    const opened = await tempDir('ops-console-opened-');
    const repoId = crypto.randomUUID();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.insert(repos)
        .values({
          id: repoId,
          name: 'opened',
          path: opened,
          host: GitHost.Local,
          remoteSlug: null,
          defaultBranch: 'main',
        })
        .run();
    });
    daemon.app.get(SessionsService).write(sessionId, { extraRepoIds: JSON.stringify([repoId]) });
    const there = await startProcess(daemon, sessionId, {
      name: 'there',
      command: PWD,
      folder: opened,
    });
    expect(there.folder).toBe(opened);
    expect(await (await watch(daemon, there.id)).wait('pwd-done')).toContain(path.basename(opened));

    const elsewhere = await tempDir('ops-console-elsewhere-');
    const refused = await api(daemon).post(`/sessions/${sessionId}/processes`, {
      name: 'x',
      command: 'ls',
      folder: elsewhere,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('validation_failed');
    expect(await listProcesses(daemon, sessionId)).toHaveLength(2);
  });

  it('is offered to repo and anonymous Sessions only', async () => {
    const { daemon, sessionId } = await start();
    const review = daemon.createSession({ kind: SessionKind.PrReview });
    const blocked = await api(daemon).post(`/sessions/${review}/processes`, { name: 'x', command: 'ls' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('browser_not_available');
    expect((await api(daemon).get(`/sessions/${review}/scripts`)).status).toBe(409);
    expect((await api(daemon).get('/sessions/nope/processes')).status).toBe(404);
    const service = daemon.app.get(ProcessesService);
    expect([service.offers(sessionId), service.offers(review), service.offers('nope')]).toEqual([true, false, false]);
  });
});

describe('starting a package script', () => {
  const lockfiles = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'];
  afterEach(async () => {
    for (const file of lockfiles) await rm(path.join(WORKING_DIR, file), { force: true });
  });

  const writePackage = (scripts: Record<string, string>) =>
    writeFile(path.join(WORKING_DIR, 'package.json'), JSON.stringify({ name: 'fixture', scripts }));

  it.each([
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm'],
  ])('with %s runs the script through %s', async (lockfile, runner) => {
    const { daemon, sessionId } = await start();
    await writePackage({ dev: 'vite', test: 'vitest' });
    await writeFile(path.join(WORKING_DIR, lockfile), '');

    const scripts = await api(daemon).get(`/sessions/${sessionId}/scripts`);
    expect(scripts.body.data).toEqual({
      scripts: [
        { id: 'package.json:dev', source: 'package.json', name: 'dev', run: `${runner} run dev`, command: 'vite' },
        { id: 'package.json:test', source: 'package.json', name: 'test', run: `${runner} run test`, command: 'vitest' },
      ],
    });
    const started = await startProcess(daemon, sessionId, { name: 'dev', script: 'package.json:dev' });
    expect(started.command).toBe(`${runner} run dev`);
  });

  it('lists none for a folder without a package.json, and runs only a script that is in it', async () => {
    const { daemon, sessionId } = await start();
    await rm(path.join(WORKING_DIR, 'package.json'), { force: true });
    expect((await api(daemon).get(`/sessions/${sessionId}/scripts`)).body.data).toEqual({ scripts: [] });

    await writePackage({ dev: 'vite' });
    const missing = await api(daemon).post(`/sessions/${sessionId}/processes`, {
      name: 'x',
      script: 'package.json:deploy',
    });
    expect(missing.status).toBe(422);
    const both = await api(daemon).post(`/sessions/${sessionId}/processes`, {
      name: 'x',
      script: 'package.json:dev',
      command: 'ls',
    });
    expect(both.status).toBe(400);
    expect(await listProcesses(daemon, sessionId)).toEqual([]);
  });

  it('quotes a script name so the shell reads it as one word', async () => {
    const { daemon, sessionId } = await start();
    await writePackage({ 'a b; echo injected': 'true' });
    const started = await startProcess(daemon, sessionId, { name: 'odd', script: 'package.json:a b; echo injected' });
    expect(started.command).toBe("npm run 'a b; echo injected'");
    const view = await watch(daemon, started.id);
    await reach(daemon, sessionId, started.id, 'exited');
    expect(view.output()).not.toMatch(/^injected/m);
  });
});

describe('scripts of any kind of project', () => {
  const files = [
    'Makefile',
    'justfile',
    'Cargo.toml',
    'go.mod',
    'pom.xml',
    'compose.yaml',
    'manage.py',
    'package.json',
  ];
  // A package.json an earlier test left would list its scripts too.
  const clear = async () => {
    for (const file of files) await rm(path.join(WORKING_DIR, file), { force: true });
  };
  beforeEach(clear);
  afterEach(clear);

  it('lists make targets and just recipes with their first line, and runs one through its tool', async () => {
    const { daemon, sessionId } = await start();
    await writeFile(
      path.join(WORKING_DIR, 'Makefile'),
      [
        'CC := gcc',
        '.PHONY: build test',
        'build: deps',
        '\techo building',
        'test lint:',
        '\techo testing',
        '%.o: %.c',
        '\t$(CC) -c $<',
        'URL = http://example.com',
      ].join('\n'),
    );
    await writeFile(
      path.join(WORKING_DIR, 'justfile'),
      'set shell := ["bash", "-c"]\ndev port="80":\n  echo dev\n_hidden:\n  true\n',
    );
    const { scripts } = (await api(daemon).get(`/sessions/${sessionId}/scripts`)).body.data;
    expect(scripts).toEqual([
      { id: 'Makefile:build', source: 'Makefile', name: 'build', run: 'make build', command: 'echo building' },
      { id: 'Makefile:test', source: 'Makefile', name: 'test', run: 'make test', command: 'echo testing' },
      { id: 'Makefile:lint', source: 'Makefile', name: 'lint', run: 'make lint', command: 'echo testing' },
      { id: 'justfile:dev', source: 'justfile', name: 'dev', run: 'just dev', command: 'echo dev' },
    ]);
    const started = await startProcess(daemon, sessionId, { name: 'build', script: 'Makefile:build' });
    expect(started.command).toBe('make build');
  });

  it('lists the usual commands of a Cargo, Go, Maven or Docker Compose folder', async () => {
    const { daemon, sessionId } = await start();
    for (const file of ['Cargo.toml', 'go.mod', 'pom.xml', 'compose.yaml'])
      await writeFile(path.join(WORKING_DIR, file), '');
    const { scripts } = (await api(daemon).get(`/sessions/${sessionId}/scripts`)).body.data as {
      scripts: { source: string; run: string }[];
    };
    const runs = (source: string) => scripts.filter((one) => one.source === source).map((one) => one.run);
    expect(runs('Cargo')).toContain('cargo test');
    expect(runs('Go')).toContain('go test ./...');
    expect(runs('Maven')).toContain('mvn test');
    expect(runs('Docker Compose')).toContain('docker compose up');
  });
});

describe('the agent’s start_process', () => {
  it('refuses a folder outside the Session before anything starts', async () => {
    const { daemon, sessionId } = await start();
    const service = daemon.app.get(ProcessesService);
    await expect(service.startForAgent(sessionId, { name: 'web', command: 'ls', folder: '/' })).rejects.toThrow(
      /working folder/,
    );
    expect(await listProcesses(daemon, sessionId)).toEqual([]);
  });

  it('starts, reads the last lines without colour codes, and stops a process by name', async () => {
    const { daemon, sessionId } = await start();
    const service = daemon.app.get(ProcessesService);
    const started = await service.startForAgent(sessionId, {
      name: 'web',
      command: `${node(fixtures.colours)}; ${node(fixtures.server)}`,
    });
    expect(started.started_by).toBe('agent');
    await until(
      () => service.outputOf(sessionId, 'web', 500),
      (text) => text.includes('listening on'),
      'the server output',
    );

    expect(await service.outputOf(sessionId, 'web', 500)).toContain('line-one\nline-two\nline-three');
    expect(await service.outputOf(sessionId, 'web', 500)).not.toContain('\u001b');
    expect((await service.outputOf(sessionId, 'web', 1)).trim()).toMatch(/^listening on \d+$/);
    await expect(service.outputOf(sessionId, 'nope', 5)).rejects.toThrow(/no process named nope/);

    expect((await service.stopByName(sessionId, 'web')).state).toBe('stopped');
    expect(service.list(sessionId).map((p) => [p.name, p.state])).toEqual([['web', 'stopped']]);
  });
});

describe('when processes end', () => {
  it('deleting the Session stops its processes and what they started', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, {
      name: 'api',
      command: node(fixtures.server, '127.0.0.1', 'child'),
    });
    const pids = pidsIn(await (await watch(daemon, started.id)).wait('pids '));

    expect((await api(daemon).delete(`/sessions/${sessionId}`)).status).toBe(204);
    await gone(...pids);
    expect((await api(daemon).post(`/processes/${started.id}/stop`)).status).toBe(404);
  });

  it('a daemon exit stops every process, and the next start lists the rows as stopped with what they printed', async () => {
    const dataDir = await tempDir();
    const first = await startProcessDaemon(dataDir);
    const sessionId = first.createSession();
    const one = await startProcess(first, sessionId, {
      name: 'api',
      command: node(fixtures.server, '127.0.0.1', 'child'),
    });
    const job = await startProcess(first, sessionId, { name: 'job', command: 'echo job-said-bye; exit 4' });
    await reach(first, sessionId, job.id, 'exited');
    const pids = pidsIn(await (await watch(first, one.id)).wait('pids '));
    await first.stop();
    await gone(...pids);

    const second = await startProcessDaemon(dataDir);
    running.push(second);
    const listed = await listProcesses(second, sessionId);
    expect(listed.map((p) => [p.name, p.state, p.exit_code])).toEqual([
      ['api', 'stopped', null],
      ['job', 'stopped', null],
    ]);

    // The output each printed is there for a viewer and the agent until it runs again.
    await (await watch(second, job.id)).wait('job-said-bye');
    // The operator's rc files may print before the job's line, and Bash as a login shell adds `logout` after it.
    expect(await second.app.get(ProcessesService).outputOf(sessionId, 'job', 5)).toMatch(
      /(^|\n)job-said-bye(\nlogout)?$/,
    );

    const restarted = await api(second).post(`/processes/${one.id}/restart`);
    expect(restarted.body.data.state).toBe('running');
    expect(portIn(await (await watch(second, one.id)).wait('listening on'))).toBeGreaterThan(0);
  });
});

describe('a terminal', () => {
  it('clears for every viewer, and a viewer that opens later gets none of the cleared output', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'job', command: 'echo before-clear; sleep 30' });
    const one = await watch(daemon, started.id);
    const two = await watch(daemon, started.id);
    await one.wait('before-clear');

    one.socket.send(JSON.stringify({ type: 'clear' }));
    await until(
      () => two.messages,
      (all) => all.some((m) => m.type === 'clear'),
      'the clear',
    );
    const late = await watch(daemon, started.id);
    // The kept output would be the late viewer's first message; give it the time one takes.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(late.output()).not.toContain('before-clear');
  });

  it('takes no keys from a viewer that only watches', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'api', command: node(fixtures.server) });
    const watcher = await watch(daemon, started.id, daemon.token, true);
    const typist = await watch(daemon, started.id);
    await watcher.wait('listening on');
    watcher.socket.send(JSON.stringify({ type: 'input', data: 'from-watcher\r' }));
    typist.socket.send(JSON.stringify({ type: 'input', data: 'from-typist\r' }));
    await watcher.wait('got:from-typist');
    expect(watcher.output()).not.toContain('got:from-watcher');
  });

  it.skipIf(WINDOWS)(
    'keeps a question the program asked while nobody watched for the next viewer, and no later one',
    async () => {
      const { daemon, sessionId } = await start();
      const service = daemon.app.get(ProcessesService);
      const started = await startProcess(daemon, sessionId, { name: 'tui', command: node(fixtures.asks) });
      await until(
        () => service.outputOf(sessionId, 'tui', 5),
        (text) => text.includes('asked'),
        'the program to ask',
      );

      const first = await watch(daemon, started.id);
      await until(first.output, (text) => text.includes('\u001b[6n'), 'the question');
      // The kept output holds no question, so nothing asks twice; the question comes once, on its own.
      expect(first.messages.filter((m) => String(m.data).includes('\u001b[6n'))).toHaveLength(1);
      expect(String(first.messages[0]?.data)).toContain('asked ');
      expect(String(first.messages[0]?.data)).not.toContain('\u001b[6n');
      first.socket.send(JSON.stringify({ type: 'input', data: '\u001b[3;7R' }));
      await first.wait('answer:');

      const later = await watch(daemon, started.id);
      await later.wait('answer:');
      expect(later.output()).not.toContain('\u001b[6n');
    },
  );

  it.skipIf(WINDOWS)('says what the shell runs in front, and nothing once it is back at its prompt', async () => {
    const { daemon, sessionId } = await start();
    const feed = await listen(daemon);
    const started = await startProcess(daemon, sessionId, { name: 'shell' });
    const view = await watch(daemon, started.id);
    view.socket.send(JSON.stringify({ type: 'input', data: 'sleep 20\r' }));
    const busy = () =>
      feed.events.flatMap((e: WsEvent) =>
        e.event === 'process.changed' && e.data.process.id === started.id ? [e.data.process.busy_with] : [],
      );
    await until(busy, (all) => all.includes('sleep'), 'the shell to run sleep');
    expect((await listProcesses(daemon, sessionId))[0]?.busy_with).toBe('sleep');

    view.socket.send(JSON.stringify({ type: 'input', data: '\u0003' }));
    await until(busy, (all) => all.at(-1) === null, 'the shell to be back at its prompt');
    feed.close();
  });

  it.skipIf(WINDOWS)(
    'reads nothing in front of a shell whose program has no name, as when it just exited',
    async () => {
      const { daemon, sessionId } = await start();
      const started = await startProcess(daemon, sessionId, { name: 'shell' });
      const service = daemon.app.get(ProcessesService) as unknown as {
        live: Map<string, { pty: object }>;
        watchBusy(): void;
      };
      const live = service.live.get(started.id);
      if (!live) throw new Error('the shell is not live');
      Object.defineProperty(live.pty, 'process', { get: () => undefined, configurable: true });
      expect(() => service.watchBusy()).not.toThrow();
      expect((await listProcesses(daemon, sessionId))[0]?.busy_with).toBeNull();
    },
  );

  it.runIf(WINDOWS)('says nothing runs in front of a Windows shell, which has no way to tell', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'shell' });
    const view = await watch(daemon, started.id);
    await view.wait('>');
    // Past a few polls of the program in front.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await listProcesses(daemon, sessionId))[0]?.busy_with).toBeNull();
  });

  // Windows gives no way to read another process's current folder, so there a link reads from the terminal's own.
  it.skipIf(process.platform === 'win32')(
    'opens a file it printed in the editor, at its line, from the folder the shell is in',
    async () => {
      const opened: { dir: string; file?: string; at?: { line?: number; column?: number } }[] = [];
      const daemon = await startProcessDaemon(undefined, async (dir, _target, file, at) => {
        opened.push({ dir, ...(file ? { file } : {}), ...(at ? { at } : {}) });
      });
      running.push(daemon);
      const sessionId = daemon.createSession();
      const folder = path.join(WORKING_DIR, 'terminal-links');
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'app.ts'), 'export {};\n');
      try {
        const started = await startProcess(daemon, sessionId, { name: 'shell' });
        const view = await watch(daemon, started.id);
        view.socket.send(JSON.stringify({ type: 'input', data: 'cd terminal-links\r' }));
        // The second reading is the file; the first, as grep's `app.ts:3:text` would read, is not.
        const body = { candidates: [{ path: 'app.ts:3' }, { path: 'app.ts', line: 3, column: 5 }] };
        await until(
          async () => (await api(daemon).post(`/processes/${started.id}/open-file`, body)).status,
          (status) => status === 204,
          'the shell to change folder',
        );
        const root = await realpath(WORKING_DIR);
        expect(opened.at(-1)).toEqual({
          dir: root,
          file: path.join(root, 'terminal-links', 'app.ts'),
          at: { line: 3, column: 5 },
        });

        const missing = await api(daemon).post(`/processes/${started.id}/open-file`, {
          candidates: [{ path: 'nowhere.ts', line: 1 }],
        });
        expect(missing.status).toBe(404);
        expect(missing.body.error).toMatchObject({ code: 'not_found', message: 'No such file: nowhere.ts' });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  );

  it("opens what `$BROWSER` names in the Session's Browser panel, http and https only", async () => {
    const { daemon, sessionId } = await start();
    const feed = await listen(daemon);
    const started = await startProcess(daemon, sessionId, { name: 'job', command: 'sleep 30' });
    expect((await api(daemon).post(`/processes/${started.id}/open-url`, { url: 'file:///etc/passwd' })).status).toBe(
      422,
    );

    // The program terminals get as `$BROWSER` on Linux, run here on any Unix.
    if (!WINDOWS) {
      const dir = await tempDir('ops-console-browser-');
      const runtimeFile = path.join(dir, 'runtime.json');
      await writeFile(runtimeFile, JSON.stringify({ port: Number(new URL(daemon.url).port), token: daemon.token }));
      const script = await writeBrowserScript(dir, runtimeFile);
      if (script === null) throw new Error('no $BROWSER program');
      await promisify(execFile)(script, ['http://localhost:5173/'], { env: { [PROCESS_ID_VAR]: started.id } });
      await until(
        () => feed.events,
        (all) =>
          all.some(
            (e) =>
              e.event === 'process.url_opened' &&
              e.data.session_id === sessionId &&
              e.data.url === 'http://localhost:5173/',
          ),
        'the address to reach the Session',
      );
    }
    feed.close();
  });

  it.runIf(process.platform === 'linux')('gives a terminal the console as `$BROWSER` on Linux', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'job', command: 'echo "browser=$BROWSER"' });
    await (await watch(daemon, started.id)).wait('ops-console-browser');
  });
});
