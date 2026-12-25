import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { isolatedEnv, REPO, type Result, tempDir } from './helpers';

export const CLI = path.join(REPO, 'cli/dist/ops-console.js');
/** The sudo password the fake daemon accepts. */
export const RIGHT = 'correct horse';

export type AdminStateName = 'on' | 'off' | 'waiting_for_password' | 'waiting_for_approval' | 'not_working';

/**
 * A daemon with only health and `/machine/admin`, as the administrator-access spec gives them. It starts waiting for
 * the password, since Administrator access is on unless turned off; it takes RIGHT and refuses any other password with
 * 409 `invalid_state`, as the real one does after `sudo -S -k -v`. Its data folder holds the lock and the runtime file
 * that points at it, so a CLI with `OPS_CONSOLE_DATA_DIR` set to it finds it running.
 */
export async function fakeAdminDaemon(initial: AdminStateName = 'waiting_for_password') {
  const state = {
    state: initial as AdminStateName,
    problem: null as string | null,
    requests: 0,
    /** `GET /machine/admin`: the CLI's last request before it asks for the password. */
    reads: 0,
    passwords: [] as string[],
    puts: [] as boolean[],
  };
  const server: Server = createServer((request, response) => {
    state.requests++;
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const send = (status: number, value: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      if (request.headers.authorization !== 'Bearer t0ken') {
        return send(401, { error: { code: 'unauthorized', message: 'no' } });
      }
      if (request.url === '/api/health') {
        return send(200, { data: { status: 'ok', version: '1.0.0', started_at: new Date().toISOString() } });
      }
      if (request.url !== '/api/machine/admin') return send(404, { error: { code: 'not_found', message: 'no' } });
      if (request.method === 'GET') state.reads++;
      if (request.method === 'PUT') {
        const { on, password, record_only } = JSON.parse(body) as {
          on: boolean;
          password?: string;
          record_only?: boolean;
        };
        state.puts.push(on);
        // `record_only` keeps the preference the CLI already applied through UAC; there is no password to check.
        if (on && !record_only) {
          state.passwords.push(password ?? '');
          if (password !== RIGHT) {
            return send(409, { error: { code: 'invalid_state', message: 'sudo did not accept the password' } });
          }
        }
        state.state = on ? 'on' : 'off';
      }
      const on = state.state === 'on';
      send(200, { data: { on, os: process.platform, mechanism: 'sudo', problem: state.problem, state: state.state } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  const dataDir = await tempDir('admin-data-');
  await writeFile(
    path.join(dataDir, 'runtime.json'),
    JSON.stringify({ pid: process.pid, port: address.port, version: '1.0.0', started_at: '', token: 't0ken' }),
  );
  await writeFile(path.join(dataDir, 'daemon.lock'), `${process.pid}\n`);
  return { state, dataDir, close: () => new Promise((resolve) => server.close(resolve)) };
}

/**
 * The CLI on a data folder, with no controlling terminal unless `tty`, as a CI job or `ssh -T` has none. An `input` that
 * is a function is what the CLI waits for on stdin.
 */
export async function cli(
  dataDir: string,
  args: string[],
  input: string | (() => Promise<string>) = '',
  env: NodeJS.ProcessEnv = {},
): Promise<Result> {
  const isolated = await isolatedEnv();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...isolated, OPS_CONSOLE_DATA_DIR: dataDir, ...env },
      // Windows has no terminal to leave, and detaching there gives the child its own console and loses its output.
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
    if (typeof input === 'string') child.stdin.end(input);
    else input().then((text) => child.stdin.end(text), reject);
  });
}

/**
 * The CLI on a pseudo-terminal, through `script`, typing `keys` a moment after it starts: what it prints there is what
 * the operator sees, echoed input included. The keys reach `script` through a shell pipe; macOS's `script` refuses the
 * sockets Node gives a child for stdin.
 */
export async function cliOnTerminal(dataDir: string, args: string[], keys: string): Promise<Result> {
  const typed = '(sleep 1.5; printf "%s" "$KEYS"; sleep 3)';
  const pipeline =
    process.platform === 'darwin'
      ? `${typed} | script -q /dev/null "$@"`
      : `${typed} | script -qec "$(printf '%q ' "$@")" /dev/null`;
  const isolated = await isolatedEnv();
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', pipeline, 'bash', process.execPath, CLI, ...args], {
      env: { ...isolated, OPS_CONSOLE_DATA_DIR: dataDir, KEYS: keys },
      detached: true,
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stdout += chunk;
    });
    child.on('exit', (code) => resolve({ code, stdout, stderr: '' }));
  });
}
