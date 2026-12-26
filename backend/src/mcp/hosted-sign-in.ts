import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  auth,
  discoverOAuthServerInfo,
  type OAuthClientProvider,
  refreshAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  InvalidClientError,
  InvalidGrantError,
  UnauthorizedClientError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import {
  OAuthClientInformationFullSchema,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  OAuthMetadataSchema,
  type OAuthTokens,
  OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { checkResourceAllowed } from '@modelcontextprotocol/sdk/shared/auth-utils.js';
import { ErrorCode } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { HostedAuthError, HostedUnreachable, reasonOf } from '../connectors/hosted-mcp';
import type { Keychain } from '../keychain/keychain';
import { holdsReference, storedText } from '../secrets/secret-references';

/** A sign-in the operator leaves open this long ends. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** An access token this close to its end is refreshed before it is handed out. */
const EARLY_MS = 60_000;

const itemSchema = z.object({
  client: OAuthClientInformationFullSchema.optional(),
  tokens: OAuthTokensSchema.optional(),
  /** When `tokens` arrived, in ms since the epoch: `expires_in` counts from then. */
  obtained_at: z.number().optional(),
  /** Where the sign-in was made, kept so a refresh goes there and nowhere a later discovery might point. */
  server: z.object({ issuer: z.string(), metadata: OAuthMetadataSchema, resource: z.string().optional() }).optional(),
  /** The server the sign-in was made for: its tokens go to that address and no other. */
  url: z.string().optional(),
});
type Item = z.infer<typeof itemSchema>;

function parseItem(raw: string | null): Item {
  if (raw === null) return {};
  try {
    return itemSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * The server will not let the console register a client of its own: it keeps Claude Code's per-account sign-in.
 * `lasting` is false when the server only gave no way to tell, so the refusal is not kept for the next Connect.
 */
export class RegistrationRefused extends Error {
  constructor(
    message: string,
    readonly lasting = true,
  ) {
    super(message);
  }
}

/** A registration answer that turns the console's client away for good; any other failure is worth a retry. */
const REFUSING = new Set(['invalid_client_metadata', 'unapproved_software_statement', 'invalid_redirect_uri']);
/** A callback `error` that says the server will not take the console's client. */
const REFUSED_AT_CALLBACK = new Set(['unauthorized_client', 'invalid_client']);

/** A sign-in page the browser may open: https anywhere, or http on this machine. */
export function openable(page: string): boolean {
  try {
    const url = new URL(page);
    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

/** Two addresses of one server, with or without the closing slash. */
const sameAddress = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** Only the operator names a Secret reference: one in a server's answer would have the console read a secret for it. */
const REFERENCE_SENT = 'answered with a 1Password reference, so its sign-in was not stored';

function refuseReferences(label: string, answer: unknown): void {
  if (holdsReference(answer)) throw new ApiError(502, ErrorCode.UpstreamFailed, `${label} ${REFERENCE_SENT}`);
}

/** The sign-in item in the Keychain, read and written at the moment of use. */
class Store {
  constructor(
    private readonly keychain: Keychain,
    private readonly key: string,
    private readonly label: string,
  ) {}

  async read(): Promise<Item> {
    return parseItem(await this.keychain.get(this.key));
  }

  async write(change: Partial<Item>): Promise<void> {
    refuseReferences(this.label, change);
    const kept = parseItem(await storedText(this.keychain, this.key));
    await this.keychain.set(this.key, JSON.stringify({ ...kept, ...change }));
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
    private readonly url?: string,
    preset?: OAuthClientInformationMixed,
  ) {
    this.client = preset;
  }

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
    await this.store.write({
      tokens,
      obtained_at: Date.now(),
      ...(this.url === undefined ? {} : { url: this.url }),
      ...(client?.success ? { client: client.data } : {}),
    });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) throw new HostedAuthError(`${this.label} needs signing in again`);
    if (!openable(url.toString())) {
      throw new ApiError(409, ErrorCode.InvalidState, `${this.label} sent a sign-in page that is not https`);
    }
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
 * One Daemon sign-in to a hosted MCP server, kept in one Keychain item (ADR 0004): the client the console registered,
 * its tokens and the address they belong to. The sign-in runs the MCP SDK's OAuth client to a loopback page on this machine
 * that lives for one callback (ADR 0003). The daemon is the only writer of the item: every refresh goes through
 * `accessToken`, one at a time, so a refresh token the server rotates is never spent twice.
 */
export class KeychainSignIn {
  private readonly store: Store;
  private refreshing: Promise<string> | null = null;

  /** `serverUrl` is where a sign-in goes when `signIn` names none; tokens always go where the item says. */
  constructor(
    keychain: Keychain,
    key: string,
    private readonly serverUrl: string | null,
    private readonly options: { label: string; scope?: string; timeoutMs?: number },
  ) {
    this.store = new Store(keychain, key, options.label);
  }

  async signedIn(): Promise<boolean> {
    return (await this.store.read()).tokens !== undefined;
  }

  /** The address the sign-in was made for; `null` with none held. */
  async url(): Promise<string | null> {
    const item = await this.store.read();
    return item.tokens === undefined ? null : (item.url ?? this.serverUrl);
  }

  /** Whether the sign-in held was made for `url`: its tokens go nowhere else. */
  async boundTo(url: string): Promise<boolean> {
    const held = await this.url();
    return held !== null && sameAddress(held, url);
  }

  /** The client the MCP SDK reads with and refreshes the token through: it never opens a browser. */
  provider(): OAuthClientProvider {
    return new Provider(this.store, this.options.label, this.options.scope, null, this.serverUrl ?? undefined);
  }

  /** Deletes the item: the console no longer holds a sign-in for this server. */
  forget(): Promise<void> {
    return this.store.delete();
  }

  /**
   * An access token the server should take now. `refused` is one the server just answered 401 to: unless the item
   * already holds another, it is refreshed. Throws `HostedAuthError` when there is no sign-in or the server refuses to
   * refresh it, `HostedUnreachable` when the server or its token service does not answer or fails.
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

  /** The refresh, done here and not through `auth`, which reads a failing token service as a sign-in to make again. */
  private async refresh(): Promise<string> {
    const { label } = this.options;
    const item = await this.store.read();
    const url = item.url ?? this.serverUrl;
    const refreshToken = item.tokens?.refresh_token;
    const server = item.server;
    if (!url || !item.client || !refreshToken || !server) throw new HostedAuthError(`${label} needs signing in again`);
    let tokens: OAuthTokens;
    try {
      tokens = await refreshAuthorization(server.issuer, {
        metadata: server.metadata,
        clientInformation: item.client,
        refreshToken,
        ...(server.resource ? { resource: new URL(server.resource) } : {}),
      });
    } catch (error) {
      // Only the server's own word that the grant or the client is no good ends the sign-in.
      if (
        error instanceof InvalidGrantError ||
        error instanceof InvalidClientError ||
        error instanceof UnauthorizedClientError
      ) {
        throw new HostedAuthError(`${label} refused the sign-in`);
      }
      throw new HostedUnreachable(error instanceof TypeError ? reasonOf(error) : 'its token service failed');
    }
    if (holdsReference(tokens)) throw new HostedAuthError(`${label} ${REFERENCE_SENT}`);
    await this.store.write({ tokens, obtained_at: Date.now() });
    return tokens.access_token;
  }

  /**
   * Registers a client, opens the server's sign-in through `onUrl`, and ends with the tokens in the Keychain, bound to
   * `url`, when the operator finishes. Rejects with `RegistrationRefused` only when the server said for sure that it
   * will not take the console's client (no registration endpoint, refused client metadata, an unauthorized client at
   * the callback); nothing is stored then. A server that fails or does not answer rejects with an error worth a retry,
   * as do a decline, a timeout (`invalid_state`) and an abort on `signal`.
   */
  async signIn(signal: AbortSignal, onUrl: (url: string) => void, url: string | null = this.serverUrl): Promise<void> {
    const { label, scope } = this.options;
    if (url === null) throw new Error(`${label} has no address to sign in to`);
    const state = base64url(randomBytes(16));
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    let timer: NodeJS.Timeout | undefined;
    let stop = () => {};
    const failed = (reason: string) => new ApiError(502, ErrorCode.UpstreamFailed, `${label} ${reason}`);
    try {
      let done = false;
      const code = new Promise<string>((resolve, reject) => {
        server.on('request', (request, response) => {
          const page = URL.parse(request.url ?? '/', redirect);
          const reply = (status: number, message: string) => {
            response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
            response.end(PAGE(message));
          };
          // The browser also asks for an icon; only the server's redirect carries the state.
          if (done || page?.pathname !== '/callback' || page.searchParams.get('state') !== state) {
            return reply(404, 'Not a sign-in for Ops Console.');
          }
          done = true;
          const given = page.searchParams.get('code');
          const error = page.searchParams.get('error');
          if (error !== null || given === null) {
            reply(400, `${label} did not sign you in. You can close this tab.`);
            if (error !== null && REFUSED_AT_CALLBACK.has(error)) {
              return reject(
                new RegistrationRefused(`${label} turned Ops Console's sign-in away: it signs in per Claude account`),
              );
            }
            const why = error === null || error === 'access_denied' ? '' : ` (${error.slice(0, 60)})`;
            return reject(new ApiError(409, ErrorCode.InvalidState, `${label} did not sign you in${why}`));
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
      const { client, server: authServer } = await this.register(url, redirect, signal);
      const provider = new Provider(this.store, label, scope, { redirect, state, onUrl }, url, client);
      const started = await auth(provider, { serverUrl: url, ...(scope ? { scope } : {}) }).catch((error: unknown) => {
        if (signal.aborted) throw signal.reason ?? error;
        if (error instanceof ApiError) throw error;
        if (error instanceof TypeError) throw new HostedUnreachable(reasonOf(error));
        throw failed('did not start the sign-in');
      });
      if (started !== 'REDIRECT') throw new ApiError(409, ErrorCode.InvalidState, `${label} did not ask for a sign-in`);
      const finished = await auth(provider, {
        serverUrl: url,
        authorizationCode: await code,
        ...(scope ? { scope } : {}),
      });
      if (finished !== 'AUTHORIZED')
        throw new ApiError(409, ErrorCode.InvalidState, `${label} did not accept the sign-in`);
      await this.store.write({ server: authServer });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      server.close();
      server.closeAllConnections();
    }
  }

  /**
   * Dynamic client registration, done here so only a definite answer reads as a refusal: a 401, a 403 or a refused
   * client metadata. A 5xx, a 429, a 404 or no answer is worth a retry.
   */
  private async register(
    url: string,
    redirect: string,
    signal: AbortSignal,
  ): Promise<{ client: OAuthClientInformationMixed; server: NonNullable<Item['server']> }> {
    const { label, scope } = this.options;
    const refused = () =>
      new RegistrationRefused(`${label} does not let Ops Console register: it signs in per Claude account`);
    let found: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
    try {
      found = await discoverOAuthServerInfo(url);
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      throw error instanceof TypeError
        ? new HostedUnreachable(reasonOf(error))
        : new ApiError(502, ErrorCode.UpstreamFailed, `${label} did not answer its sign-in metadata`);
    }
    const parsed = OAuthMetadataSchema.safeParse(found.authorizationServerMetadata);
    // No metadata says nothing for sure: Claude Code may still sign in, and the next Connect asks again.
    if (!parsed.success) {
      throw new RegistrationRefused(`${label} publishes no sign-in metadata Ops Console can use`, false);
    }
    const metadata = parsed.data;
    const resource = found.resourceMetadata?.resource;
    // A token for another resource would be sent to this address: such a sign-in is not made.
    if (resource !== undefined && !checkResourceAllowed({ requestedResource: url, configuredResource: resource })) {
      throw new ApiError(409, ErrorCode.InvalidState, `${label} names a resource other than ${url}`);
    }
    const server = {
      issuer: String(found.authorizationServerUrl),
      metadata,
      ...(resource === undefined ? {} : { resource }),
    };
    if (!metadata.registration_endpoint) throw refused();
    const asked = scope ?? found.resourceMetadata?.scopes_supported?.join(' ');
    let answer: Response;
    try {
      answer = await fetch(metadata.registration_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Ops Console',
          redirect_uris: [redirect],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          ...(asked ? { scope: asked } : {}),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      throw new HostedUnreachable(reasonOf(error));
    }
    const body: unknown = await answer.json().catch(() => null);
    if (answer.ok) {
      const client = OAuthClientInformationFullSchema.safeParse(body);
      if (client.success) {
        refuseReferences(label, { client: client.data, server });
        return { client: client.data, server };
      }
      throw new ApiError(502, ErrorCode.UpstreamFailed, `${label} answered the registration in a form it cannot read`);
    }
    const code = z.object({ error: z.string() }).safeParse(body);
    if (answer.status === 401 || answer.status === 403 || (code.success && REFUSING.has(code.data.error))) {
      throw refused();
    }
    throw new ApiError(502, ErrorCode.UpstreamFailed, `${label} could not register Ops Console: HTTP ${answer.status}`);
  }
}
