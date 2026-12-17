import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  type PendingSignIn,
  type ProviderTokens,
  SignInCancelledError,
  type SignInEndpoints,
  SignInExpiredError,
} from './provider-sign-in';

/** Shared Google OAuth pieces for the Gemini and Antigravity sign-ins. */

export const BROWSER_TTL_MS = 5 * 60_000;
export const LINK_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** A Google request that failed: only the status and Google's short error code, never the body. */
export class GoogleRequestError extends Error {
  constructor(
    what: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`${what} failed (status ${status}${code ? `, ${code}` : ''})`);
  }
}

const SHORT_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/** `value` when it looks like an OAuth error code, so free text from outside never reaches a message. */
export function shortCode(value: string | null): string | null {
  return value !== null && SHORT_CODE.test(value) ? value : null;
}

const errorBodySchema = z.object({
  error: z.string().regex(SHORT_CODE),
  error_subtype: z.string().optional(),
  error_description: z.string().optional(),
});
export type GoogleErrorBody = z.infer<typeof errorBodySchema>;

export const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
});
export type TokenResponse = z.infer<typeof tokenResponseSchema>;

const userInfoSchema = z.object({ email: z.string().min(1), id: z.string().optional() });

export function endpoint(endpoints: SignInEndpoints | undefined, key: string, fallback: string): string {
  const value = endpoints?.[key];
  return typeof value === 'string' ? value : fallback;
}

export function port(endpoints: SignInEndpoints | undefined, fallback: number): number {
  const value = endpoints?.callbackPort;
  return typeof value === 'number' ? value : fallback;
}

export function pkcePair(bytes: number): { verifier: string; challenge: string } {
  const verifier = randomBytes(bytes).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function randomState(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

/** fetch with the 30 s request limit and the sign-in's own abort; a network failure names only the step. */
export async function googleFetch(
  what: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new Error(signal?.aborted ? `${what} stopped` : `${what} failed: no answer`);
  }
}

/** Reads a JSON answer into `schema`, or throws a `GoogleRequestError` from a failed one. */
export async function readJson<T>(what: string, response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new GoogleRequestError(what, response.status, errorBody(body)?.error ?? null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error(`${what} gave an answer the console cannot read`);
  return parsed.data;
}

export function errorBody(body: unknown): GoogleErrorBody | null {
  const parsed = errorBodySchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

/** POSTs an OAuth form to the token endpoint. */
export async function postTokenForm(
  what: string,
  tokenUrl: string,
  form: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ response: Response; body: unknown }> {
  const response = await googleFetch(
    what,
    tokenUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    },
    signal,
  );
  const body: unknown = await response.json().catch(() => null);
  return { response, body };
}

export function parseTokens(what: string, response: Response, body: unknown): TokenResponse {
  if (!response.ok) throw new GoogleRequestError(what, response.status, errorBody(body)?.error ?? null);
  const parsed = tokenResponseSchema.safeParse(body);
  if (!parsed.success) throw new Error(`${what} gave an answer the console cannot read`);
  return parsed.data;
}

export async function fetchUserInfo(
  userInfoUrl: string,
  accessToken: string,
  signal?: AbortSignal,
  headers: Record<string, string> = {},
): Promise<{ email: string; id: string | null }> {
  const response = await googleFetch(
    'Google account lookup',
    userInfoUrl,
    { headers: { ...headers, Authorization: `Bearer ${accessToken}` } },
    signal,
  );
  const info = await readJson('Google account lookup', response, userInfoSchema);
  return { email: info.email.trim().toLowerCase(), id: info.id ?? null };
}

export function expiresAt(seconds: number, from = Date.now()): string {
  return new Date(from + seconds * 1000).toISOString();
}

/**
 * One sign-in's lifetime: a `done` that settles once, a time limit, cancel, and the token work that runs at most
 * once. `close` frees whatever the sign-in holds (the loopback port) when it settles.
 */
export class SignInRun {
  readonly done: Promise<ProviderTokens>;
  readonly expiresAt: string;
  private readonly abort = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private settled = false;
  private working = false;
  private resolveDone: (tokens: ProviderTokens) => void = () => {};
  private rejectDone: (error: Error) => void = () => {};

  constructor(
    ttlMs: number,
    private readonly close: () => void = () => {},
  ) {
    this.done = new Promise<ProviderTokens>((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });
    // A sign-in nobody awaits must not end the process with an unhandled rejection.
    this.done.catch(() => {});
    this.expiresAt = new Date(Date.now() + ttlMs).toISOString();
    this.timer = setTimeout(() => this.fail(new SignInExpiredError('The sign-in waited too long')), ttlMs);
    this.timer.unref();
  }

  /** Runs the token work once; calls while it runs or after the sign-in settled are ignored. */
  complete(work: (signal: AbortSignal) => Promise<ProviderTokens>): void {
    if (this.settled || this.working) return;
    this.working = true;
    work(this.abort.signal).then(
      (tokens) => this.finish(() => this.resolveDone(tokens)),
      (error: unknown) => this.fail(error instanceof Error ? error : new Error('Sign-in failed')),
    );
  }

  fail(error: Error): void {
    this.finish(() => this.rejectDone(error));
  }

  cancel(): void {
    this.fail(new SignInCancelledError('The sign-in was cancelled'));
  }

  pending(url: string, paste: boolean, submit: (pasted: string) => void): PendingSignIn {
    return {
      url,
      code: null,
      paste,
      expiresAt: this.expiresAt,
      done: this.done,
      submit,
      cancel: () => this.cancel(),
    };
  }

  private finish(settle: () => void): void {
    if (this.settled) return;
    this.settled = true;
    clearTimeout(this.timer);
    this.abort.abort();
    this.close();
    settle();
  }
}
