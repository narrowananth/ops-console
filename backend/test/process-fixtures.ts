import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type SessionProcess, WS_PROTOCOL } from '@ops-console/shared';
import WebSocket from 'ws';
import { ProcessesModule } from '../src/processes/processes.module';
import type { FolderOpener } from '../src/workspace/folder-opener';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

export type Message = { type: string; [key: string]: unknown };

/** A small server: prints its port, echoes stdin lines as `got:<line>`, and starts a child that prints its pid. */
const SERVER = `
const http = require('node:http');
const { spawn } = require('node:child_process');
const host = process.argv[2] || '127.0.0.1';
const server = http.createServer((_req, res) => res.end('ok')).listen(0, host, () => {
  console.log('listening on ' + server.address().port);
});
if (process.argv[3] === 'child') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  console.log('pids ' + process.pid + ' ' + child.pid);
}
process.stdin.on('data', (data) => console.log('got:' + String(data).trim()));
`;

/** A process that ignores SIGTERM and SIGHUP, so only SIGKILL ends it. */
const STUBBORN = `
process.on('SIGTERM', () => {});
process.on('SIGHUP', () => {});
console.log('stubborn ' + process.pid);
setInterval(() => {}, 1000);
`;

/** Three lines, the first in green, as a build tool prints them. */
const COLOURS = `process.stdout.write('\\u001b[32mline-one\\u001b[0m\\nline-two\\nline-three\\n');`;

/** Asks its terminal where the cursor is, as a full-screen program does on start, and prints the answer it gets. */
const ASKS = `
process.stdin.setRawMode(true);
process.stdout.write('asked \\u001b[6n');
process.stdin.on('data', (data) => console.log('answer:' + JSON.stringify(String(data))));
`;

export type Fixtures = { server: string; stubborn: string; colours: string; asks: string };

export async function writeFixtures(): Promise<Fixtures> {
  const dir = await tempDir('ops-console-proc-');
  const server = path.join(dir, 'server.js');
  const stubborn = path.join(dir, 'stubborn.js');
  const colours = path.join(dir, 'colours.js');
  const asks = path.join(dir, 'asks.js');
  await writeFile(server, SERVER);
  await writeFile(stubborn, STUBBORN);
  await writeFile(colours, COLOURS);
  await writeFile(asks, ASKS);
  return { server, stubborn, colours, asks };
}

/**
 * A shell command that runs a script with this test's node, whatever the login shell's PATH holds. PowerShell, the
 * shell on Windows, reads a quoted path as a string unless `&` calls it.
 */
export const node = (file: string, ...args: string[]) =>
  `${process.platform === 'win32' ? '& ' : ''}${[process.execPath, file, ...args].map((a) => `'${a}'`).join(' ')}`;

/** A daemon with Session processes; `opener` stands in for the editor a terminal's file link opens. */
export const startProcessDaemon = (dataDir?: string, opener?: FolderOpener): Promise<AgentDaemon> =>
  startAgentDaemon({
    modules: [ProcessesModule.forRoot(opener ? { opener } : {})],
    ...(dataDir ? { dataDir } : {}),
  });

export async function startProcess(
  daemon: AgentDaemon,
  sessionId: string,
  body: { name: string; command?: string; script?: string; folder?: string },
): Promise<SessionProcess> {
  const response = await api(daemon).post(`/sessions/${sessionId}/processes`, body);
  if (response.status !== 201) throw new Error(`start failed: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body.data;
}

export const listProcesses = async (daemon: AgentDaemon, sessionId: string): Promise<SessionProcess[]> =>
  (await api(daemon).get(`/sessions/${sessionId}/processes`)).body.data;

/** Waits for the process to reach `state`. */
export const reach = (daemon: AgentDaemon, sessionId: string, id: string, state: string) =>
  until(
    async () => (await listProcesses(daemon, sessionId)).find((p) => p.id === id),
    (found) => found?.state === state,
    `process to be ${state}`,
  );

export type Watch = { socket: WebSocket; messages: Message[]; output(): string; wait(text: string): Promise<string> };

/** A client of `/processes/:id`, as the dock holds one; with `observe`, one that only watches. */
export async function watch(daemon: AgentDaemon, id: string, token = daemon.token, observe = false): Promise<Watch> {
  const url = `${daemon.url.replace('http', 'ws')}/processes/${id}${observe ? '?observe' : ''}`;
  const socket = new WebSocket(url, [WS_PROTOCOL, token]);
  daemon.sockets.add(socket);
  const messages: Message[] = [];
  socket.on('message', (raw) => messages.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const output = () => messages.flatMap((m) => (m.type === 'output' ? [String(m.data)] : [])).join('');
  return {
    socket,
    messages,
    output,
    wait: (text) => until(output, (all) => all.includes(text), `"${text}" in the output`),
  };
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const gone = (...pids: number[]) =>
  until(
    () => pids.filter(alive),
    (left) => left.length === 0,
    `pids ${pids.join(', ')} to end`,
  );

/** The pids the server fixture printed: itself and its child. */
export const pidsIn = (text: string): [number, number] => {
  const match = /pids (\d+) (\d+)/.exec(text);
  if (!match) throw new Error(`no pids in ${text}`);
  return [Number(match[1]), Number(match[2])];
};

export const portIn = (text: string): number => {
  const match = /listening on (\d+)/.exec(text);
  if (!match) throw new Error(`no port in ${text}`);
  return Number(match[1]);
};
