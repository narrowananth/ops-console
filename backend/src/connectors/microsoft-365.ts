import { homedir } from 'node:os';
import path from 'node:path';
import { ErrorCode, type MicrosoftAccount } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { killTree, machinePaths, spawnProgram } from '../common/platform';
import { maskSecrets } from '../secrets/secret-values';
import type { SignInPrompt } from './connector-tools';

export const MICROSOFT_365 = Symbol('MICROSOFT_365');

/**
 * The server's own sign-in as `--verify-login` reads it. Signed out with `down` false needs a new sign-in; with `down`
 * true the server is signed in but could not reach Graph or save the sign-in.
 */
export type Microsoft365SignIn =
  | { signedIn: true; email: string | null }
  | { signedIn: false; down: boolean; reason: string };

/** A sign-in that ended for a reason that is not Microsoft refusing it: the Connector reads `fail`. */
export class Microsoft365Down extends ApiError {
  constructor(message: string) {
    super(502, ErrorCode.UpstreamFailed, message);
  }
}

/** The Microsoft apps a Connector reaches, each one of Softeria's app-scoped presets. */
export type MicrosoftApp = 'outlook' | 'teams';

/** Paths as `platform` writes them, whichever OS this runs on. */
const pathFor = (platform: string) => (platform === 'win32' ? path.win32 : path.posix);

/** The server's folder in the OS's settings folder: `~/Library/Application Support` on macOS, `%APPDATA%` on Windows. */
export function microsoftTokenRoot(home: string = homedir(), platform: string = process.platform): string {
  return pathFor(platform).join(machinePaths(platform, home).appSupport, 'ms-365-mcp-server');
}

/**
 * Where each app's sign-in is kept: a token file and a selected-account file of its own, in a folder of its own beside
 * the server's default one, so signing one app out leaves the other signed in. The server reads both from its env.
 */
export function microsoftTokenEnv(
  app: MicrosoftApp,
  home: string = homedir(),
  platform: string = process.platform,
): Record<string, string> {
  const { join } = pathFor(platform);
  const folder = join(microsoftTokenRoot(home, platform), `ops-console-${app}`);
  return {
    MS365_MCP_TOKEN_CACHE_PATH: join(folder, '.token-cache.json'),
    MS365_MCP_SELECTED_ACCOUNT_PATH: join(folder, '.selected-account.json'),
  };
}

/**
 * Softeria's server run as a command for one app and kind of account: its device code sign-in, its check and its
 * sign-out. A `work` account runs in org mode. Tests run a scripted fake.
 */
export interface Microsoft365Cli {
  /**
   * `--login`: ends when the operator finishes at Microsoft, on `signal`, or once the code expires. `onPrompt` gets the code
   * and the link each time the output names a new one. Throws with Microsoft's reason when the sign-in is refused, and
   * `Microsoft365Down` when the command could not sign in for another reason.
   */
  login(
    app: MicrosoftApp,
    account: MicrosoftAccount,
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void>;
  /** `--verify-login`. Throws when the command cannot run. */
  verify(app: MicrosoftApp, account: MicrosoftAccount): Promise<Microsoft365SignIn>;
  /** `--logout`: clears the app's saved sign-in. Throws when it fails. */
  logout(app: MicrosoftApp, account: MicrosoftAccount): Promise<void>;
}

const PACKAGE = ['-y', '@softeria/ms-365-mcp-server'];
/**
 * Org mode asks for work-only scopes, which Microsoft refuses for a personal account; its sign-in page then says the code
 * expired, however new it is.
 */
const modeArgs = (account: MicrosoftAccount) => (account === 'work' ? ['--org-mode'] : []);
/** What each app is called in what the Connector reads. */
const APP_NAMES: Record<MicrosoftApp, string> = { outlook: 'Outlook', teams: 'Teams' };
/**
 * How long Microsoft's device code lives: the `expires_in` of its device code answer, 900 seconds. `--login` prints only
 * MSAL's message, which does not say, so the sign-in waits this long.
 */
const CODE_LIFETIME_MS = 15 * 60_000;
/**
 * What a sign-in that ran out says. In org mode Microsoft's page says the code expired as soon as a personal account
 * enters it, so the likelier cause is named.
 */
const codeExpired = (app: MicrosoftApp, account: MicrosoftAccount) =>
  [
    `${APP_NAMES[app]} sign-in did not finish within ${CODE_LIFETIME_MS / 60_000} minutes. That code has expired. Press Connect for a new code.`,
    account === 'personal'
      ? null
      : app === 'teams'
        ? 'If Microsoft said the code expired as soon as you entered it, you signed in with a personal Microsoft account: Teams needs a work or school account.'
        : 'If Microsoft said the code expired as soon as you entered it, you signed in with a personal Microsoft account: choose Personal and Connect again.',
  ]
    .filter((line) => line !== null)
    .join(' ');
/** `npx` may install the package first. */
const COMMAND_TIMEOUT_MS = 120_000;
/** How long a stopped command has to exit on SIGTERM before it gets SIGKILL. */
const KILL_GRACE_MS = 2_000;
/** What is kept of each stream: the code, the link and the last lines say all the console reads. */
const OUTPUT_CAP = 1024 * 1024;

/**
 * The real one: `npx -y @softeria/ms-365-mcp-server [--org-mode] --preset <app> <flag>`, with the app's token files; `command`
 * and `args` replace `npx` in tests, and `home` the folder the token files sit under.
 */
export class NpxMicrosoft365 implements Microsoft365Cli {
  constructor(
    private readonly options: {
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      home?: string;
      signInMs?: number;
      commandMs?: number;
    } = {},
  ) {}

  async login(
    app: MicrosoftApp,
    account: MicrosoftAccount,
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void> {
    const signInMs = this.options.signInMs ?? CODE_LIFETIME_MS;
    const { code, output, timedOut } = await this.run(app, account, '--login', {
      signal,
      timeoutMs: signInMs,
      onPrompt,
    });
    if (signal.aborted) throw signal.reason ?? new Error('aborted');
    if (timedOut) throw new ApiError(409, ErrorCode.InvalidState, codeExpired(app, account));
    if (code === 0) return;
    const failure = loginFailure(app, output.stderr);
    throw failure.down
      ? new Microsoft365Down(failure.detail)
      : new ApiError(409, ErrorCode.InvalidState, failure.detail);
  }

  async verify(app: MicrosoftApp, account: MicrosoftAccount): Promise<Microsoft365SignIn> {
    const { code, output } = await this.run(app, account, '--verify-login');
    const verified = code === 0 ? verifiedSignIn(output.stdout) : null;
    if (verified === null)
      throw new ApiError(502, ErrorCode.UpstreamFailed, '`ms-365-mcp-server --verify-login` failed');
    return verified;
  }

  async logout(app: MicrosoftApp, account: MicrosoftAccount): Promise<void> {
    const { code } = await this.run(app, account, '--logout');
    if (code !== 0) throw new ApiError(502, ErrorCode.UpstreamFailed, '`ms-365-mcp-server --logout` failed');
  }

  /**
   * Runs the command to its end; a non-zero exit is the caller's to read, not a throw. At its limit or on `signal` the
   * command's process group gets SIGTERM, then SIGKILL if it is still there, so `npx` and the server both go. With
   * `onPrompt`, the limit counts again from when the first code shows.
   */
  private run(
    app: MicrosoftApp,
    account: MicrosoftAccount,
    flag: string,
    options: { signal?: AbortSignal; timeoutMs?: number; onPrompt?: (prompt: SignInPrompt) => void } = {},
  ): Promise<{ code: number | null; output: { stdout: string; stderr: string }; timedOut: boolean }> {
    const { command = 'npx', args = [], env = {} } = this.options;
    const limit = options.timeoutMs ?? this.options.commandMs ?? COMMAND_TIMEOUT_MS;
    return new Promise((resolve) => {
      let timedOut = false;
      let stopping: NodeJS.Timeout | undefined;
      const output = { stdout: '', stderr: '' };
      // Its own process group, so a stop reaches the server `npx` started as well.
      const child = spawnProgram(command, [...args, ...PACKAGE, ...modeArgs(account), '--preset', app, flag], {
        env: { ...process.env, ...microsoftTokenEnv(app, this.options.home), ...env },
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const kill = (signal: NodeJS.Signals) => {
        if (child.pid !== undefined) killTree(child.pid, signal);
      };
      const stop = () => {
        if (stopping !== undefined) return;
        kill('SIGTERM');
        stopping = setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS);
      };
      const expire = () =>
        setTimeout(() => {
          timedOut = true;
          stop();
        }, limit);
      let timer = expire();
      if (options.signal?.aborted) stop();
      else options.signal?.addEventListener('abort', stop, { once: true });
      let last: SignInPrompt = { code: null, url: null };
      const read = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
        if (output[stream].length < OUTPUT_CAP) output[stream] += chunk.toString('utf8');
        if (!options.onPrompt) return;
        const prompt = deviceSignInPrompt(output.stdout + output.stderr);
        if (prompt.code === last.code && prompt.url === last.url) return;
        // Microsoft's code lives from when it is handed out, after `npx` may have spent a while installing.
        if (last.code === null && prompt.code !== null) {
          clearTimeout(timer);
          timer = expire();
        }
        last = prompt;
        options.onPrompt(prompt);
      };
      child.stdout.on('data', read('stdout'));
      child.stderr.on('data', read('stderr'));
      const done = (code: number | null) => {
        clearTimeout(timer);
        clearTimeout(stopping);
        options.signal?.removeEventListener('abort', stop);
        resolve({ code, output, timedOut });
      };
      // `close` waits for the pipes; a missing command ends with `error` and no `close` to wait for.
      child.on('close', (code) => done(code));
      child.on('error', () => done(null));
    });
  }
}

/** A whole address: one cut off mid-output has no character after it yet. */
const ADDRESS = /https:\/\/[^\s"'<>()]+(?=[\s"'<>()])/g;
const DEVICE_PAGE = /devicelogin|\/device(?:\b|$)/i;
const MICROSOFT_HOST = /^https:\/\/(?:[\w-]+\.)*(?:microsoft\.com|microsoftonline\.com)(?:[/?#]|$)/i;
/** MSAL's "enter the code ABCD1234", or "code: ABCD1234": a whole word, so one cut off mid-output is not read yet. */
const NAMED_CODE = /\bcode\b[\s:(]*([A-Z0-9]{6,12})(?=[^A-Za-z0-9])/i;
/** Once the link is found, a whole run of capitals that holds both letters and digits. */
const BARE_CODE = /(?<![A-Za-z0-9])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{8,12}(?=[^A-Za-z0-9])/;

/**
 * The code and the link in what `--login` printed so far, wherever they sit and in either order. The link is the
 * first address naming the device page, or else the first on a Microsoft host; the code follows the word "code", or
 * is the first letters-and-digits run once the link is found.
 */
export function deviceSignInPrompt(output: string): SignInPrompt {
  const addresses = [...`${output}`.matchAll(ADDRESS)].map((match) => match[0].replace(/[.,;:!]+$/, ''));
  const url =
    addresses.find((address) => DEVICE_PAGE.test(address) && MICROSOFT_HOST.test(address)) ??
    addresses.find((address) => DEVICE_PAGE.test(address)) ??
    addresses.find((address) => MICROSOFT_HOST.test(address)) ??
    null;
  const text = output.replace(/https:\/\/\S+/g, ' ');
  const named = NAMED_CODE.exec(text)?.[1];
  const code =
    named !== undefined && /^[A-Z0-9]+$/.test(named)
      ? named
      : url === null
        ? null
        : (BARE_CODE.exec(text)?.[0] ?? null);
  return { code, url };
}

const verifyLine = z.looseObject({
  success: z.boolean(),
  message: z.string().optional(),
  userData: z.looseObject({ userPrincipalName: z.string().optional() }).optional(),
});

/** Softeria's words for a server that is signed in but could not reach Graph, or could not save the sign-in. */
const SIGNED_IN_BUT = /^Login successful but Graph API access failed|^Signed in as .*, but /;

/** The last line of `--verify-login`'s output that is its JSON answer; null when none is. */
export function verifiedSignIn(stdout: string): Microsoft365SignIn | null {
  for (const line of stdout.split('\n').reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line.trim());
    } catch {
      continue;
    }
    const answer = verifyLine.safeParse(parsed);
    if (!answer.success) continue;
    if (answer.data.success) return { signedIn: true, email: answer.data.userData?.userPrincipalName ?? null };
    const reason = answer.data.message ?? 'not signed in';
    return { signedIn: false, down: SIGNED_IN_BUT.test(reason), reason };
  }
  return null;
}

/** Microsoft's codes for a tenant that lets no user consent to the app, or asks an admin to approve it. */
const CONSENT = /AADSTS(?:65001|90094|90095)\b|admin approval|not consented/i;
const REASON_CAP = 300;
const npxFailed = (app: MicrosoftApp) => `npx could not start the ${APP_NAMES[app]} server`;

/** A line of output with the paths on this machine taken out and the trace ids cut, capped. */
function shown(line: string): string {
  const cut = maskSecrets(line)
    .replace(/\s*Trace ID:.*$/, '')
    .replace(/'(?:~|\/)[^']*'/g, "'[path]'")
    .replace(/(?:~|\/(?:Users|home|private|var|tmp|opt|Library|Volumes))\/[^\s'"()]*/g, '[path]')
    .replace(/\b[A-Za-z]:\\[^\s'"()]*/g, '[path]');
  return cut.length > REASON_CAP ? `${cut.slice(0, REASON_CAP)}…` : cut;
}

/**
 * What a failed `--login` reads as. Microsoft refusing the sign-in is `auth`, with the admin's part when it is consent;
 * `npx` failing to start the server, or the server failing to save the sign-in, is `down`.
 */
export function loginFailure(app: MicrosoftApp, stderr: string): { down: boolean; detail: string } {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^npm (?:warn|notice)\b/i.test(line));
  const refused = lines.find((line) => /AADSTS\d+/.test(line));
  if (refused !== undefined) {
    const consent = CONSENT.test(refused)
      ? " Your tenant's admin must grant consent to the app; Connect works once they have."
      : '';
    return { down: false, detail: `Microsoft refused the sign-in: ${shown(refused)}${consent}` };
  }
  const unsaved = lines.find((line) => /^Signed in as .*, but /.test(line));
  if (unsaved !== undefined) {
    return {
      down: true,
      detail: `The ${APP_NAMES[app]} server signed in but could not save the sign-in: ${shown(unsaved)}`,
    };
  }
  const npm = lines.find((line) => /^npm (?:error|ERR!)/i.test(line));
  if (npm !== undefined) return { down: true, detail: `${npxFailed(app)}: ${shown(npm)}` };
  const said = lines.at(-1);
  if (said === undefined) return { down: true, detail: npxFailed(app) };
  return { down: false, detail: `${APP_NAMES[app]} sign-in did not finish: ${shown(said)}` };
}
