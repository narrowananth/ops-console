import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import type { WslDistro } from '@ops-console/shared';
import { type Launched, LaunchFailed, launchScript, parseLaunch } from './remote-launch';
import type { AskpassPrompt, SshAskpass } from './ssh-askpass';

const run = promisify(execFile);

/** How this console reaches a Linked environment while it is connected: its API base and the credential it sends. */
export type LinkConnection = {
  /** Such as `http://127.0.0.1:52011` for a tunnel, or the other console's Remote access address. */
  baseUrl: string;
  token: string;
  /** The other console's version, as its launcher printed it; null when only its health says. */
  version: string | null;
  /** True when the credential is the other console's session token: every Scope, Loopback client rules. */
  loopback: boolean;
  /** Ends the tunnel, if any. */
  close(): void;
  /** Called once when the tunnel ends on its own. */
  onClosed(listener: () => void): void;
};

/** The programs the transports start; tests give fakes. */
export type LinkPrograms = { ssh: string; wsl: string };

export const DEFAULT_PROGRAMS: LinkPrograms = { ssh: 'ssh', wsl: 'wsl.exe' };

/** What a launch reports while it waits: SSH asked for a password, or stopped asking. */
export type LaunchHooks = { onPrompt(prompt: AskpassPrompt): void; onPromptEnded(): void };

const LAUNCH_TIMEOUT_MS = 10 * 60_000;
const TUNNEL_READY_MS = 20_000;

/** Runs a program with `stdin` and collects its output; the exit code and output come back either way. */
function runWithInput(
  file: string,
  args: string[],
  stdin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000);
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

/** A free port on loopback for the local end of a tunnel. */
async function freeLocalPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Waits for the other console to answer health through `baseUrl`. */
async function answers(baseUrl: string, token: string, until: number, ended: () => boolean): Promise<void> {
  for (;;) {
    if (ended()) throw new LaunchFailed('The SSH tunnel closed before the other console answered.', false);
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) return;
    } catch {
      // Not yet listening; try again.
    }
    if (Date.now() > until) throw new LaunchFailed('The other console did not answer through the SSH tunnel.', false);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Why `ssh` failed, from its last lines, without the noise of a banner. */
function sshWhy(stderr: string, code: number | null): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^Warning: Permanently added/.test(line));
  const last = lines.at(-1);
  if (last && /Permission denied/i.test(last)) return 'SSH refused the sign-in: the password or key was not accepted.';
  if (last && /Host key verification failed/i.test(last)) {
    return 'SSH does not know that host yet. Run `ssh <host>` once in a terminal to accept its key, then reconnect.';
  }
  if (last && /Could not resolve hostname/i.test(last)) return `SSH could not find that host: ${last}`;
  return last ? `SSH failed: ${last}` : `SSH ended with code ${code ?? 'unknown'}.`;
}

/** The shared `ssh` arguments: the target, its port and user, and a control socket so the tunnel signs in once. */
function sshTarget(target: { host: string; user: string | null; port: number | null }, controlPath: string | null) {
  return [
    '-o',
    'ConnectTimeout=15',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    ...(controlPath === null
      ? []
      : ['-o', 'ControlMaster=auto', '-o', `ControlPath=${controlPath}`, '-o', 'ControlPersist=120']),
    ...(target.port === null ? [] : ['-p', String(target.port)]),
    ...(target.user === null ? [] : ['-l', target.user]),
    // `--` keeps a host that starts with `-` from being read as an option; the schema refuses one anyway.
    '--',
    target.host,
  ];
}

/**
 * Starts (or finds) Ops Console on another machine over SSH, then forwards a loopback port here to its port there.
 * Passwords and passphrases go through `askpass` to the operator; none is kept.
 */
export async function connectSsh(input: {
  target: { host: string; user: string | null; port: number | null; install: boolean };
  version: string;
  programs: LinkPrograms;
  askpass: SshAskpass;
  /** The control socket's folder; null on Windows, whose OpenSSH has none. */
  controlDir: string | null;
  hooks: LaunchHooks;
  installUrl?: string;
}): Promise<LinkConnection> {
  const controlPath = input.controlDir === null ? null : `${input.controlDir}/%C`;
  const asking = await input.askpass.open((prompt) => {
    input.hooks.onPrompt({
      text: prompt.text,
      answer: (password) => {
        input.hooks.onPromptEnded();
        prompt.answer(password);
      },
    });
  });
  const env = { ...process.env, ...asking.env };
  let launched: Launched;
  try {
    const result = await runWithInput(
      input.programs.ssh,
      ['-T', ...sshTarget(input.target, controlPath), 'sh', '-s'],
      launchScript({
        version: input.version,
        install: input.target.install,
        ...(input.installUrl ? { installUrl: input.installUrl } : {}),
      }),
      env,
      LAUNCH_TIMEOUT_MS,
    );
    input.hooks.onPromptEnded();
    if (!result.stdout.includes('OPS_CONSOLE_LAUNCH ')) {
      throw new LaunchFailed(
        sshWhy(result.stderr, result.code),
        result.code === 255 && /denied|verification/i.test(result.stderr),
      );
    }
    launched = parseLaunch(result.stdout);
  } catch (error) {
    asking.close();
    if (error instanceof LaunchFailed) throw error;
    throw new LaunchFailed(
      `Could not run ssh: ${error instanceof Error ? error.message : String(error)}. Install an OpenSSH client.`,
      true,
    );
  }

  const localPort = await freeLocalPort();
  const tunnel: ChildProcess = spawn(
    input.programs.ssh,
    [
      '-T',
      '-N',
      '-o',
      'ExitOnForwardFailure=yes',
      '-L',
      `127.0.0.1:${localPort}:127.0.0.1:${launched.port}`,
      ...sshTarget(input.target, controlPath),
    ],
    { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  let tunnelErr = '';
  tunnel.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    tunnelErr = (tunnelErr + chunk).slice(-4000);
  });
  let ended = false;
  const closedListeners: (() => void)[] = [];
  tunnel.once('exit', () => {
    ended = true;
    asking.close();
    for (const listener of closedListeners) listener();
  });
  tunnel.once('error', () => {
    ended = true;
  });
  const baseUrl = `http://127.0.0.1:${localPort}`;
  try {
    await answers(baseUrl, launched.token, Date.now() + TUNNEL_READY_MS, () => ended);
  } catch (error) {
    tunnel.kill();
    throw ended && tunnelErr ? new LaunchFailed(sshWhy(tunnelErr, null), false) : error;
  }
  return {
    baseUrl,
    token: launched.token,
    version: launched.version,
    loopback: true,
    close: () => {
      if (!ended) tunnel.kill();
    },
    onClosed: (listener) => {
      if (ended) listener();
      else closedListeners.push(listener);
    },
  };
}

/**
 * Starts (or finds) Ops Console inside a WSL distribution. WSL 2 forwards a port the distribution listens on to this
 * machine's loopback, so no tunnel is needed.
 */
export async function connectWsl(input: {
  target: { distro: string; install: boolean };
  version: string;
  programs: LinkPrograms;
  installUrl?: string;
}): Promise<LinkConnection> {
  let result: { code: number | null; stdout: string; stderr: string };
  try {
    result = await runWithInput(
      input.programs.wsl,
      ['-d', input.target.distro, '--', 'sh', '-s'],
      launchScript({
        version: input.version,
        install: input.target.install,
        ...(input.installUrl ? { installUrl: input.installUrl } : {}),
      }),
      process.env,
      LAUNCH_TIMEOUT_MS,
    );
  } catch (error) {
    throw new LaunchFailed(`Could not run wsl.exe: ${error instanceof Error ? error.message : String(error)}.`, true);
  }
  if (!result.stdout.includes('OPS_CONSOLE_LAUNCH ')) {
    const last = result.stderr.replaceAll('\0', '').trim().split(/\r?\n/).at(-1);
    throw new LaunchFailed(last ? `WSL failed: ${last}` : `WSL ended with code ${result.code ?? 'unknown'}.`, false);
  }
  const launched = parseLaunch(result.stdout);
  const baseUrl = `http://127.0.0.1:${launched.port}`;
  await answers(baseUrl, launched.token, Date.now() + TUNNEL_READY_MS, () => false);
  return {
    baseUrl,
    token: launched.token,
    version: launched.version,
    loopback: true,
    close: () => {},
    onClosed: () => {},
  };
}

/** `wsl.exe --list` writes UTF-16; a distribution named with `(Default)` is the default one. */
export function parseWslList(output: Buffer | string): WslDistro[] {
  const text = typeof output === 'string' ? output : output.toString(output.includes(0) ? 'utf16le' : 'utf8');
  return text
    .replaceAll('\0', '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^Windows Subsystem for Linux/i.test(line))
    .map((line) => {
      const isDefault = /\(Default\)$/i.test(line);
      return { name: line.replace(/\s*\(Default\)$/i, '').trim(), default: isDefault };
    })
    .filter((distro) => /^[A-Za-z0-9._-]+$/.test(distro.name));
}

/** The WSL distributions on this Windows machine; empty elsewhere or without WSL. */
export async function listWslDistros(programs: LinkPrograms): Promise<WslDistro[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await run(programs.wsl, ['--list'], { encoding: 'buffer', timeout: 10_000, windowsHide: true });
    return parseWslList(stdout);
  } catch {
    return [];
  }
}

/** Whether an `ssh` client runs here. */
export async function sshAvailable(programs: LinkPrograms): Promise<boolean> {
  try {
    await run(programs.ssh, ['-V'], { timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
