import { type ChildProcess, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, realpath } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { GitHost, type LocalServer } from '@ops-console/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OutputFiles } from '../src/agent/output-files';
import { SessionsService } from '../src/agent/sessions.service';
import { repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, until, WORKING_DIR } from './agent-fixtures';
import { tempDir } from './helpers';
import {
  type Fixtures,
  node,
  portIn,
  startProcess,
  startProcessDaemon,
  watch,
  writeFixtures,
} from './process-fixtures';

const daemons: AgentDaemon[] = [];
const children: ChildProcess[] = [];
const sockets: Server[] = [];
let fixtures: Fixtures;
beforeAll(async () => {
  fixtures = await writeFixtures();
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const socket of sockets.splice(0)) socket.close();
  for (const daemon of daemons.splice(0)) await daemon.stop();
});
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

async function start() {
  const daemon = await startProcessDaemon();
  daemons.push(daemon);
  return { daemon, sessionId: daemon.createSession() };
}

/** A listening server of its own, outside the daemon, started in `cwd`. Returns its port. */
async function listenIn(cwd: string, host = '127.0.0.1'): Promise<number> {
  const child = spawn(process.execPath, [fixtures.server, host], { cwd });
  children.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', (chunk) => {
      const text = String(chunk);
      if (text.includes('listening on')) resolve(portIn(text));
    });
  });
  return port;
}

/** A server a Session process starts, which ties it to the Session on every OS. Returns its port. */
async function listenFromSession(daemon: AgentDaemon, sessionId: string, host = '127.0.0.1'): Promise<number> {
  const started = await startProcess(daemon, sessionId, { name: 'server', command: node(fixtures.server, host) });
  return portIn(await (await watch(daemon, started.id)).wait('listening on'));
}

/**
 * Windows shows no other process's working folder (the spec's Not required), so there a server is the Session's only
 * through the Session's processes, and the tests of the folder rule run on macOS and Linux.
 */
const FOLDERS = process.platform !== 'win32';

const reachable = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

const servers = async (daemon: AgentDaemon, sessionId: string): Promise<LocalServer[]> =>
  (await api(daemon).get(`/sessions/${sessionId}/local-servers`)).body.data.servers;

const waitForPort = (daemon: AgentDaemon, sessionId: string, port: number) =>
  until(
    async () => (await servers(daemon, sessionId)).find((server) => server.port === port),
    (found) => found !== undefined,
    `port ${port} in the list`,
  );

describe('local servers', () => {
  it('tags a server a Session process started with that process', async () => {
    const { daemon, sessionId } = await start();
    const started = await startProcess(daemon, sessionId, { name: 'api', command: node(fixtures.server) });
    const port = portIn(await (await watch(daemon, started.id)).wait('listening on'));

    const found = await waitForPort(daemon, sessionId, port);
    expect(found).toEqual({
      port,
      // Windows names a program without `.exe`, so the agent's `claude` reads the same as elsewhere.
      process: path.basename(process.execPath).replace(/\.exe$/i, ''),
      folder: FOLDERS ? await realpath(WORKING_DIR) : '',
      session_id: sessionId,
      process_id: started.id,
    });
  });

  it("leaves out the agent's own listener, though its folder is the Session's", async () => {
    // The listener is a port of the `claude` process, which runs in the Session's folder and serves no page.
    // A copy of node named `claude`: `ps` names a process by its real path, so a link would read as `node`.
    const agent = path.join(
      await tempDir('ops-console-agent-'),
      process.platform === 'win32' ? 'claude.exe' : 'claude',
    );
    await copyFile(process.execPath, agent, constants.COPYFILE_FICLONE);
    const child = spawn(agent, [fixtures.server], { cwd: WORKING_DIR });
    children.push(child);
    const proxyPort = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('listening on')) resolve(portIn(String(chunk)));
      });
    });
    const { daemon, sessionId } = await start();
    const page = await listenFromSession(daemon, sessionId);

    await waitForPort(daemon, sessionId, page);
    expect((await servers(daemon, sessionId)).some((server) => server.port === proxyPort)).toBe(false);
  });

  it.runIf(FOLDERS)(
    'lists a server by its folder when no Session process started it, and leaves out one outside the Session',
    async () => {
      const { daemon, sessionId } = await start();
      const outside = await listenIn(await tempDir('ops-console-outside-'));
      const inWorktree = await listenIn(WORKING_DIR);
      const inOutputs = await listenIn(daemon.app.get(OutputFiles).ensure(sessionId));
      const openedFolder = await tempDir('ops-console-opened-');
      const repoId = crypto.randomUUID();
      daemon.app.get<Store>(STORE).write((tx) => {
        tx.insert(repos)
          .values({
            id: repoId,
            name: 'opened',
            path: openedFolder,
            host: GitHost.Local,
            remoteSlug: null,
            defaultBranch: 'main',
          })
          .run();
      });
      daemon.app.get(SessionsService).write(sessionId, { extraRepoIds: JSON.stringify([repoId]) });
      const inOpened = await listenIn(openedFolder);

      for (const port of [inWorktree, inOutputs, inOpened]) await waitForPort(daemon, sessionId, port);
      const listed = await servers(daemon, sessionId);

      const mine = [inWorktree, inOutputs, inOpened].sort((a, b) => a - b);
      expect(listed.map((s) => s.port)).toEqual(expect.arrayContaining(mine));
      expect(listed.some((s) => s.port === outside)).toBe(false);
      expect(listed.every((s) => s.session_id === sessionId)).toBe(true);
      for (const server of listed.filter((s) => mine.includes(s.port))) expect(server.process_id).toBeNull();
      expect(listed.map((s) => s.port)).toEqual(listed.map((s) => s.port).sort((a, b) => a - b));
    },
  );

  it('tags a server by its process even from another folder, and only for that Session', async () => {
    const { daemon, sessionId } = await start();
    const other = daemon.createSession();
    // Its folder is in neither Session, so only the process ties it to `other`.
    const elsewhere = await tempDir('ops-console-elsewhere-');
    const started = await startProcess(daemon, other, {
      name: 'api',
      // `;`, which both shells take: Windows PowerShell has no `&&`.
      command: `cd '${elsewhere}'; ${node(fixtures.server)}`,
    });
    const port = portIn(await (await watch(daemon, started.id)).wait('listening on'));

    expect(await waitForPort(daemon, other, port)).toMatchObject({ session_id: other, process_id: started.id });
    expect((await servers(daemon, sessionId)).some((s) => s.port === port)).toBe(false);
  });

  it.runIf(FOLDERS)(
    "stops a server that runs in the Session's folder though no Session process owns it, and refuses any other",
    async () => {
      const { daemon, sessionId } = await start();
      const leftover = await listenIn(WORKING_DIR);
      const outside = await listenIn(await tempDir('ops-console-outside-'));
      await waitForPort(daemon, sessionId, leftover);
      const http = api(daemon);

      expect((await http.post(`/sessions/${sessionId}/local-servers/${outside}/stop`, {})).status).toBe(404);
      expect(await reachable(outside)).toBe(true);

      expect((await http.post(`/sessions/${sessionId}/local-servers/${leftover}/stop`, {})).status).toBe(204);
      await until(
        () => reachable(leftover),
        (up) => !up,
        'the leftover server to stop',
      );
      expect(await reachable(outside)).toBe(true);
      expect((await http.post(`/sessions/${sessionId}/local-servers/${leftover}/stop`, {})).status).toBe(404);
    },
  );

  it('leaves out a server that is not on loopback', async (ctx) => {
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((address) => address?.family === 'IPv4' && !address.internal)?.address;
    if (!lan) ctx.skip();
    const { daemon, sessionId } = await start();
    const loopback = await listenFromSession(daemon, sessionId);
    const onLan = await listenFromSession(daemon, sessionId, lan);

    await waitForPort(daemon, sessionId, loopback);
    expect((await servers(daemon, sessionId)).some((s) => s.port === onLan)).toBe(false);
  });

  it('leaves out the console’s own ports', async (ctx) => {
    const bound: number[] = [];
    for (const port of [4545, 4555, 4556]) {
      const socket = createServer();
      const ok = await new Promise<boolean>((resolve) => {
        socket.once('error', () => resolve(false));
        socket.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (ok) {
        sockets.push(socket);
        bound.push(port);
      }
    }
    if (bound.length === 0) ctx.skip();
    const { daemon, sessionId } = await start();
    const marker = await listenFromSession(daemon, sessionId);
    await waitForPort(daemon, sessionId, marker);
    expect((await servers(daemon, sessionId)).filter((s) => bound.includes(s.port))).toEqual([]);
  });
});
