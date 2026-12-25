import { type CursorCommand, cursorEnv, findCursorAgent } from '../../agent/drivers/cursor-cli';
import { spawnProgram } from '../../common/platform';
import { maskedStart } from '../../secrets/secret-values';
import { runnable } from '../account-settings';
import {
  type AccountCli,
  type PendingSignIn,
  type ProviderSignIn,
  type ProviderTokens,
  type SignInEndpoints,
  ToolMissingError,
} from './provider-sign-in';

/** `cursor-agent login` prints its page within this long, or the sign-in fails. */
const URL_WAIT_MS = 30_000;
/** How long the printed page stays good. */
const LOGIN_MS = 10 * 60_000;

/**
 * The account's own Program; else the CLI tests name by `endpoints.command` (and `endpoints.arg` before its own); else
 * `cursor-agent` on the PATH. A Program that is gone or does not run answers `tool_missing` with its path.
 */
async function cliOf(endpoints: SignInEndpoints | undefined, account: AccountCli = {}): Promise<CursorCommand | null> {
  if (account.program) {
    if (!(await runnable(account.program))) throw missingProgram(account.program);
    return { command: account.program, args: [] };
  }
  if (typeof endpoints?.command === 'string') {
    return { command: endpoints.command, args: typeof endpoints.arg === 'string' ? [endpoints.arg] : [] };
  }
  return findCursorAgent();
}

const missing = () => new ToolMissingError("Cursor's CLI, cursor-agent, is not installed on this machine");
const missingProgram = (program: string) =>
  new ToolMissingError(`the account's Program, ${program}, is not there or does not run`);

// biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's colour codes and hyperlink wrappers
const ANSI = /\u001b\[[0-9;]*[A-Za-z]|\u001b\]8;[^\u0007\u001b]*(\u0007|\u001b\\)/g;

/** A CLI that answers nothing this long is given up, unless the account sets its own Check timeout. */
const CLI_MS = 30_000;

/** The first whole address in what the CLI printed: one followed by a space or line end, its trailing stop left off. */
const addressIn = (text: string): string | null =>
  /https:\/\/\S+(?=\s)/.exec(text)?.[0].replace(/[.,;:)\]'"]+$/, '') ?? null;

/** What `cursor-agent <args>` printed, in the account's folder; rejects when it fails or runs past its wait. */
function runCli(cli: CursorCommand, args: string[], home: string, account: AccountCli = {}): Promise<string> {
  const waitMs = account.timeoutMs ?? CLI_MS;
  return new Promise((resolve, reject) => {
    const child = spawnProgram(cli.command, [...cli.args, ...args], {
      env: { ...process.env, ...cursorEnv(home, account.env) },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: waitMs,
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT' ? missing() : error));
    child.once('close', (code, signal) => {
      if (code === 0) return resolve(out.replace(ANSI, ''));
      if (signal === 'SIGTERM' && child.killed) {
        return reject(new Error(`cursor-agent ${args.join(' ')} did not answer within ${waitMs / 1000} s`));
      }
      reject(new Error(out.replace(ANSI, '').trim() || `exit ${code}`));
    });
  });
}

/** The account `cursor-agent status` names, as the console keeps a sign-in: its email; the CLI keeps the tokens. */
async function signedInAs(cli: CursorCommand, home: string, account: AccountCli): Promise<ProviderTokens> {
  const status = await runCli(cli, ['status'], home, account);
  const email = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(status)?.[0];
  if (!email) throw new Error(`cursor-agent status names no account: ${maskedStart(status.trim(), 200)}`);
  return {
    access_token: 'cursor-agent',
    refresh_token: null,
    expires_at: null,
    email,
    plan: null,
    account_id: null,
    extra: {},
  };
}

/**
 * A Cursor account: `cursor-agent login` in the account's own folder, its page printed rather than opened, so the
 * console opens it in this browser (browser) or shows it to open anywhere (link). Cursor's CLI keeps the sign-in in a
 * file in that folder (docs/specs/agents-and-accounts.md).
 */
export const CURSOR_SIGN_IN: ProviderSignIn = {
  modes: ['browser', 'link'],
  async start(_mode, options): Promise<PendingSignIn> {
    const account = options.account ?? {};
    const cli = await cliOf(options.endpoints, account);
    if (cli === null) throw missing();
    const home = options.home;
    if (home === undefined) throw new Error('a Cursor sign-in needs its account folder');
    const child = spawnProgram(cli.command, [...cli.args, 'login'], {
      env: { ...process.env, ...cursorEnv(home, account.env), NO_OPEN_BROWSER: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let printed = '';
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error('cursor-agent login printed no sign-in page'));
      }, URL_WAIT_MS);
      const read = (chunk: Buffer) => {
        printed = (printed + chunk.toString('utf8').replace(ANSI, '')).slice(-8000);
        const found = addressIn(printed);
        if (found) {
          clearTimeout(timer);
          resolve(found);
        }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(error.code === 'ENOENT' ? missing() : error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        reject(new Error(printed.trim() || `cursor-agent login ended (${code}) before it printed a page`));
      });
    });
    // The page stays good this long: past it the sign-in ends, as the others' do.
    const expiry = setTimeout(() => child.kill('SIGTERM'), LOGIN_MS);
    expiry.unref();
    const done = new Promise<ProviderTokens>((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) return reject(new Error('cursor-agent login ended'));
      child.once('close', (code) =>
        code === 0
          ? signedInAs(cli, home, account).then(resolve, reject)
          : reject(new Error(printed.trim() || `cursor-agent login ended (${code})`)),
      );
    });
    // A cancelled sign-in nobody awaits must not end the daemon.
    done.catch(() => {});
    return {
      url,
      code: null,
      paste: false,
      expiresAt: new Date(Date.now() + LOGIN_MS).toISOString(),
      done,
      submit: () => {},
      cancel: () => {
        clearTimeout(expiry);
        child.kill('SIGTERM');
      },
    };
  },
  async signOut(options) {
    const cli = await cliOf(options.endpoints, options.account).catch(() => null);
    if (cli !== null) await runCli(cli, ['logout'], options.home, options.account);
  },
};
