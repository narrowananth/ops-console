import { execFile } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { HostedAuthError, HostedFailed, type HostedToolInfo, hostedMcp } from '../connectors/hosted-mcp';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { KeychainSignIn, openable } from './hosted-sign-in';

export const HOSTED_CONFIG = Symbol('HOSTED_CONFIG');

/** The Daemon sign-in for hosted MCP servers. Left out of the module's config, every server signs in per Claude account. */
export type HostedConfig = {
  /** How long a sign-in waits on the browser, in ms. */
  signInMs?: number;
  /** Opens the server's sign-in page in the operator's browser. */
  openPage?: (url: string) => Promise<void>;
};

/** The Keychain item of a server's Daemon sign-in (ADR 0004). */
export const signInKey = (server: string) => `mcp-sign-in:${server}`;

/** Servers known to turn away a client the console registers; their sign-in stays Claude Code's, per account. */
export const PER_ACCOUNT_ONLY: Record<string, string> = {
  newrelic: "New Relic's server takes only clients registered for known MCP hosts",
};

/**
 * The read-only call that names who a server's sign-in belongs to, in the order tried. A server is asked the first one
 * its tool list offers that takes no argument; none offered leaves its sign-in not checked.
 */
export const IDENTITY_TOOLS = [
  'atlassianUserInfo',
  'notion-get-self',
  'get_me',
  'whoami',
  'get_whoami',
  'users-get-current',
  'get_current_user',
  'list_workspaces',
  'slack_read_user_profile',
];

const HOSTED_SIGN_INS = 'hosted_sign_ins';
const settingSchema = z.object({
  /** Servers that refused to register the console, with the reason, so Connect goes straight to Claude Code's sign-in. */
  refused: z.record(z.string(), z.string()),
});

const run = promisify(execFile);

/** What one identity call found. */
export type IdentityReading = { result: 'signed_in' | 'needs_sign_in' | 'not_checked'; detail: string | null };

/** The console's own sign-ins to hosted MCP servers, one Keychain item each, and the calls that check them. */
@Injectable()
export class HostedSignIns {
  private readonly signIns = new Map<string, KeychainSignIn>();

  constructor(
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HOSTED_CONFIG) private readonly config: HostedConfig | null,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: HOSTED_SIGN_INS, schema: settingSchema, default: { refused: {} } });
  }

  /** Whether the console signs in to hosted servers itself at all. */
  get enabled(): boolean {
    return this.config !== null;
  }

  /** Why the console cannot hold `name`'s sign-in; `null` when it may try. */
  refusal(name: string): string | null {
    return PER_ACCOUNT_ONLY[name] ?? this.settings.get(HOSTED_SIGN_INS, settingSchema).refused[name] ?? null;
  }

  /** Keeps that `name` refused to register the console, so the next Connect does not ask it again. */
  refuse(name: string, reason: string): void {
    const value = this.settings.get(HOSTED_SIGN_INS, settingSchema);
    this.store.write((tx) => this.settings.set(tx, HOSTED_SIGN_INS, { refused: { ...value.refused, [name]: reason } }));
  }

  /** Forgets a refusal: a server added again is asked again. */
  unrefuse(name: string): void {
    const value = this.settings.get(HOSTED_SIGN_INS, settingSchema);
    if (!(name in value.refused)) return;
    const { [name]: _gone, ...refused } = value.refused;
    this.store.write((tx) => this.settings.set(tx, HOSTED_SIGN_INS, { refused }));
  }

  /** The Daemon sign-in of `name`, one per server, so its refreshes go one at a time. */
  of(name: string, label: string): KeychainSignIn {
    const kept = this.signIns.get(name);
    if (kept) return kept;
    const made = new KeychainSignIn(this.keychain, signInKey(name), null, {
      label,
      ...(this.config?.signInMs === undefined ? {} : { timeoutMs: this.config.signInMs }),
    });
    this.signIns.set(name, made);
    return made;
  }

  /** Whether the Keychain holds a Daemon sign-in for `name`. */
  async held(name: string): Promise<boolean> {
    return (await this.keychain.get(signInKey(name))) !== null;
  }

  /** Drops the Daemon sign-in of `name`; a token already handed to a bridge works until it ends. */
  async forget(name: string): Promise<void> {
    this.signIns.delete(name);
    await this.keychain.delete(signInKey(name));
  }

  /** Opens a sign-in page in the browser: https, or http on this Mac, and nothing else. */
  async openPage(url: string): Promise<void> {
    if (!openable(url)) throw new Error('not a sign-in page the console opens');
    await (this.config?.openPage ? this.config.openPage(url) : run('open', [url]));
  }

  /** Compares a bridge's key with the one the launcher handed it, in constant time. */
  static sameKey(given: string, held: string | undefined): boolean {
    if (held === undefined) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(held);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * One read-only call that needs the sign-in, through the console's own client with `bearer`, over the server's own
   * transport. `signed_in` only once the call worked; `needs_sign_in` when the server answered 401, even if listing
   * tools worked; `not_checked` with the server's words when it offers no identity call or the call failed otherwise.
   * Throws when the server did not answer.
   */
  async identity(url: string, transport: 'http' | 'sse', bearer: string, label: string): Promise<IdentityReading> {
    try {
      return await hostedMcp(
        url,
        { bearer },
        transport,
      )(async (tools) => {
        const tool = identityTool(await tools.list());
        if (tool === null) return { result: 'not_checked', detail: `${label} offers no call that checks the sign-in` };
        await tools.call(tool, {});
        return { result: 'signed_in', detail: null };
      });
    } catch (error) {
      if (error instanceof HostedAuthError) return { result: 'needs_sign_in', detail: `${label} refused the sign-in` };
      // A tool's own error, such as one the account's role earns, says nothing about the sign-in.
      if (error instanceof HostedFailed) {
        return {
          result: 'not_checked',
          detail: `${label} answered the check with an error: ${error.message.slice(0, 200)}`,
        };
      }
      throw error;
    }
  }
}

/** The first identity tool the server offers that needs no argument. */
function identityTool(tools: HostedToolInfo[]): string | null {
  for (const name of IDENTITY_TOOLS) {
    const found = tools.find((tool) => tool.name === name);
    if (found && found.required.length === 0) return found.name;
  }
  return null;
}
