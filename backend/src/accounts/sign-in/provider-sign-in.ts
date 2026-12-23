/** How an account signs in: in this machine's browser, by a link opened on any device, or with an API key. */
export type SignInMode = 'browser' | 'link' | 'api_key';

/** What a sign-in leaves for the console to keep in the Keychain. Secrets live only here and in memory. */
export type ProviderTokens = {
  access_token: string;
  refresh_token: string | null;
  /** ISO time the access token ends; null when it does not end (an API key). */
  expires_at: string | null;
  email: string;
  plan: string | null;
  /** The provider's own id of the account, when it has one. */
  account_id: string | null;
  /** Anything else the provider's requests need later, such as a Google Cloud project id. */
  extra: Record<string, string>;
};

/** Where a provider's endpoints are; tests point them at stand-ins. Each provider reads only its own keys. */
export type SignInEndpoints = Record<string, string | number>;

/**
 * What an Agent account adds to the provider's own CLI a sign-in runs (Cursor's): its Program, its Environment and
 * its Check timeout for the status check (docs/specs/agents-and-accounts.md).
 */
export type AccountCli = { program?: string | null; env?: Record<string, string>; timeoutMs?: number };

/**
 * A sign-in waiting on the operator. `url` is the page to open (in this browser for `browser`, anywhere for `link`).
 * `code` is a code the operator enters on that page (a device code). `paste` is true when the operator brings a code
 * or the address the page ended on back to the console, through `submit`.
 */
export type PendingSignIn = {
  url: string;
  code: string | null;
  paste: boolean;
  expiresAt: string;
  done: Promise<ProviderTokens>;
  submit(pasted: string): void;
  cancel(): void;
};

/** One provider's sign-in, ported from CLIProxyAPI (or Gemini CLI for Gemini). */
export interface ProviderSignIn {
  readonly modes: readonly SignInMode[];
  /** The sign-in takes the OAuth client secret the operator saved once (`clientSecret`); Google's clients do. */
  readonly clientSecret?: true;
  /** Starts a sign-in; `api_key` takes the key as `apiKey` and resolves `done` once the key is checked. */
  start(
    mode: SignInMode,
    options: {
      endpoints?: SignInEndpoints;
      apiKey?: string;
      clientSecret?: string;
      home?: string;
      account?: AccountCli;
    },
  ): Promise<PendingSignIn>;
  /** Ends the account's sign-in where the provider's own CLI keeps it (Cursor's), in the account's folder `home`. */
  signOut?(options: { endpoints?: SignInEndpoints; home: string; account?: AccountCli }): Promise<void>;
  /** New tokens from the refresh token; throws `RefreshRefusedError` when the account must sign in again. */
  refresh?(
    tokens: ProviderTokens,
    options: { endpoints?: SignInEndpoints; clientSecret?: string },
  ): Promise<ProviderTokens>;
}

/** The provider refused the refresh token: the account must sign in again. */
export class RefreshRefusedError extends Error {}
/** The loopback port a browser sign-in needs is taken. */
export class PortBusyError extends Error {}
/** The sign-in waited too long, or its code expired. */
export class SignInExpiredError extends Error {}
export class SignInCancelledError extends Error {}

/**
 * The sign-in's OAuth client secret is not on this machine yet. Google's clients for Gemini and Antigravity carry one, and
 * this public repo holds no secret: the operator enters it once and the Keychain keeps it.
 */
export class ClientSecretMissingError extends Error {}

/** The provider's CLI the sign-in runs is not installed on this machine. */
export class ToolMissingError extends Error {}
