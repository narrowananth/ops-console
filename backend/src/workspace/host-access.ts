import { ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';

/**
 * How an adapter reaches one server as one account. A CLI adapter adds `env` to its process (a token the CLI reads);
 * an HTTPS adapter sends `token()` with each request.
 */
export type HostAccess = {
  /** The self-hosted server's hostname; null for the host's public server. */
  server: string | null;
  env(): Promise<Record<string, string>>;
  /** The account's token; null where the CLI's own sign-in is used. */
  token(): Promise<string | null>;
};

/**
 * The variables a run in a Repo gets so its host CLI (`gh`, `glab`) works as the Repo's Git host account; none for a
 * Repo on the default sign-in. Provided by the Git host accounts, read by the agent drivers.
 */
export const RUN_HOST_ENV = Symbol('RUN_HOST_ENV');
export type RunHostEnv = { forRepo(repoId: string): Promise<Record<string, string>> };

/** The host's public server through the CLI's own sign-in. */
export const DEFAULT_ACCESS: HostAccess = { server: null, env: async () => ({}), token: async () => null };

/** Thrown by a write the Repo's host does not offer. */
export function unsupportedByHost(what: string): ApiError {
  return new ApiError(409, ErrorCode.UnsupportedByHost, `This Git host does not ${what}`);
}

export function headMoved(): ApiError {
  return new ApiError(
    409,
    ErrorCode.HeadMoved,
    'The pull request moved on to a newer commit since you read it. Read the new commits first.',
  );
}

/** One host's HTTP status, read from what its CLI printed on failure. */
export function statusIn(stderr: unknown): number | null {
  if (typeof stderr !== 'string') return null;
  const match = /\b(?:HTTP|status(?: code)?)[: ]+(\d{3})\b/i.exec(stderr) ?? /\b(4\d\d|5\d\d)\b/.exec(stderr);
  return match?.[1] ? Number(match[1]) : null;
}

/** A map kept for a while: the merge methods and labels a repository allows change rarely. */
export class Kept<T> {
  private readonly values = new Map<string, { at: number; value: Promise<T> }>();
  constructor(private readonly ttlMs: number) {}

  get(key: string, read: () => Promise<T>): Promise<T> {
    const hit = this.values.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    const value = read();
    this.values.set(key, { at: Date.now(), value });
    value.catch(() => this.values.delete(key));
    return value;
  }
}
