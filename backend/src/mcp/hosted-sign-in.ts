import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  OAuthClientInformationFullSchema,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthTokens,
  OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { HostedAuthError, HostedUnreachable, reasonOf } from '../connectors/hosted-mcp';
import type { Keychain } from '../keychain/keychain';

/** A sign-in the operator leaves open this long ends. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** An access token this close to its end is refreshed before it is handed out. */
const EARLY_MS = 60_000;

const itemSchema = z.object({
  client: OAuthClientInformationFullSchema.optional(),
  tokens: OAuthTokensSchema.optional(),
  /** When `tokens` arrived, in ms since the epoch: `expires_in` counts from then. */
  obtained_at: z.number().optional(),
});
type Item = z.infer<typeof itemSchema>;

/** The server will not let the console register a client of its own: it keeps Claude Code's per-account sign-in. */
export class RegistrationRefused extends Error {}

/** The sign-in item in the Keychain, read and written at the moment of use. */
class Store {
  constructor(
    private readonly keychain: Keychain,
    private readonly key: string,
  ) {}

  async read(): Promise<Item> {
    const raw = await this.keychain.get(this.key);
    if (raw === null) return {};
    try {
      return itemSchema.parse(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  async write(change: Partial<Item>): Promise<void> {
    await this.keychain.set(this.key, JSON.stringify({ ...(await this.read()), ...change }));
  }

  delete(): Promise<void> {
    return this.keychain.delete(this.key);
  }
}

type Interactive = { redirect: string; state: string; onUrl: (url: string) => void };

/**
 * The MCP SDK's view of the sign-in. A read provider has no redirect and fails with `HostedAuthError` where the SDK
 * would send the operator to a browser; a sign-in provider starts empty and hands the page to `onUrl`.
 */
class Provider implements OAuthClientProvider {
  private verifier = '';
  private client: OAuthClientInformationMixed | undefined;
  private tokensNow: OAuthTokens | undefined;

  constructor(
    private readonly store: Store,
    private readonly label: string,
    private readonly scope: string | undefined,
    private readonly interactive: Interactive | null,
  ) {}

  get redirectUrl(): string {
    return this.interactive?.redirect ?? 'http://127.0.0.1/callback';
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Ops Console',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.scope === undefined ? {} : { scope: this.scope }),
    };
  }

  state(): string {
    return this.interactive?.state ?? '';
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return this.interactive ? this.client : (await this.store.read()).client;
  }

  async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
    // Held until the tokens arrive: a sign-in that never finishes leaves nothing in the Keychain.
    this.client = client;
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return this.interactive ? this.tokensNow : (await this.store.read()).tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    this.tokensNow = tokens;
    const client = this.client ? OAuthClientInformationFullSchema.safeParse(this.client) : null;
    await this.store.write({ tokens, obtained_at: Date.now(), ...(client?.success ? { client: client.data } : {}) });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) throw new HostedAuthError(`${this.label} needs signing in again`);
    this.interactive.onUrl(url.toString());
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }
}

const PAGE = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Ops Console</title><body style="font:16px system-ui;margin:4em auto;max-width:28em"><p>${message}</p>`;

const base64url = (data: Buffer) => data.toString('base64url');

/**
 * One Daemon sign-in to a hosted MCP server, kept in one Keychain item (ADR 0004): the client the console registered
 * and its tokens. The sign-in runs the MCP SDK's OAuth client to a loopback page on this Mac that lives for one
 * callback (ADR 0003). The daemon is the only writer of the item: every refresh goes through `accessToken`, one at a
 * time, so a refresh token the server rotates is never spent twice.
 */
export class KeychainSignIn {
  private readonly store: Store;
  private refreshing: Promise<string> | null = null;

  constructor(
    keychain: Keychain,
    key: string,
    private readonly serverUrl: string,
    private readonly options: { label: string; scope?: string; timeoutMs?: number },
  ) {
    this.store = new Store(keychain, key);
  }

  async signedIn(): Promise<boolean> {
    return (await this.store.read()).tokens !== undefined;
  }

  /** The client the MCP SDK reads with and refreshes the token through: it never opens a browser. */
  provider(): OAuthClientProvider {
    return new Provider(this.store, this.options.label, this.options.scope, null);
  }

  /** Deletes the item: the console no longer holds a sign-in for this server. */
  forget(): Promise<void> {
    return this.store.delete();
  }

  /**
   * An access token the server should take now. `refused` is one the server just answered 401 to: unless the item
   * already holds another, it is refreshed. Throws `HostedAuthError` when there is no sign-in or the server will not
   * refresh it, `HostedUnreachable` when the server does not answer.
   */
  async accessToken(refused?: string): Promise<string> {
    const { tokens, obtained_at: obtained } = await this.store.read();
    if (tokens === undefined) throw new HostedAuthError(`${this.options.label} needs signing in`);
    const ends = tokens.expires_in === undefined || obtained === undefined ? null : obtained + tokens.expires_in * 1000;
    const fresh = tokens.access_token !== refused && (ends === null || ends - EARLY_MS > Date.now());
    if (fresh) return tokens.access_token;
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    try {
      // With a refresh token the SDK refreshes and saves; without one it asks for a browser, which the read provider refuses.
      await auth(this.provider(), {
        serverUrl: this.serverUrl,
        ...(this.options.scope ? { scope: this.options.scope } : {}),
      });
    } catch (error) {
      if (error instanceof HostedAuthError) throw error;
      if (error instanceof TypeError) throw new HostedUnreachable(reasonOf(error));
      throw new HostedAuthError(`${this.options.label} refused the sign-in`);
    }
    const tokens = (await this.store.read()).tokens;
    if (tokens === undefined) throw new HostedAuthError(`${this.options.label} needs signing in`);
    return tokens.access_token;
  }

  /**
   * Registers a client, opens the server's sign-in through `onUrl`, and ends with the tokens in the Keychain when the
   * operator finishes, or rejects: `RegistrationRefused` when the server will not register the console (nothing is
   * stored), `invalid_state` when the sign-in fails or times out, an abort on `signal`.
   */
  async signIn(signal: AbortSignal, onUrl: (url: string) => void): Promise<void> {
    const { label, scope } = this.options;
    const state = base64url(randomBytes(16));
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    let timer: NodeJS.Timeout | undefined;
    let stop = () => {};
    try {
      let done = false;
      const code = new Promise<string>((resolve, reject) => {
        server.on('request', (request, response) => {
          const url = new URL(request.url ?? '/', redirect);
          const reply = (status: number, message: string) => {
            response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
            response.end(PAGE(message));
          };
          // The browser also asks for an icon; only the server's redirect carries the state.
          if (done || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
            return reply(404, 'Not a sign-in for Ops Console.');
          }
          done = true;
          const given = url.searchParams.get('code');
          const error = url.searchParams.get('error');
          if (error !== null || given === null) {
            reply(400, `${label} did not sign you in. You can close this tab.`);
            // Any answer but the operator's own decline is the server turning the console's client away.
            if (error !== null && error !== 'access_denied') {
              return reject(
                new RegistrationRefused(`${label} turned Ops Console's sign-in away: it signs in per Claude account`),
              );
            }
            return reject(new ApiError(409, ErrorCode.InvalidState, `${label} did not sign you in`));
          }
          reply(200, 'Signed in. You can close this tab and go back to Ops Console.');
          resolve(given);
        });
        timer = setTimeout(
          () => reject(new ApiError(409, ErrorCode.InvalidState, `${label} sign-in did not finish within 5 minutes`)),
          this.options.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
        );
        stop = () => reject(signal.reason ?? new Error('aborted'));
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      });
      // A timeout or a decline while `auth` still runs is picked up by the await below, not left unhandled.
      code.catch(() => {});
      const provider = new Provider(this.store, label, scope, { redirect, state, onUrl });
      const started = await auth(provider, { serverUrl: this.serverUrl, ...(scope ? { scope } : {}) }).catch(
        (error: unknown) => {
          if (signal.aborted) throw signal.reason ?? error;
          // No answer at all is for the operator to retry; any other failure before the browser opens is the server
          // turning the console's client away: no registration endpoint, or a registration it refused.
          if (error instanceof TypeError) throw new HostedUnreachable(reasonOf(error));
          throw new RegistrationRefused(`${label} does not let Ops Console register: it signs in per Claude account`);
        },
      );
      if (started !== 'REDIRECT') throw new ApiError(409, ErrorCode.InvalidState, `${label} did not ask for a sign-in`);
      const finished = await auth(provider, {
        serverUrl: this.serverUrl,
        authorizationCode: await code,
        ...(scope ? { scope } : {}),
      });
      if (finished !== 'AUTHORIZED')
        throw new ApiError(409, ErrorCode.InvalidState, `${label} did not accept the sign-in`);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      server.close();
      server.closeAllConnections();
    }
  }
}
