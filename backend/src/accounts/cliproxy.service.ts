import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import {
  type CliProxy,
  type CliProxySetting,
  CliProxyStatus,
  cliProxySettingSchema,
  ErrorCode,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { heldByAnotherUser } from '../common/listeners';
import { StartupQueue } from '../common/startup-queue';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

const CLIPROXY = 'cliproxy';

/** The Keychain item holding the API key runs send to CLIProxy (ADR 0004). */
export const CLIPROXY_KEY = 'cliproxy:api-key';

const CHECK_TIMEOUT_MS = 5_000;

type Check = { status: CliProxyStatus; detail: string | null; at: string };

/**
 * CLIProxy as the Claude account hub: while it is on, runs sign in to Claude through CLIProxy's API key in place of
 * a Claude account, and CLIProxy picks the account and tracks the quota.
 */
@Injectable()
export class CliProxyService implements OnApplicationBootstrap {
  private readonly logger = new Logger('cliproxy');
  /** The last check, with the address it asked: another address has not been checked. */
  private last: (Check & { address: string }) | null = null;
  private hasKey: boolean | null = null;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(StartupQueue) private readonly startup: StartupQueue,
  ) {
    registry.register({
      key: CLIPROXY,
      schema: cliProxySettingSchema,
      default: { enabled: false, address: 'http://127.0.0.1:8317' },
      // A new address may answer differently. Off, the key goes out only when the operator asks.
      onChange: () => {
        if (this.enabled()) void this.check().catch(() => {});
      },
    });
  }

  onApplicationBootstrap(): void {
    if (this.enabled()) this.startup.add('first CLIProxy check', () => this.check().catch(() => {}));
  }

  /** `localhost` reads as 127.0.0.1: the name can also lead to `[::1]`, where another program may listen. */
  setting(): CliProxySetting {
    const { enabled, address } = this.settings.get(CLIPROXY, cliProxySettingSchema);
    return { enabled, address: address.replace('//localhost', '//127.0.0.1') };
  }

  enabled(): boolean {
    return this.setting().enabled;
  }

  /** Refuses a run while the hub is on with no key, before it starts; `env` refuses one that gets past. */
  assertReady(): void {
    if (this.enabled() && this.hasKey === false) throw noKey();
  }

  async view(): Promise<CliProxy> {
    const { enabled, address } = this.setting();
    const hasKey = await this.keyExists();
    const last = hasKey && this.last?.address === address ? this.last : null;
    return {
      enabled,
      address,
      has_key: hasKey,
      status: hasKey ? (last?.status ?? CliProxyStatus.Unchecked) : CliProxyStatus.NoKey,
      status_detail: last?.detail ?? null,
      checked_at: last?.at ?? null,
    };
  }

  async saveKey(key: string): Promise<CliProxy> {
    await this.keychain.set(CLIPROXY_KEY, key);
    this.hasKey = true;
    return this.check();
  }

  /** Runs stop signing in through CLIProxy without a key, so the hub goes off with it. */
  async deleteKey(): Promise<CliProxy> {
    await this.keychain.delete(CLIPROXY_KEY).catch(() => {});
    this.hasKey = false;
    this.last = null;
    if (this.enabled()) this.settings.update({ [CLIPROXY]: { ...this.setting(), enabled: false } });
    return this.view();
  }

  /** The models CLIProxy's accounts serve, each with the provider that owns it; empty when it cannot be read. */
  async models(): Promise<{ id: string; owner: string }[]> {
    const target = await this.target().catch(() => null);
    if (target === null) return [];
    try {
      const response = await askModels(target.baseUrl, target.key);
      if (response.status !== 200) return [];
      const listed = modelListSchema.safeParse(await response.json());
      return listed.success ? listed.data.data.map((one) => ({ id: one.id, owner: one.owned_by ?? '' })) : [];
    } catch {
      return [];
    }
  }

  /** Asks CLIProxy for its models with the saved key: it answers its list to a key in its `access.api-keys`. */
  async check(): Promise<CliProxy> {
    const key = await this.keychain.get(CLIPROXY_KEY);
    this.hasKey = key !== null;
    if (key === null) return this.view();
    const { address } = this.setting();
    this.last = { ...(await this.asked(address, key)), at: new Date().toISOString(), address };
    return this.view();
  }

  private async asked(address: string, key: string): Promise<Pick<Check, 'status' | 'detail'>> {
    const unreachable = (detail: string) => ({ status: CliProxyStatus.Unreachable, detail });
    if (await heldByAnotherUser(address)) return unreachable(`${anotherUser(address)}, so the key was not sent`);
    try {
      const response = await askModels(base(address), key);
      if (response.status === 401 || response.status === 403) {
        return { status: CliProxyStatus.Refused, detail: `CLIProxy refused the API key (${response.status})` };
      }
      if (response.status !== 200) return unreachable(`CLIProxy answered ${response.status}`);
      return modelListSchema.safeParse(await response.json().catch(() => null)).success
        ? { status: CliProxyStatus.Connected, detail: null }
        : unreachable(`${address} answered with no model list, so it is not CLIProxy`);
    } catch (error) {
      this.logger.warn(`checking ${address} failed: ${error instanceof Error ? error.message : String(error)}`);
      return unreachable(`Nothing answers at ${address}`);
    }
  }

  /**
   * What a run's `claude` needs to go through CLIProxy, on top of the account's environment; empty while the hub is
   * off. The token beats the config dir's own sign-in.
   */
  async env(): Promise<Record<string, string>> {
    const target = await this.target();
    return target === null ? {} : { ANTHROPIC_BASE_URL: target.baseUrl, ANTHROPIC_AUTH_TOKEN: target.key };
  }

  /**
   * Where a Codex run sends its requests through CLIProxy: its address, for CLIProxy's Responses API, and the key; null
   * while the hub is off (docs/specs/agents-and-accounts.md). Refused while another user's program listens there.
   */
  async target(): Promise<{ baseUrl: string; key: string } | null> {
    const { enabled, address } = this.setting();
    if (!enabled) return null;
    const key = await this.keychain.get(CLIPROXY_KEY);
    if (key === null) throw noKey();
    if (await heldByAnotherUser(address)) {
      throw new ApiError(409, ErrorCode.InvalidState, `${anotherUser(address)}: CLIProxy's key was not sent there`);
    }
    return { baseUrl: base(address), key };
  }

  private async keyExists(): Promise<boolean> {
    this.hasKey ??= (await this.keychain.get(CLIPROXY_KEY)) !== null;
    return this.hasKey;
  }
}

const base = (address: string) => address.trim().replace(/\/+$/, '');

/** CLIProxy's `GET /v1/models`: OpenAI's model list, each with the provider that owns it. */
const modelListSchema = z.object({ data: z.array(z.object({ id: z.string(), owned_by: z.string().optional() })) });

/** `GET /v1/models` with the key; a redirect is the answer, since following it would take the key along. */
const askModels = (baseUrl: string, key: string): Promise<Response> =>
  fetch(`${baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${key}`, 'x-api-key': key },
    redirect: 'manual',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });

const anotherUser = (address: string) => `Another user of this machine listens at ${address}`;

const noKey = () =>
  new ApiError(409, ErrorCode.InvalidState, 'CLIProxy has no API key: add one in Settings › Accounts');

/**
 * A model's id as CLIProxy names it: the console's Antigravity ids carry `antigravity-` before CLIProxy's, which no
 * other provider's id starts with.
 */
export const viaCliProxy = (model: string): string => model.replace(/^antigravity-/, '');
