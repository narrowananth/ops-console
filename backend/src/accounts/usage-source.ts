import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { UsageError } from '@ops-console/shared';
import { type AccountRun, accountEnv } from '../claude-cli/claude-cli';
import { maskSecrets } from '../secrets/secret-values';

export const USAGE_SOURCE = Symbol('USAGE_SOURCE');

/** One usage window: percent used (0 to 100) and when it resets. */
type UsageWindow = { pct: number; resetsAt: string | null };

type SdkWindow = { utilization: number | null; resets_at: string | null } | null | undefined;

/**
 * The windows of a full read. A window with no reset time has not started: nothing was used since it last reset, as
 * claude.ai's "starts with your first message" says. It reads 0%, so a limit stored before a reset does not linger.
 */
export function readingOf(limits: { five_hour?: SdkWindow; seven_day?: SdkWindow }): Omit<UsageReading, 'email'> {
  const windowOf = (window: SdkWindow): UsageWindow =>
    window?.resets_at
      ? { pct: window.utilization ?? 0, resetsAt: new Date(window.resets_at).toISOString() }
      : { pct: 0, resetsAt: null };
  return { fiveHour: windowOf(limits.five_hour), weekly: windowOf(limits.seven_day) };
}

/** `email` is the account Claude Code answered as, which can differ from the one the folder was added for. */
export type UsageReading = { email?: string; fiveHour: UsageWindow | null; weekly: UsageWindow | null };

/** Reads an account's current usage. Tests replace it with a scripted fake. */
export interface UsageSource {
  /** `null` when the account has no plan limits (signed out, API key). Throws when Claude does not answer. */
  read(configDir: string, account?: AccountRun): Promise<UsageReading | null>;
}

/** How long a read waits when the account sets no Check timeout. */
export const USAGE_TIMEOUT_MS = 20_000;

/**
 * Claude Code's failure text when the saved sign-in no longer works: a 401, "unauthorized", "not logged in", a
 * `/login` hint, or a token, session or credential named as expired, revoked or invalid. A bare "expired" is not
 * enough: a TLS or proxy failure says "certificate has expired" and needs no sign-in.
 */
const AUTH_FAILURE = new RegExp(
  [
    String.raw`\b401\b`,
    String.raw`\bunauthori[sz]ed\b`,
    String.raw`\bnot (?:logged|signed) in\b`,
    String.raw`/login\b`,
    String.raw`\binvalid (?:api key|token|credentials?)\b`,
    String.raw`\b(?:oauth|token|session|credentials?|login|sign-?in)\b.{0,40}\b(?:expired|revoked|invalid)\b`,
  ].join('|'),
  'i',
);

/** Why a read failed, as the Accounts page shows it: the first line of the failure, and whether signing in again fixes it. */
export function usageFailure(error: unknown): UsageError {
  const text = error instanceof Error ? error.message : String(error);
  const message = maskSecrets(text).split('\n')[0]?.trim().slice(0, 200) || 'Claude Code did not answer';
  return { message, reason: AUTH_FAILURE.test(text) ? 'auth' : 'other' };
}

/**
 * The `/usage` numbers, asked of a Claude Code process under the account's config dir through the SDK's usage
 * request. The process starts with a prompt that never arrives, so nothing reaches the model and no quota is spent,
 * and the console never touches the account's token: Claude Code reads it and makes the request itself.
 */
export class SdkUsageSource implements UsageSource {
  async read(configDir: string, account: AccountRun = {}): Promise<UsageReading | null> {
    const timeoutMs = account.timeoutMs ?? USAGE_TIMEOUT_MS;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, timeoutMs);
    const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
      await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
    })();
    const probe = query({
      prompt: idle,
      options: {
        abortController: abort,
        env: accountEnv(configDir, account.env ?? {}),
        persistSession: false,
        settingSources: [],
        settings: { disableAllHooks: true },
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        stderr: () => {},
      },
    });
    try {
      const { account } = await probe.initializationResult();
      const usage = await probe.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      if (!usage.rate_limits_available || !usage.rate_limits) return null;
      return { email: account?.email, ...readingOf(usage.rate_limits) };
    } catch (error) {
      if (timedOut) throw new Error(`Claude Code did not answer within ${timeoutMs / 1000} s`);
      throw error;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
