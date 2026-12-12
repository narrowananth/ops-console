import { execFile } from 'node:child_process';
import { ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { LOGIN_TIMEOUT_MS } from '../claude-cli/claude-cli';
import { ApiError } from '../common/errors';
import type { SignInPrompt } from './connector-tools';

export const MICROSOFT_365 = Symbol('MICROSOFT_365');

/** The server's own sign-in as `--verify-login` reads it. */
export type Microsoft365SignIn = { signedIn: true; email: string | null } | { signedIn: false; reason: string };

/** Softeria's server run as a command: its device code sign-in, its check and its sign-out. Tests run a scripted fake. */
export interface Microsoft365Cli {
  /**
   * `--login`: ends when the operator finishes at Microsoft, on `signal`, or after 5 minutes. `onPrompt` gets the code
   * and the link each time the output names a new one. Throws with Microsoft's reason when the sign-in is refused.
   */
  login(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void>;
  /** `--verify-login`. Throws when the command cannot run. */
  verify(): Promise<Microsoft365SignIn>;
  /** `--logout`: clears the server's saved sign-in. Throws when it fails. */
  logout(): Promise<void>;
}

const PACKAGE = ['-y', '@softeria/ms-365-mcp-server', '--org-mode'];
/** `npx` may install the package first. */
const COMMAND_TIMEOUT_MS = 120_000;

/** The real one: `npx -y @softeria/ms-365-mcp-server --org-mode <flag>`; `command` and `args` replace `npx` in tests. */
export class NpxMicrosoft365 implements Microsoft365Cli {
  constructor(
    private readonly options: { command?: string; args?: string[]; env?: Record<string, string>; signInMs?: number } = {},
  ) {}

  async login(signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void): Promise<void> {
    const signInMs = this.options.signInMs ?? LOGIN_TIMEOUT_MS;
    const { code, output, timedOut } = await this.run('--login', { signal, timeoutMs: signInMs, onPrompt });
    if (signal.aborted) throw signal.reason ?? new Error('aborted');
    if (timedOut) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Microsoft 365 sign-in did not finish within 5 minutes');
    }
    if (code !== 0) throw new ApiError(409, ErrorCode.InvalidState, refusedSignIn(output.stderr));
  }

  async verify(): Promise<Microsoft365SignIn> {
    const { code, output } = await this.run('--verify-login');
    const verified = code === 0 ? verifiedSignIn(output.stdout) : null;
    if (verified === null) throw new ApiError(502, ErrorCode.UpstreamFailed, '`ms-365-mcp-server --verify-login` failed');
    return verified;
  }

  async logout(): Promise<void> {
    const { code } = await this.run('--logout');
    if (code !== 0) throw new ApiError(502, ErrorCode.UpstreamFailed, '`ms-365-mcp-server --logout` failed');
  }

  /** Runs the command to its end; a non-zero exit is the caller's to read, not a throw. */
  private run(
    flag: string,
    options: { signal?: AbortSignal; timeoutMs?: number; onPrompt?: (prompt: SignInPrompt) => void } = {},
  ): Promise<{ code: number | null; output: { stdout: string; stderr: string }; timedOut: boolean }> {
    const { command = 'npx', args = [], env = {} } = this.options;
    return new Promise((resolve) => {
      const child = execFile(
        command,
        [...args, ...PACKAGE, flag],
        {
          env: { ...process.env, ...env },
          maxBuffer: 10 * 1024 * 1024,
          timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
          ...(options.signal ? { signal: options.signal } : {}),
        },
        (error, stdout, stderr) => {
          const failed = error as (Error & { code?: unknown; killed?: boolean }) | null;
          resolve({
            code: failed === null ? 0 : typeof failed.code === 'number' ? failed.code : null,
            output: { stdout: String(stdout), stderr: String(stderr) },
            timedOut: failed?.killed === true && !options.signal?.aborted,
          });
        },
      );
      child.stdin?.end();
      const onPrompt = options.onPrompt;
      if (!onPrompt) return;
      let seen = '';
      let last: SignInPrompt = { code: null, url: null };
      const read = (chunk: unknown) => {
        seen += String(chunk);
        const prompt = deviceSignInPrompt(seen);
        if (prompt.code === last.code && prompt.url === last.url) return;
        last = prompt;
        onPrompt(prompt);
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
    });
  }
}

/** A whole address: one cut off mid-output has no character after it yet. */
const ADDRESS = /https:\/\/[^\s"'<>()]+(?=[\s"'<>()])/g;
const DEVICE_PAGE = /devicelogin|\/device(?:\b|$)/i;
const MICROSOFT_HOST = /^https:\/\/(?:[\w-]+\.)*(?:microsoft\.com|microsoftonline\.com)(?:[/?#]|$)/i;
/** MSAL's "enter the code ABCD1234", or "code: ABCD1234". */
const NAMED_CODE = /\bcode\b[\s:(]*([A-Z0-9]{6,12})\b/i;
/** Once the link is found, a run of capitals that holds both letters and digits. */
const BARE_CODE = /\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{8,12}\b/;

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
    named !== undefined && /^[A-Z0-9]+$/.test(named) ? named : url === null ? null : (BARE_CODE.exec(text)?.[0] ?? null);
  return { code, url };
}

const verifyLine = z.looseObject({
  success: z.boolean(),
  message: z.string().optional(),
  userData: z.looseObject({ userPrincipalName: z.string().optional() }).optional(),
});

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
    return answer.data.success
      ? { signedIn: true, email: answer.data.userData?.userPrincipalName ?? null }
      : { signedIn: false, reason: answer.data.message ?? 'not signed in' };
  }
  return null;
}

/** Microsoft's codes for a tenant that lets no user consent to the app, or asks an admin to approve it. */
const CONSENT = /AADSTS(?:65001|90094|90095)\b|admin approval|not consented/i;
const REASON_CAP = 300;

/** What a refused `--login` reads as: Microsoft's reason from stderr, and the admin's part when it is consent. */
export function refusedSignIn(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^npm (?:warn|notice|WARN)\b/i.test(line));
  const said = lines.find((line) => /AADSTS\d+/.test(line)) ?? lines.at(-1);
  if (said === undefined) return 'Microsoft 365 sign-in did not finish';
  // The trace ids and time help no one reading the pane.
  const trimmed = said.replace(/\s*Trace ID:.*$/, '');
  const reason = trimmed.length > REASON_CAP ? `${trimmed.slice(0, REASON_CAP)}…` : trimmed;
  const consent = CONSENT.test(said) ? " Your tenant's admin must grant consent to the app; Connect works once they have." : '';
  return `Microsoft refused the sign-in: ${reason}${consent}`;
}
