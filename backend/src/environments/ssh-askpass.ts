import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The program `ssh` runs through `SSH_ASKPASS` when it needs a password or passphrase: it hands the prompt to the
 * daemon over a local socket and prints the answer the operator typed in the console. Nothing is written to disk but
 * this script, which holds no secret.
 */
const ASKPASS_SCRIPT = `'use strict';
const net = require('node:net');
const socket = net.connect(process.env.OPS_CONSOLE_ASKPASS_SOCKET);
let answer = '';
socket.setEncoding('utf8');
socket.on('connect', () => socket.write(JSON.stringify({ prompt: process.argv.slice(2).join(' ') }) + '\\n'));
socket.on('data', (chunk) => { answer += chunk; });
socket.on('error', () => process.exit(1));
socket.on('end', () => {
  let parsed;
  try { parsed = JSON.parse(answer); } catch { process.exit(1); }
  if (typeof parsed.password !== 'string') process.exit(1);
  process.stdout.write(parsed.password + '\\n');
  process.exit(0);
});
`;

/** A prompt `ssh` is waiting on, answered once with the password or with null (Cancel). */
export type AskpassPrompt = { text: string; answer(password: string | null): void };

/** One `ssh` process's askpass: the env it runs with, and the socket its prompts arrive on. */
export type AskpassSession = { env: Record<string, string>; close(): void };

/** Writes the askpass program once per daemon and opens a socket per `ssh` run. */
export class SshAskpass {
  private program: Promise<string> | null = null;

  constructor(
    private readonly dir: string,
    private readonly nodePath: string = process.execPath,
  ) {}

  /** Starts a socket whose prompts go to `onPrompt`; give `env` to the `ssh` process. */
  async open(onPrompt: (prompt: AskpassPrompt) => void): Promise<AskpassSession> {
    const program = await this.ensureProgram();
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\ops-console-askpass-${randomBytes(8).toString('hex')}`
        : // A Unix socket path is capped near 104 bytes; the data folder may be deeper than that.
          path.join(tmpdir(), `oc-askpass-${randomBytes(6).toString('hex')}.sock`);
    const server: Server = createServer((socket: Socket) => {
      let read = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        read += chunk;
        const end = read.indexOf('\n');
        if (end < 0) return;
        let prompt = 'Password:';
        try {
          const parsed: unknown = JSON.parse(read.slice(0, end));
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            'prompt' in parsed &&
            typeof parsed.prompt === 'string'
          ) {
            prompt = parsed.prompt.trim() || prompt;
          }
        } catch {
          // A prompt that did not parse still asks; the operator sees the default text.
        }
        let answered = false;
        onPrompt({
          text: prompt.slice(0, 300),
          answer: (password) => {
            if (answered) return;
            answered = true;
            socket.end(JSON.stringify(password === null ? {} : { password }));
          },
        });
      });
      socket.on('error', () => socket.destroy());
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });
    const env: Record<string, string> = {
      SSH_ASKPASS: program,
      SSH_ASKPASS_REQUIRE: 'force',
      // OpenSSH before 8.4 runs askpass only with a display set and no terminal.
      DISPLAY: process.env.DISPLAY ?? ':0',
      OPS_CONSOLE_ASKPASS_SOCKET: socketPath,
    };
    return {
      env,
      close: () => {
        server.close();
        if (process.platform !== 'win32') void rm(socketPath, { force: true });
      },
    };
  }

  private ensureProgram(): Promise<string> {
    this.program ??= (async () => {
      await mkdir(this.dir, { recursive: true });
      const script = path.join(this.dir, 'askpass.cjs');
      await writeFile(script, ASKPASS_SCRIPT);
      if (process.platform === 'win32') {
        const launcher = path.join(this.dir, 'askpass.cmd');
        await writeFile(launcher, `@set ELECTRON_RUN_AS_NODE=1\r\n@"${this.nodePath}" "${script}" %*\r\n`);
        return launcher;
      }
      const launcher = path.join(this.dir, 'askpass');
      const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
      await writeFile(
        launcher,
        `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(this.nodePath)} ${quote(script)} "$@"\n`,
      );
      await chmod(launcher, 0o700);
      return launcher;
    })();
    return this.program;
  }
}
