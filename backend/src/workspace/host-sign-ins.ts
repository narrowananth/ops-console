import { ErrorCode, GitHost } from '@ops-console/shared';
import { z } from 'zod';
import { LOGIN_TIMEOUT_MS } from '../claude-cli/claude-cli';
import { ApiError } from '../common/errors';
import { execProgram } from '../common/platform';
import { type SignInPrompt, watchPrompt } from '../connectors/connector-tools';
import { hostRequest } from './host-http';

export const HOST_SIGN_INS = Symbol('HOST_SIGN_INS');

/** The hosts a Git host account signs in to. */
export type AccountHost = GitHost.Github | GitHost.Gitlab | GitHost.AzureDevops | GitHost.Forgejo;

/**
 * Who a Git host account is on its server: a pasted token checked over HTTPS, or the host CLI's own sign-in. Tests
 * replace it with a fake. `server` is a hostname such as `github.com` or `git.example.com`.
 */
export interface HostSignIns {
  /** Who `token` signs in as; null when the server refuses it. Throws `upstream_failed` when the server cannot be reached. */
  tokenUser(host: AccountHost, server: string, token: string): Promise<string | null>;
  /** Who the host's CLI is signed in as on the server; null when it is signed out. */
  cliUser(host: AccountHost, server: string): Promise<string | null>;
  /** The CLI's browser sign-in; ends when the operator finishes, or on `signal`. */
  cliLogin(
    host: AccountHost,
    server: string,
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void>;
  /** The token of the CLI's sign-in as `login`, for a CLI that keeps one per account; null otherwise. */
  cliToken(host: AccountHost, server: string, login: string): Promise<string | null>;
}

const isPublic = (host: AccountHost, server: string) =>
  (host === GitHost.Github && server === 'github.com') || (host === GitHost.AzureDevops && server === 'dev.azure.com');

/** `gh`, `glab` and `az` as the operator installed them, and each server's own API for a token. */
export class CliHostSignIns implements HostSignIns {
  constructor(private readonly bins = { gh: 'gh', glab: 'glab', az: 'az' }) {}

  async tokenUser(host: AccountHost, server: string, token: string): Promise<string | null> {
    try {
      if (host === GitHost.Github) {
        const base = isPublic(host, server) ? 'https://api.github.com' : `https://${server}/api/v3`;
        const user = z
          .object({ login: z.string() })
          .parse(await hostRequest(base, 'user', `Bearer ${token}`, 'GET /user'));
        return user.login;
      }
      if (host === GitHost.Gitlab) {
        const user = z
          .object({ username: z.string() })
          .parse(await hostRequest(`https://${server}/api/v4`, 'user', `Bearer ${token}`, 'GET /user'));
        return user.username;
      }
      if (host === GitHost.Forgejo) {
        const user = z
          .object({ login: z.string() })
          .parse(await hostRequest(`https://${server}/api/v1`, 'user', `token ${token}`, 'GET /user'));
        return user.login;
      }
      const basic = `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
      if (isPublic(host, server)) {
        const me = z
          .object({ emailAddress: z.string().nullish(), displayName: z.string().nullish() })
          .parse(
            await hostRequest(
              'https://app.vssps.visualstudio.com',
              '_apis/profile/profiles/me?api-version=7.1',
              basic,
              'GET profile',
            ),
          );
        return me.emailAddress ?? me.displayName ?? null;
      }
      const data = z
        .object({ authenticatedUser: z.object({ providerDisplayName: z.string() }) })
        .parse(await hostRequest(`https://${server}`, '_apis/connectionData', basic, 'GET connectionData'));
      return data.authenticatedUser.providerDisplayName;
    } catch (error) {
      if (error instanceof z.ZodError) return null;
      // A refused token reads as no user; a server that cannot be reached is an error.
      if (error instanceof ApiError && /refused|found nothing/.test(error.message)) return null;
      throw error;
    }
  }

  async cliUser(host: AccountHost, server: string): Promise<string | null> {
    try {
      if (host === GitHost.Github) {
        const { stdout } = await execProgram(this.bins.gh, ['api', '--hostname', server, 'user', '--jq', '.login'], {
          timeout: 30_000,
        });
        return stdout.trim() || null;
      }
      if (host === GitHost.Gitlab) {
        const { stdout } = await execProgram(this.bins.glab, ['api', 'user', '--hostname', server], {
          timeout: 30_000,
        });
        const user = z.object({ username: z.string() }).safeParse(JSON.parse(stdout));
        return user.success ? user.data.username : null;
      }
      if (host === GitHost.AzureDevops) {
        const { stdout } = await execProgram(this.bins.az, ['account', 'show', '--query', 'user.name', '-o', 'tsv'], {
          timeout: 30_000,
        });
        return stdout.trim() || null;
      }
      return null;
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw new ApiError(502, ErrorCode.UpstreamFailed, `the ${host} CLI could not be run`);
    }
  }

  async cliLogin(
    host: AccountHost,
    server: string,
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
  ): Promise<void> {
    const [bin, args] =
      host === GitHost.Github
        ? [
            this.bins.gh,
            [
              'auth',
              'login',
              '--web',
              '--hostname',
              server,
              '--git-protocol',
              'https',
              '--skip-ssh-key',
              '--clipboard',
            ],
          ]
        : host === GitHost.Gitlab
          ? [this.bins.glab, ['auth', 'login', '--hostname', server, '--web', '--git-protocol', 'https']]
          : host === GitHost.AzureDevops
            ? [this.bins.az, ['login', '--use-device-code', '--allow-no-subscriptions']]
            : [null, []];
    if (bin === null) throw new ApiError(409, ErrorCode.InvalidState, 'Forgejo has no CLI sign-in; paste a token');
    try {
      const pending = execProgram(bin, args, { maxBuffer: 10 * 1024 * 1024, signal, timeout: LOGIN_TIMEOUT_MS });
      pending.child.stdin?.end();
      watchPrompt(pending.child, onPrompt);
      await pending;
    } catch {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${bin} login\` did not finish`);
    }
  }

  async cliToken(host: AccountHost, server: string, login: string): Promise<string | null> {
    if (host !== GitHost.Github) return null;
    try {
      const { stdout } = await execProgram(this.bins.gh, ['auth', 'token', '--hostname', server, '--user', login], {
        timeout: 30_000,
      });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }
}
