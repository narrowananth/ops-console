import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { ConnectorId, ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import type { Keychain } from '../keychain/keychain';
import { KeychainSignIn, RegistrationRefused } from '../mcp/hosted-sign-in';

export const GRAFANA_AUTH = Symbol('GRAFANA_AUTH');

/** The console's own Grafana sign-in: the registered client and its tokens, one Keychain item (ADR 0004). */
export const LOKI_OAUTH_KEY = `connection:${ConnectorId.LokiLogs}_oauth`;

/** Read access only: the console and the agent never write to Grafana. */
const SCOPE = 'grafana:read grafana:query';

/** The daemon's Grafana sign-in. Tests point it at a stand-in for Grafana. */
export interface GrafanaAuth {
  /** Whether the Keychain holds a sign-in. */
  signedIn(): Promise<boolean>;
  /** The client the MCP SDK reads with and refreshes the token through: it never opens a browser. */
  provider(): OAuthClientProvider;
  /**
   * Registers a client, opens Grafana's sign-in through `onUrl`, and ends with the tokens in the Keychain when the
   * operator finishes, or rejects: `invalid_state` when it fails or times out, an abort on `signal`.
   */
  signIn(signal: AbortSignal, onUrl: (url: string) => void): Promise<void>;
}

/** Grafana's sign-in with the MCP SDK's OAuth client, to a loopback page on this machine that lives for one callback. */
export class LoopbackGrafanaAuth implements GrafanaAuth {
  private readonly signInOf: KeychainSignIn;

  constructor(keychain: Keychain, serverUrl: string, timeoutMs?: number) {
    this.signInOf = new KeychainSignIn(keychain, LOKI_OAUTH_KEY, serverUrl, {
      label: 'Grafana',
      scope: SCOPE,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  }

  signedIn(): Promise<boolean> {
    return this.signInOf.signedIn();
  }

  provider(): OAuthClientProvider {
    return this.signInOf.provider();
  }

  async signIn(signal: AbortSignal, onUrl: (url: string) => void): Promise<void> {
    await this.signInOf.signIn(signal, onUrl).catch((error: unknown) => {
      if (error instanceof RegistrationRefused)
        throw new ApiError(409, ErrorCode.InvalidState, 'Grafana did not accept the sign-in');
      throw error;
    });
  }
}
