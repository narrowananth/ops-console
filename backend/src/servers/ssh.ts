import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { ServerAuth } from '@ops-console/shared';
import { z } from 'zod';
import { killTree, spawnProgram } from '../common/platform';
import type { Keychain } from '../keychain/keychain';
import { FailureKind, type Output, readFailure, SshFailure, sshFailure } from './ssh-failure';

/** The password or pasted private key of a Server, and its key's passphrase. */
export const serverSecretKey = (id: string) => `server:${id}`;
export const passphraseKey = (id: string) => `server-passphrase:${id}`;
/** The password its user gives `sudo`. */
export const serverAdminKey = (id: string) => `server-sudo:${id}`;

/** How long `ssh` may take to connect, and how long until the command must have started, proxies and sign-in included. */
const CONNECT_S = 20;
const BEGIN_MS = 25_000;
/** The signed-in connection stays this long after its last call. */
const KEEP_S = 60;
/** What is kept of each stream: the end of it. */
const KEEP_CHARS = 4 * 1024 * 1024;
/** After `ssh` exits, output still in the pipe has this long to arrive. */
const DRAIN_MS = 2_000;
/** The shared connection's process holds stderr open, so its end never comes. */
const STDERR_DRAIN_MS = 40;

/** What a call needs of a Server beside its `ssh` files. */
const targetSchema = z.object({ address: z.string(), auth: z.enum(ServerAuth) });

export type SshSettings = {
  id: string;
  address: string;
  port: number | null;
  user: string | null;
  auth: ServerAuth;
  key_path: string | null;
  /** `type base64`; null while none is trusted. */
  host_key: string | null;
};

type Prepared = { args: string[]; env: NodeJS.ProcessEnv; cleanup: () => Promise<void> };

export type RunInput = {
  /** Run by the Server user's login shell. None with `stdin`: then the shell reads its commands there. */
  command: string;
  stdin?: string;
  timeoutMs: number;
  /** Sends the command as it is, for a machine whose shell is not a POSIX one. */
  raw?: boolean;
};

/** `ssh` reads a value with spaces only inside quotes. */
const quoted = (value: string) => `"${value}"`;

/** The name a Server's host key is kept under, and which its password prompt shows. */
const hostAlias = (id: string) => `ops-${id}`;

/**
 * The Server's `ssh` config. `ssh` takes the first value it reads, so what is set here wins and the operator's own
 * config fills in the rest. Ours stands under the address alone: a jump host is reached with the same file.
 */
export function sshConfig(
  settings: SshSettings,
  knownHosts: string,
  include: { userConfig?: string; windows?: boolean } = {},
): string {
  const own: [string, string][] = [
    ['HostKeyAlias', hostAlias(settings.id)],
    ['UserKnownHostsFile', quoted(knownHosts)],
    ['GlobalKnownHostsFile', quoted(knownHosts)],
    ['StrictHostKeyChecking', 'yes'],
    ['UpdateHostKeys', 'no'],
    ['ConnectTimeout', String(CONNECT_S)],
    ['ServerAliveInterval', '15'],
    ['ServerAliveCountMax', '3'],
    ['NumberOfPasswordPrompts', '1'],
    ['ClearAllForwardings', 'yes'],
    ['RemoteCommand', 'none'],
    ['PermitLocalCommand', 'no'],
    // Failures are read from what `ssh` says at this level.
    ['LogLevel', 'INFO'],
  ];
  if (settings.port !== null) own.push(['Port', String(settings.port)]);
  if (settings.user !== null) own.push(['User', settings.user]);
  if (settings.auth === ServerAuth.Password) {
    own.push(['PreferredAuthentications', 'password,keyboard-interactive'], ['PubkeyAuthentication', 'no']);
  }
  if (settings.auth === ServerAuth.KeyFile || settings.auth === ServerAuth.Key) own.push(['IdentitiesOnly', 'yes']);
  if (settings.auth === ServerAuth.KeyFile && settings.key_path !== null) {
    own.push(['IdentityFile', quoted(settings.key_path.replace(/^~(?=[\\/])/, homedir()))]);
  }
  return [
    `Host ${settings.address}`,
    ...own.map(([key, value]) => `  ${key} ${value}`),
    'Host *',
    `  Include ${include.userConfig === undefined ? '~/.ssh/config' : quoted(include.userConfig)}`,
    ...(include.windows ? [] : ['  Include /etc/ssh/ssh_config']),
    '',
  ].join('\n');
}

const SECRET_VAR = 'OPS_CONSOLE_SSH_SECRET';
const ALIAS_VAR = 'OPS_CONSOLE_SSH_HOST';

/**
 * What `ssh` runs to ask for a password or passphrase. A password prompt names the machine it is for: one for a jump
 * host gets no answer.
 */
const askpass = (windows: boolean): string =>
  windows
    ? `@"${process.execPath}" -e "const p=process.argv[1]||'';if(p.includes('@')&&!/passphrase/.test(p)&&!p.includes(process.env.${ALIAS_VAR}))process.exit(1);console.log(process.env.${SECRET_VAR})" %*\r\n`
    : `#!/bin/sh\ncase "$1" in *passphrase*|*"$${ALIAS_VAR}"*) ;; *@*) exit 1 ;; esac\nprintf '%s\\n' "$${SECRET_VAR}"\n`;

/** The daemon's environment without its own settings and token. */
function sshEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OPS_CONSOLE_')));
}

/** The end of a stream, in as few copies as it takes. */
class Tail {
  private text = '';
  add(chunk: string): void {
    this.text += chunk;
    if (this.text.length > 2 * KEEP_CHARS) this.text = this.text.slice(-KEEP_CHARS);
  }
  read(): string {
    return this.text.slice(-KEEP_CHARS);
  }
}

export const SSH = Symbol('SSH');

/**
 * The machine's own `ssh`, one process a call, over each Server's files in `<data>/servers/<id>`. The daemon and
 * `mcp-exec` each have their own, with their own shared connections.
 */
export class Ssh {
  readonly program: string;
  private readonly windows = process.platform === 'win32';
  private readonly root: string;
  /** The folder of the shared connections' sockets: short, since a socket's path may hold 104 characters. */
  private sockets: Promise<string> | null = null;
  private readonly socketOf = new Map<string, string>();

  constructor(
    dataDir: string,
    private readonly keychain: Keychain,
    /** Tests give a scripted `ssh`, and their own file in place of `~/.ssh/config`. */
    private readonly options: { program?: string; userConfig?: string } = {},
  ) {
    this.program = options.program ?? 'ssh';
    this.root = path.join(dataDir, 'servers');
  }

  private folder(id: string): string {
    return path.join(this.root, id);
  }

  /** Writes a Server's files from its saved settings, and lets go of the connection made with the old ones. */
  async write(settings: SshSettings): Promise<void> {
    const dir = this.folder(settings.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const helper = this.askpassFile();
    await writeFile(helper, askpass(this.windows), { mode: 0o700 });
    await chmod(helper, 0o700);
    const known = path.join(dir, 'known_hosts');
    const save = (name: string, text: string) => writeFile(path.join(dir, name), text, { mode: 0o600 });
    await save('known_hosts', settings.host_key === null ? '' : `${hostAlias(settings.id)} ${settings.host_key}\n`);
    await save('config', sshConfig(settings, known, { userConfig: this.options.userConfig, windows: this.windows }));
    await save('server.json', JSON.stringify({ address: settings.address, auth: settings.auth }));
    await this.disconnect(settings.id);
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id);
    await rm(this.folder(id), { recursive: true, force: true });
  }

  private askpassFile(): string {
    return path.join(this.root, this.windows ? 'askpass.cmd' : 'askpass');
  }

  /** The options and environment of one call to a Server; `cleanup` removes the key file a pasted key was written to. */
  async prepare(id: string, options: { shared: boolean; extra?: string[] }): Promise<Prepared> {
    const target = targetSchema.parse(JSON.parse(await readFile(path.join(this.folder(id), 'server.json'), 'utf8')));
    const args = ['-F', path.join(this.folder(id), 'config')];
    const set = (option: string) => args.push('-o', option);
    const secret = await this.secretOf(id, target.auth);
    let cleanup = async () => {};
    if (target.auth === ServerAuth.Key) {
      const key = await this.keychain.get(serverSecretKey(id));
      if (key === null) throw sshFailure(FailureKind.Key, false, 'it is not in the Keychain: enter it again');
      const dir = await mkdtemp(path.join(this.folder(id), 'key-'));
      cleanup = () => rm(dir, { recursive: true, force: true });
      const file = path.join(dir, 'key');
      // A key without its last line break, as a paste often is, does not load.
      await writeFile(file, `${key.replaceAll('\r\n', '\n').trim()}\n`, { mode: 0o600 });
      set(`IdentityFile=${quoted(file)}`);
    }
    if (secret === null) set('BatchMode=yes');
    if (options.shared && !this.windows) {
      set('ControlMaster=auto');
      set(`ControlPersist=${KEEP_S}`);
      set(`ControlPath=${await this.socket(id)}`);
    } else set('ControlPath=none');
    return {
      args: [...args, ...(options.extra ?? []), '--', target.address],
      env: {
        ...sshEnv(),
        ...(secret === null
          ? {}
          : {
              SSH_ASKPASS: this.askpassFile(),
              SSH_ASKPASS_REQUIRE: 'force',
              // An older `ssh` asks through the helper only with a display.
              DISPLAY: process.env.DISPLAY ?? ':0',
              [ALIAS_VAR]: hostAlias(id),
              [SECRET_VAR]: secret,
            }),
      },
      cleanup,
    };
  }

  /** What the askpass helper answers: the password, or the key's passphrase. */
  private async secretOf(id: string, auth: ServerAuth): Promise<string | null> {
    if (auth === ServerAuth.Agent) return null;
    if (auth !== ServerAuth.Password) return this.keychain.get(passphraseKey(id));
    const password = await this.keychain.get(serverSecretKey(id));
    if (password === null) {
      throw new SshFailure(FailureKind.Auth, 'The password is not in the Keychain: enter it again.', true);
    }
    return password;
  }

  /**
   * Runs `command` on the Server and answers how it ended, whatever its exit code. Throws an `SshFailure` when it could
   * not be run to its end.
   */
  async run(id: string, input: RunInput): Promise<Output & { ms: number }> {
    const mark = input.raw ? null : `ops-${randomBytes(8).toString('hex')}`;
    const { args, env, cleanup } = await this.prepare(id, { shared: true, extra: ['-T'] });
    try {
      // The mark tells what `ssh` and the sign-in said from what the command said, and that the command started.
      // Through `sh`, as csh has no `>&2`.
      const command = mark === null ? input.command : `sh -c 'echo ${mark} >&2'\n${input.command}`;
      return await this.spawn([...args, command], env, input, mark);
    } catch (error) {
      // A connection that went quiet would take the next call down too. A command that hit its own limit says nothing
      // about the connection, which others may be using.
      const limited = error instanceof SshFailure && error.kind === FailureKind.Timeout && error.began;
      if (error instanceof SshFailure && !limited) await this.disconnect(id);
      throw error;
    } finally {
      await cleanup();
    }
  }

  /** One `ssh` to its end. With no `mark` nothing tells when the command starts; `raw` says there is a command. */
  private spawn(
    args: string[],
    env: NodeJS.ProcessEnv,
    input: Pick<RunInput, 'stdin' | 'timeoutMs' | 'raw'>,
    mark: string | null,
  ): Promise<Output & { ms: number }> {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawnProgram(this.program, args, {
        env,
        stdio: 'pipe',
        detached: !this.windows,
        windowsHide: true,
      });
      const stdout = new Tail();
      const stderr = new Tail();
      let began = false;
      let before = '';
      let stopped: SshFailure | null = null;
      const stop = (failure: SshFailure) => {
        stopped ??= failure;
        if (child.pid !== undefined) killTree(child.pid, 'SIGKILL');
      };
      const beginning =
        mark === null ? undefined : setTimeout(() => stop(sshFailure(FailureKind.Timeout, false)), BEGIN_MS);
      const limit = setTimeout(() => {
        const seconds = Math.round(input.timeoutMs / 1000);
        stop(
          new SshFailure(
            FailureKind.Timeout,
            `The command was stopped after ${seconds} seconds. It may still run on the Server.`,
            true,
            { stdout: stdout.read(), stderr: stderr.read(), exitCode: 255 },
          ),
        );
      }, input.timeoutMs);
      const done = () => {
        clearTimeout(beginning);
        clearTimeout(limit);
      };
      child.once('error', (error: NodeJS.ErrnoException) => {
        done();
        reject(error.code === 'ENOENT' ? sshFailure(FailureKind.NoSsh, false) : error);
      });
      // A character may arrive in two halves.
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => stdout.add(chunk));
      child.stderr.on('data', (chunk: string) => {
        if (began) {
          stderr.add(chunk);
          return;
        }
        before += chunk;
        const at = mark === null ? -1 : before.indexOf(mark);
        if (mark === null || at === -1) return;
        began = true;
        clearTimeout(beginning);
        stderr.add(before.slice(at + mark.length).replace(/^\r?\n/, ''));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input.stdin ?? '');
      const drained = new Promise<void>((ended) => child.stdout.once('close', ended));
      child.once('exit', async (code) => {
        done();
        const pipes = drained.then(() => new Promise((settle) => setTimeout(settle, STDERR_DRAIN_MS)));
        await Promise.race([pipes, new Promise((settle) => setTimeout(settle, DRAIN_MS).unref())]);
        child.stderr.destroy();
        if (stopped) {
          reject(stopped);
          return;
        }
        const output = { stdout: stdout.read(), stderr: began ? stderr.read() : before, exitCode: code ?? 255 };
        const failure = readFailure(output, input.raw ? null : began);
        if (failure) reject(failure);
        else resolve({ ...output, ms: Date.now() - started });
      });
    });
  }

  /** A stream to `host:port` as the Server reaches it. The caller ends the child and then calls `cleanup`. */
  async forward(id: string, host: string, port: number) {
    const target = `${host.includes(':') ? `[${host}]` : host}:${port}`;
    const { args, env, cleanup } = await this.prepare(id, { shared: true, extra: ['-W', target] });
    const child = spawnProgram(this.program, args, { env, stdio: 'pipe', windowsHide: true });
    return { child, cleanup };
  }

  /**
   * The host key the machine shows now, as `type base64`. `ssh` itself asks for it, so a proxy or jump host is gone
   * through; the sign-in is never tried.
   */
  async scan(id: string): Promise<string> {
    const dir = await mkdtemp(path.join(this.folder(id), 'scan-'));
    const known = path.join(dir, 'known_hosts');
    try {
      const { address } = targetSchema.parse(
        JSON.parse(await readFile(path.join(this.folder(id), 'server.json'), 'utf8')),
      );
      const options = [
        'ControlPath=none',
        'BatchMode=yes',
        'PreferredAuthentications=none',
        'StrictHostKeyChecking=accept-new',
        'HashKnownHosts=no',
        `UserKnownHostsFile=${quoted(known)}`,
        `GlobalKnownHostsFile=${quoted(known)}`,
      ].flatMap((option) => ['-o', option]);
      const args = ['-F', path.join(this.folder(id), 'config'), ...options, '-T', '--', address, 'exit'];
      let failure: unknown;
      try {
        await this.spawn(args, sshEnv(), { timeoutMs: BEGIN_MS }, null);
      } catch (error) {
        const slow = error instanceof SshFailure && error.kind === FailureKind.Timeout;
        failure = slow ? sshFailure(FailureKind.Timeout, false) : error;
      }
      const line = (await readFile(known, 'utf8').catch(() => '')).split('\n').find((one) => one.trim() !== '');
      const [, type, key] = line?.split(' ') ?? [];
      if (type && key) return `${type} ${key}`;
      throw failure ?? sshFailure(FailureKind.Refused, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async socket(id: string): Promise<string> {
    // macOS empties /tmp of what is some days old.
    if (this.sockets !== null && !existsSync(await this.sockets)) this.sockets = null;
    // macOS's own temp folder has a path too long for a socket.
    this.sockets ??= mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'ops-ssh-'));
    const dir = await this.sockets;
    const name = this.socketOf.get(id) ?? randomBytes(4).toString('hex');
    this.socketOf.set(id, name);
    return path.join(dir, name);
  }

  /** Ends the shared connection to a Server; the next call signs in again. */
  async disconnect(id: string): Promise<void> {
    const name = this.socketOf.get(id);
    if (name === undefined || this.sockets === null) return;
    this.socketOf.delete(id);
    const file = path.join(await this.sockets, name);
    await new Promise<void>((resolve) => {
      const child = spawnProgram(this.program, ['-F', 'none', '-o', `ControlPath=${file}`, '-O', 'exit', '--', 'ops'], {
        stdio: 'ignore',
        env: sshEnv(),
        timeout: DRAIN_MS,
      });
      child.once('error', () => resolve());
      child.once('exit', () => resolve());
    });
    await rm(file, { force: true });
  }

  async close(): Promise<void> {
    await Promise.all([...this.socketOf.keys()].map((id) => this.disconnect(id)));
    if (this.sockets !== null) rmSync(await this.sockets, { recursive: true, force: true });
    this.sockets = null;
  }
}
