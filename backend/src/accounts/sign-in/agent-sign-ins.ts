import { Inject, Injectable, Optional } from '@nestjs/common';
import { AGENT_NAME, AGENT_SIGN_INS, Agent, ErrorCode, SignInVia } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../../common/errors';
import { KEYCHAIN, type Keychain } from '../../keychain/keychain';
import { isNetwork } from '../network-error';
import { ANTIGRAVITY_SIGN_IN } from './antigravity';
import { CODEX_SIGN_IN } from './codex';
import { CURSOR_SIGN_IN } from './cursor';
import { DEEPSEEK_SIGN_IN } from './deepseek';
import { GEMINI_SIGN_IN } from './gemini';
import {
  type AccountCli,
  type PendingSignIn,
  PortBusyError,
  type ProviderSignIn,
  type ProviderTokens,
  RefreshRefusedError,
  type SignInEndpoints,
  ToolMissingError,
} from './provider-sign-in';
import { XAI_SIGN_IN } from './xai';

export const SIGN_IN_ENDPOINTS = Symbol('SIGN_IN_ENDPOINTS');

/** Where each agent's sign-in goes; tests point them at stand-ins. Left out, each provider's own. */
export type SignInEndpointsByAgent = Partial<Record<Agent, SignInEndpoints>>;

/** The agents whose accounts the console signs in itself; Claude Code's sign in through its own CLI. */
export type ConsoleAgent = Exclude<Agent, Agent.Claude>;

const FLOWS: Record<ConsoleAgent, ProviderSignIn> = {
  [Agent.Codex]: CODEX_SIGN_IN,
  [Agent.Gemini]: GEMINI_SIGN_IN,
  [Agent.Grok]: XAI_SIGN_IN,
  [Agent.DeepSeek]: DEEPSEEK_SIGN_IN,
  [Agent.Antigravity]: ANTIGRAVITY_SIGN_IN,
  [Agent.Cursor]: CURSOR_SIGN_IN,
};

/** A token this close to its end is refreshed first; providers' last an hour or more. */
const REFRESH_BEFORE_MS = 10 * 60_000;

const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullable(),
  expires_at: z.string().nullable(),
  email: z.string(),
  plan: z.string().nullable(),
  account_id: z.string().nullable(),
  extra: z.record(z.string(), z.string()),
});

const keyOf = (agent: Agent, accountId: string) => `agent:${agent}:${accountId}`;
/** The agent's OAuth client secret, for a sign-in that takes one: this public repo holds none. */
const clientKeyOf = (agent: Agent) => `oauth-client:${agent}`;

/** What the operator gave with a sign-in: an API key, or the OAuth client secret entered once. */
export type SignInGiven = { apiKey?: string | undefined; clientSecret?: string | undefined };

/**
 * What a sign-in is given besides: the account's folder, where Cursor's CLI keeps its sign-in, and the account's own
 * Program, Environment and Check timeout for that CLI.
 */
type SignInAt = SignInGiven & { home?: string; account?: AccountCli };

/**
 * The sign-ins the console runs itself, ported from CLIProxyAPI (Gemini from Gemini CLI): a sign-in waiting on the
 * operator per account, and each signed-in account's tokens in the Keychain (ADR 0004). Tokens rotate on refresh, so
 * this is the only place that refreshes them, one refresh per account at a time, and the new tokens reach the Keychain
 * before anything uses them.
 */
@Injectable()
export class AgentSignIns {
  private readonly pending = new Map<string, PendingSignIn>();
  private readonly refreshing = new Map<string, Promise<ProviderTokens | null>>();
  /** Bumped by each sign-out, so a sign-in or refresh that was under way then keeps nothing it gets back. */
  private readonly signOuts = new Map<string, number>();
  /** A client secret given with a sign-in under way, kept once that sign-in succeeds. */
  private readonly givenSecrets = new Map<string, { agent: Agent; secret: string }>();

  constructor(
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Optional() @Inject(SIGN_IN_ENDPOINTS) private readonly endpoints: SignInEndpointsByAgent = {},
  ) {}

  handles(agent: Agent): agent is ConsoleAgent {
    return agent !== Agent.Claude;
  }

  /**
   * Starts the account's sign-in; one already waiting is stopped and replaced. Answers 409 `port_busy` when the
   * loopback port a browser sign-in needs is taken, 409 `client_secret_missing` when the agent's sign-in takes a client
   * secret and none is given or saved, and 422 for a way the agent does not sign in.
   */
  async start(agent: ConsoleAgent, accountId: string, via: SignInVia, given: SignInAt = {}): Promise<PendingSignIn> {
    const { apiKey } = given;
    if (!AGENT_SIGN_INS[agent].includes(via)) {
      throw new ApiError(422, ErrorCode.ValidationFailed, `${AGENT_NAME[agent]} does not sign in by ${via}`);
    }
    if (via === SignInVia.ApiKey && !apiKey) {
      throw new ApiError(422, ErrorCode.ValidationFailed, 'an API key is required');
    }
    const clientSecret = FLOWS[agent].clientSecret ? (given.clientSecret ?? (await this.clientSecret(agent))) : null;
    if (clientSecret === undefined) {
      throw new ApiError(
        409,
        ErrorCode.ClientSecretMissing,
        `${AGENT_NAME[agent]}'s sign-in needs its OAuth client secret, entered once on this machine`,
      );
    }
    this.cancel(accountId);
    if (given.clientSecret) this.givenSecrets.set(accountId, { agent, secret: given.clientSecret });
    try {
      const started = await FLOWS[agent].start(via, {
        ...(this.endpoints[agent] ? { endpoints: this.endpoints[agent] } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(clientSecret ? { clientSecret } : {}),
        ...(given.home ? { home: given.home } : {}),
        ...(given.account ? { account: given.account } : {}),
      });
      this.pending.set(accountId, started);
      return started;
    } catch (error) {
      if (error instanceof PortBusyError) throw new ApiError(409, ErrorCode.PortBusy, error.message);
      if (error instanceof ToolMissingError) throw new ApiError(409, ErrorCode.ToolMissing, error.message);
      throw error;
    }
  }

  waiting(accountId: string): PendingSignIn | null {
    return this.pending.get(accountId) ?? null;
  }

  /** The sign-in ended, either way: it no longer waits. */
  settled(accountId: string, sign: PendingSignIn): void {
    if (this.pending.get(accountId) === sign) this.pending.delete(accountId);
  }

  /** The code, or the address the page ended on, the operator brought back. */
  submit(accountId: string, pasted: string): void {
    const sign = this.pending.get(accountId);
    if (!sign?.paste) throw new ApiError(409, ErrorCode.InvalidState, 'no sign-in is waiting for a code here');
    sign.submit(pasted);
  }

  cancel(accountId: string): void {
    this.givenSecrets.delete(accountId);
    const sign = this.pending.get(accountId);
    if (!sign) return;
    this.pending.delete(accountId);
    sign.cancel();
  }

  cancelAll(): void {
    for (const id of [...this.pending.keys()]) this.cancel(id);
  }

  async save(agent: Agent, accountId: string, tokens: ProviderTokens): Promise<void> {
    const signOuts = this.signOuts.get(accountId);
    await this.keychain.set(keyOf(agent, accountId), JSON.stringify(tokens));
    // The account signed out during the write, whose delete may have come first.
    if (this.signOuts.get(accountId) !== signOuts) await this.keychain.delete(keyOf(agent, accountId));
    // The client secret signed an account in, so Google takes it: kept for every sign-in and refresh after.
    const given = this.givenSecrets.get(accountId);
    this.givenSecrets.delete(accountId);
    if (given) await this.keychain.set(clientKeyOf(given.agent), given.secret);
  }

  /** The agent's saved OAuth client secret; undefined when none is. */
  private async clientSecret(agent: Agent): Promise<string | undefined> {
    return (await this.keychain.get(clientKeyOf(agent))) ?? undefined;
  }

  async read(agent: Agent, accountId: string): Promise<ProviderTokens | null> {
    const text = await this.keychain.get(keyOf(agent, accountId));
    if (text === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    return tokensSchema.safeParse(parsed).data ?? null;
  }

  /** Signs the account out where its provider's CLI keeps the sign-in (Cursor's, in `home`), then drops its tokens. */
  async signOut(agent: ConsoleAgent, accountId: string, home: string, account: AccountCli = {}): Promise<void> {
    await FLOWS[agent]
      .signOut?.({ home, account, ...(this.endpoints[agent] ? { endpoints: this.endpoints[agent] } : {}) })
      .catch(() => {});
    await this.drop(agent, accountId);
  }

  async drop(agent: Agent, accountId: string): Promise<void> {
    this.signOuts.set(accountId, (this.signOuts.get(accountId) ?? 0) + 1);
    this.refreshing.delete(accountId);
    await this.keychain.delete(keyOf(agent, accountId));
  }

  /**
   * The account's tokens, refreshed first when they end within ten minutes, or at once with `force` (the agent's own
   * request was refused). `null` when it holds none, or when the provider refused the refresh: then its tokens are gone
   * and the account must sign in again.
   */
  fresh(agent: ConsoleAgent, accountId: string, force = false): Promise<ProviderTokens | null> {
    const running = this.refreshing.get(accountId);
    if (running) return running;
    const signOuts = this.signOuts.get(accountId);
    const work = (async () => {
      const tokens = await this.read(agent, accountId);
      const refresh = FLOWS[agent].refresh;
      if (tokens === null || tokens.expires_at === null || refresh === undefined) return tokens;
      if (!force && Date.parse(tokens.expires_at) - REFRESH_BEFORE_MS > Date.now()) return tokens;
      try {
        const clientSecret = FLOWS[agent].clientSecret ? await this.clientSecret(agent) : undefined;
        const next = await refresh(tokens, {
          ...(this.endpoints[agent] ? { endpoints: this.endpoints[agent] } : {}),
          ...(clientSecret ? { clientSecret } : {}),
        });
        // The account signed out while the refresh was out: its new tokens are not kept.
        if (this.signOuts.get(accountId) !== signOuts) return null;
        await this.save(agent, accountId, next);
        return this.signOuts.get(accountId) === signOuts ? next : null;
      } catch (error) {
        // The provider could not be reached: a token that has not ended yet still serves.
        if (isNetwork(error) && !force && Date.parse(tokens.expires_at) > Date.now()) return tokens;
        if (!(error instanceof RefreshRefusedError)) throw error;
        await this.drop(agent, accountId);
        return null;
      }
    })().finally(() => {
      if (this.refreshing.get(accountId) === work) this.refreshing.delete(accountId);
    });
    this.refreshing.set(accountId, work);
    return work;
  }
}
