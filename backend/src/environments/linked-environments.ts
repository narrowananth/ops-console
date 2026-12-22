import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateLink,
  type Environment,
  EnvironmentCapability,
  type EnvironmentLinkTarget,
  ErrorCode,
  environmentSchema,
  healthSchema,
  type LinkedEnvironment,
  LinkKind,
  type LinkOptions,
  LinkState,
  linkTargetSchema,
  MachineKind,
  pairingSchema,
  remoteAccessSchema,
  Scope,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { StaleWhileRevalidate } from '../common/stale-while-revalidate';
import { WsHub } from '../common/ws-hub';
import { linkedEnvironments } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { EnvironmentIdentity } from './environment-identity';
import {
  connectSsh,
  connectWsl,
  type LinkConnection,
  type LinkPrograms,
  listWslDistros,
  sshAvailable,
} from './link-transports';
import { LaunchFailed } from './remote-launch';
import { SshAskpass } from './ssh-askpass';
import { sshConfigHosts } from './ssh-config';

type Row = typeof linkedEnvironments.$inferSelect;

/** The programs and installer the links use; tests give fakes. */
export const LINK_TOOLS = Symbol('LINK_TOOLS');
export type LinkTools = { programs: LinkPrograms; installUrl?: string; sshHome?: string };

/** A Console link's Link token sits in the Keychain under this key, never in the database. */
const tokenKey = (id: string) => `environment-link:${id}`;

/** How often a connected link checks the other console still answers. */
const HEALTH_EVERY_MS = 15_000;
/** Backoff between tries of a link that dropped, doubling to a minute. */
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
/** A waiting link asks the other console whether it was approved this often. */
const APPROVAL_POLL_MS = 2_000;
/** A call waits this long for a link that is connecting. */
const CONNECT_WAIT_MS = 30_000;

type Live = {
  state: LinkState;
  error: string | null;
  verification: string | null;
  prompt: { text: string; answer(password: string | null): void } | null;
  connection: LinkConnection | null;
  connecting: Promise<LinkConnection> | null;
  timer: NodeJS.Timeout | null;
  retryMs: number;
  /** Addresses the console link's host name resolves to, read in the background. */
  addresses: StaleWhileRevalidate<string[]> | null;
  /** Calls through the link running now, for the Environment tools' limit. */
  inFlight: number;
};

const describedSchema = z.object({ data: environmentSchema });
const healthBodySchema = z.object({ data: healthSchema });

/** Splits a pairing link, `<address>/pair#code=<secret>`, into the address and the code. */
export function parsePairingLink(link: string, code?: string): { url: string; code: string } {
  let parsed: URL;
  try {
    parsed = new URL(link.trim());
  } catch {
    throw new ApiError(
      400,
      ErrorCode.ValidationFailed,
      'That is not a pairing link. Copy it from Pair a device there.',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError(400, ErrorCode.ValidationFailed, 'A pairing link starts with http:// or https://.');
  }
  const fromLink = new URLSearchParams(parsed.hash.slice(1)).get('code');
  const found = code ?? fromLink;
  if (!found) throw new ApiError(400, ErrorCode.ValidationFailed, 'The pairing link has no code. Copy the whole link.');
  return { url: parsed.origin, code: found };
}

/**
 * Linked environments: other consoles this one reaches, by a Console link (a Link token from pairing), an SSH tunnel to
 * a console it starts there, or a console it starts inside WSL. Keeps each one connected, reconnecting with backoff, and
 * makes the calls the proxy, Delegated tasks and Environment tools send through it.
 */
@Injectable()
export class LinkedEnvironments implements OnModuleDestroy {
  private readonly log = new Logger('environments');
  private readonly live = new Map<string, Live>();
  private readonly askpass: SshAskpass;
  private stopped = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
    @Inject(SESSION) private readonly session: Session,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity,
    @Inject(LINK_TOOLS) private readonly tools: LinkTools,
  ) {
    this.askpass = new SshAskpass(path.join(dataDir, 'environments'));
  }

  /** Connects every link at start, in the background. */
  start(): void {
    for (const row of this.rows()) this.supervise(row.id, 0);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    for (const live of this.live.values()) {
      if (live.timer) clearTimeout(live.timer);
      live.prompt?.answer(null);
      live.connection?.close();
    }
  }

  list(): LinkedEnvironment[] {
    return this.rows().map((row) => this.view(row));
  }

  get(id: string): LinkedEnvironment {
    return this.view(this.row(id));
  }

  /** What can be added from here: SSH hosts from `~/.ssh/config`, WSL distributions on Windows. */
  async options(): Promise<LinkOptions> {
    const [ssh, hosts, distros] = await Promise.all([
      sshAvailable(this.tools.programs),
      sshConfigHosts(this.tools.sshHome ? { home: this.tools.sshHome } : {}),
      listWslDistros(this.tools.programs),
    ]);
    return {
      ssh: { available: ssh, hosts },
      wsl: { available: process.platform === 'win32' && distros.length > 0, distros },
    };
  }

  /** Adds a link: pairs with another console through its pairing link, or starts one over SSH or in WSL. */
  async create(input: CreateLink): Promise<LinkedEnvironment> {
    const id = `lnk_${randomBytes(9).toString('base64url')}`;
    if (input.kind === LinkKind.Console) return this.createConsoleLink(id, input);
    const target: EnvironmentLinkTarget =
      input.kind === LinkKind.Ssh
        ? { kind: LinkKind.Ssh, host: input.host, user: input.user, port: input.port, install: input.install }
        : { kind: LinkKind.Wsl, distro: input.distro, install: input.install };
    if (input.kind === LinkKind.Wsl && process.platform !== 'win32') {
      throw new ApiError(409, ErrorCode.InvalidState, 'WSL environments run only on Windows.');
    }
    const label = input.label ?? (target.kind === LinkKind.Ssh ? target.host : target.distro);
    const row = this.store.write((tx) =>
      tx
        .insert(linkedEnvironments)
        .values({
          id,
          kind: input.kind,
          label,
          target: JSON.stringify(target),
          scopes: JSON.stringify(Object.values(Scope)),
        })
        .returning()
        .get(),
    );
    this.logAction(`link ${label} over ${input.kind}`);
    this.supervise(row.id, 0);
    this.changed(row.id);
    return this.view(row);
  }

  private async createConsoleLink(id: string, input: Extract<CreateLink, { kind: LinkKind.Console }>) {
    const { url, code } = parsePairingLink(input.link, input.code);
    const own = this.identity.describeNow();
    let response: Response;
    try {
      response = await fetch(`${url}/api/pairings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, name: `${own.label} (console)`, kind: 'console' }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ApiError(502, ErrorCode.EnvironmentUnreachable, `No console answered at ${url}. Check the address.`);
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(body);
      throw new ApiError(
        response.status === 401 ? 401 : 502,
        response.status === 401 ? ErrorCode.PairingCodeInvalid : ErrorCode.EnvironmentUnreachable,
        error.success ? error.data.error.message : `${url} answered ${response.status}.`,
      );
    }
    const paired = z.object({ data: pairingSchema }).parse(body).data;
    await this.keychain.set(tokenKey(id), paired.token);
    const row = this.store.write((tx) =>
      tx
        .insert(linkedEnvironments)
        .values({
          id,
          kind: LinkKind.Console,
          label: input.label ?? new URL(url).hostname,
          target: JSON.stringify({ kind: LinkKind.Console, url }),
          scopes: JSON.stringify(paired.device.scopes),
          remoteDeviceId: paired.device.id,
        })
        .returning()
        .get(),
    );
    this.logAction(`link ${row.label} at ${url} with ${paired.device.scopes.join(', ')}`);
    if (paired.device.state === 'pending') {
      const live = this.liveOf(id);
      live.state = LinkState.WaitingForApproval;
      live.verification = paired.device.verification_code;
    }
    this.supervise(id, 0);
    this.changed(id);
    return this.view(row);
  }

  rename(id: string, label: string): LinkedEnvironment {
    this.row(id);
    this.store.write((tx) => tx.update(linkedEnvironments).set({ label }).where(eq(linkedEnvironments.id, id)).run());
    this.changed(id);
    return this.get(id);
  }

  /** Unlinks: a Console link signs itself out there first, then the token and the row go. */
  async remove(id: string): Promise<void> {
    const row = this.row(id);
    const live = this.live.get(id);
    if (live?.timer) clearTimeout(live.timer);
    live?.prompt?.answer(null);
    if (row.kind === LinkKind.Console && row.remoteDeviceId !== null) {
      const token = await this.keychain.get(tokenKey(id));
      const target = this.targetOf(row);
      if (token !== null && target.kind === LinkKind.Console) {
        // The other console may be unreachable; the link ends here either way, and the operator can Revoke it there.
        await fetch(`${target.url}/api/paired-devices/${row.remoteDeviceId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        }).catch(() => undefined);
      }
      await this.keychain.delete(tokenKey(id));
    }
    live?.connection?.close();
    this.live.delete(id);
    this.store.write((tx) => tx.delete(linkedEnvironments).where(eq(linkedEnvironments.id, id)).run());
    this.logAction(`unlink ${row.label}`);
    this.hub.publish(
      { event: 'environment.changed', at: new Date().toISOString(), data: { id, state: 'removed' } },
      'loopback',
    );
  }

  /** Tries again now, after a failure or to pick up a moved console. */
  reconnect(id: string): LinkedEnvironment {
    this.row(id);
    const live = this.liveOf(id);
    live.connection?.close();
    live.connection = null;
    live.retryMs = RETRY_MIN_MS;
    this.supervise(id, 0);
    return this.get(id);
  }

  /** The operator's answer to the SSH prompt; null cancels it, and the try fails. */
  answerPassword(id: string, password: string | null): void {
    const live = this.live.get(id);
    if (!live?.prompt)
      throw new ApiError(409, ErrorCode.InvalidState, 'That environment is not asking for a password.');
    const prompt = live.prompt;
    live.prompt = null;
    prompt.answer(password);
  }

  /** The connection to use now, waiting for one that is connecting; refuses one that is down. */
  async connection(id: string): Promise<LinkConnection> {
    const row = this.row(id);
    const live = this.liveOf(id);
    if (live.connection) return live.connection;
    if (live.connecting) {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new ApiError(502, ErrorCode.EnvironmentUnreachable, `${row.label} is still connecting.`)),
          CONNECT_WAIT_MS,
        ).unref(),
      );
      return Promise.race([live.connecting, timeout]).catch((error: unknown) => {
        if (error instanceof ApiError) throw error;
        throw this.unreachable(row, live);
      });
    }
    throw this.unreachable(row, live);
  }

  /**
   * A call to the other console's API through the link. `path` starts after `/api`. A Console link's 401 means the
   * other console revoked it: the link fails until the operator links it again.
   */
  async request(
    id: string,
    method: string,
    apiPath: string,
    init: { body?: RequestInit['body']; headers?: Record<string, string>; signal?: AbortSignal; duplex?: boolean } = {},
  ): Promise<Response> {
    const connection = await this.connection(id);
    const live = this.liveOf(id);
    live.inFlight++;
    let response: Response;
    try {
      response = await fetch(`${connection.baseUrl}/api${apiPath}`, {
        method,
        headers: { ...init.headers, Authorization: `Bearer ${connection.token}` },
        body: init.body ?? null,
        ...(init.signal ? { signal: init.signal } : {}),
        ...(init.duplex ? { duplex: 'half' } : {}),
      } as RequestInit);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      this.dropped(id, 'It stopped answering.');
      throw new ApiError(502, ErrorCode.EnvironmentUnreachable, `${this.row(id).label} did not answer.`);
    } finally {
      live.inFlight--;
    }
    if (response.status === 401 && !connection.loopback) {
      this.fail(id, 'The other console ended this link (revoked or expired). Remove it and link it again.');
    }
    return response;
  }

  /** A JSON call whose `{ data }` is parsed with `schema`; the other console's error comes back as an ApiError. */
  async call<T extends z.ZodType>(
    id: string,
    method: string,
    apiPath: string,
    schema: T,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<z.infer<T>> {
    const response = await this.request(id, method, apiPath, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    });
    const json: unknown = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw remoteError(this.row(id).label, response.status, json);
    if (response.status === 204) return schema.parse(undefined);
    const parsed = z.object({ data: schema }).safeParse(json);
    if (!parsed.success) {
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        `${this.row(id).label} answered something this version cannot read.`,
      );
    }
    return (parsed.data as { data: z.infer<T> }).data;
  }

  /** Calls through one link running now, for the Environment tools' limit per link. */
  inFlight(id: string): number {
    return this.live.get(id)?.inFlight ?? 0;
  }

  /** The link an agent names: by its id, the other console's Environment id, or its label. */
  resolve(query: string): LinkedEnvironment {
    const rows = this.rows();
    const q = query.trim().toLowerCase();
    const found =
      rows.find((row) => row.id === query) ??
      rows.find((row) => row.remoteId === query) ??
      (() => {
        const named = rows.filter((row) => row.label.toLowerCase() === q);
        if (named.length > 1) {
          throw new ApiError(
            409,
            ErrorCode.InvalidState,
            `${named.length} environments are named "${query}"; give its id`,
          );
        }
        return named[0];
      })();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, `No Linked environment is named "${query}"`);
    return this.view(found);
  }

  /** Runs `connect` now and again after each drop, backing off to a minute; a final failure waits for Reconnect. */
  private supervise(id: string, delayMs: number): void {
    const live = this.liveOf(id);
    if (live.timer) clearTimeout(live.timer);
    live.timer = setTimeout(() => void this.tick(id), delayMs);
    live.timer.unref();
  }

  private async tick(id: string): Promise<void> {
    if (this.stopped) return;
    const row = this.store.db.select().from(linkedEnvironments).where(eq(linkedEnvironments.id, id)).get();
    if (!row) return;
    const live = this.liveOf(id);
    live.timer = null;
    if (live.connection) {
      // Connected: is it still there?
      const healthy = await this.healthy(row, live.connection);
      if (healthy) {
        this.supervise(id, HEALTH_EVERY_MS);
        return;
      }
      this.dropped(id, 'It stopped answering.');
      return;
    }
    if (live.connecting) return;
    if (live.state === LinkState.WaitingForApproval) {
      await this.checkApproval(row, live);
      return;
    }
    this.setState(id, LinkState.Connecting, null);
    live.connecting = this.connect(row, live);
    try {
      const connection = await live.connecting;
      live.connecting = null;
      if (this.stopped || !this.live.has(id)) {
        connection.close();
        return;
      }
      live.connection = connection;
      connection.onClosed(() => {
        if (live.connection === connection) this.dropped(id, 'The SSH tunnel closed.');
      });
      await this.learn(row, connection);
      live.retryMs = RETRY_MIN_MS;
      this.setState(id, LinkState.Connected, null);
      this.supervise(id, HEALTH_EVERY_MS);
    } catch (error) {
      live.connecting = null;
      if (error instanceof WaitingForApproval) {
        live.verification = error.verification;
        this.setState(id, LinkState.WaitingForApproval, null);
        this.supervise(id, APPROVAL_POLL_MS);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof LaunchFailed && error.final) {
        this.fail(id, message);
        return;
      }
      if (error instanceof LinkRevoked) {
        this.fail(id, message);
        return;
      }
      this.setState(id, row.lastConnectedAt === null ? LinkState.Failed : LinkState.Disconnected, message);
      const wait = live.retryMs;
      live.retryMs = Math.min(live.retryMs * 2, RETRY_MAX_MS);
      this.supervise(id, wait);
    }
  }

  private async connect(row: Row, live: Live): Promise<LinkConnection> {
    const target = this.targetOf(row);
    const version = this.session.version;
    switch (target.kind) {
      case LinkKind.Console: {
        const token = await this.keychain.get(tokenKey(row.id));
        if (token === null)
          throw new LinkRevoked('The Link token is missing from the Keychain. Remove the link and link it again.');
        const access = await fetch(`${target.url}/api/remote-access`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (access === null) throw new Error(`No answer from ${target.url}.`);
        if (access.status === 401) {
          throw new LinkRevoked(
            'The other console ended this link (revoked, expired or not approved in time). Remove it and link it again.',
          );
        }
        if (!access.ok) throw new Error(`${target.url} answered ${access.status}.`);
        const parsed = z.object({ data: remoteAccessSchema }).safeParse(await access.json().catch(() => null));
        const device = parsed.success ? parsed.data.data.device : null;
        if (device?.state === 'pending') throw new WaitingForApproval(device.verification_code);
        return {
          baseUrl: target.url,
          token,
          version: null,
          loopback: false,
          close: () => {},
          onClosed: () => {},
        };
      }
      case LinkKind.Ssh: {
        const controlDir = process.platform === 'win32' ? null : path.join(this.dataDir, 'environments', 'ssh');
        if (controlDir !== null) await mkdir(controlDir, { recursive: true, mode: 0o700 });
        return connectSsh({
          target,
          version,
          programs: this.tools.programs,
          askpass: this.askpass,
          controlDir,
          ...(this.tools.installUrl ? { installUrl: this.tools.installUrl } : {}),
          hooks: {
            onPrompt: (prompt) => {
              live.prompt = prompt;
              this.setState(row.id, LinkState.NeedsPassword, null);
            },
            onPromptEnded: () => {
              live.prompt = null;
              if (live.state === LinkState.NeedsPassword) this.setState(row.id, LinkState.Connecting, null);
            },
          },
        });
      }
      case LinkKind.Wsl:
        return connectWsl({
          target,
          version,
          programs: this.tools.programs,
          ...(this.tools.installUrl ? { installUrl: this.tools.installUrl } : {}),
        });
    }
  }

  /** Asks a waiting Console link's console whether it was approved yet. */
  private async checkApproval(row: Row, live: Live): Promise<void> {
    try {
      live.state = LinkState.Connecting;
      const connection = await this.connect(row, live);
      live.verification = null;
      live.state = LinkState.Disconnected;
      connection.close();
      this.supervise(row.id, 0);
    } catch (error) {
      if (error instanceof WaitingForApproval) {
        live.state = LinkState.WaitingForApproval;
        this.supervise(row.id, APPROVAL_POLL_MS);
        return;
      }
      live.verification = null;
      if (error instanceof LinkRevoked) this.fail(row.id, error.message);
      else {
        this.setState(row.id, LinkState.Disconnected, error instanceof Error ? error.message : String(error));
        this.supervise(row.id, live.retryMs);
      }
    }
  }

  /** Reads what the other console says about itself, and keeps it on the row. */
  private async learn(row: Row, connection: LinkConnection): Promise<void> {
    const headers = { Authorization: `Bearer ${connection.token}` };
    const described = await fetch(`${connection.baseUrl}/api/environment`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => (response.ok ? describedSchema.safeParse(await response.json()) : null))
      .catch(() => null);
    let environment: Environment | null = described?.success ? described.data.data : null;
    if (environment === null) {
      // A console from before Environments: its health still names its version.
      const health = await fetch(`${connection.baseUrl}/api/health`, { headers, signal: AbortSignal.timeout(10_000) })
        .then(async (response) => healthBodySchema.safeParse(await response.json()))
        .catch(() => null);
      environment = health?.success
        ? {
            id: '',
            label: row.label,
            detected_label: row.label,
            label_set: false,
            version: health.data.data.version,
            platform: 'linux',
            machine_kind: MachineKind.Server,
            capabilities: [],
          }
        : null;
    }
    if (environment?.id && environment.id === this.identity.id()) {
      throw new LaunchFailed('That is this console itself. Link another machine.', true);
    }
    const now = new Date().toISOString();
    this.store.write((tx) =>
      tx
        .update(linkedEnvironments)
        .set({
          remoteId: environment?.id || row.remoteId,
          remoteVersion: environment?.version ?? connection.version ?? row.remoteVersion,
          machineKind: environment?.machine_kind ?? row.machineKind,
          platform: environment?.platform ?? row.platform,
          capabilities: JSON.stringify(environment?.capabilities ?? []),
          // The other console's own name replaces the host or address the link was made with, unless renamed since.
          ...(row.lastConnectedAt === null && environment?.label ? { label: environment.label } : {}),
          lastConnectedAt: now,
        })
        .where(eq(linkedEnvironments.id, row.id))
        .run(),
    );
  }

  private async healthy(row: Row, connection: LinkConnection): Promise<boolean> {
    try {
      const response = await fetch(`${connection.baseUrl}/api/health`, {
        headers: { Authorization: `Bearer ${connection.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 && !connection.loopback) {
        this.fail(row.id, 'The other console ended this link (revoked or expired). Remove it and link it again.');
        return true;
      }
      return response.ok;
    } catch {
      return false;
    }
  }

  private dropped(id: string, why: string): void {
    const live = this.live.get(id);
    if (!live || live.state === LinkState.Failed) return;
    live.connection?.close();
    live.connection = null;
    this.setState(id, LinkState.Disconnected, why);
    this.supervise(id, live.retryMs);
  }

  private fail(id: string, why: string): void {
    const live = this.liveOf(id);
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    live.connection?.close();
    live.connection = null;
    this.setState(id, LinkState.Failed, why);
  }

  private unreachable(row: Row, live: Live): ApiError {
    const why = live.error ? ` ${live.error}` : '';
    return new ApiError(502, ErrorCode.EnvironmentUnreachable, `${row.label} is ${stateWords(live.state)}.${why}`);
  }

  private setState(id: string, state: LinkState, error: string | null): void {
    const live = this.liveOf(id);
    const changed = live.state !== state || live.error !== error;
    live.state = state;
    live.error = error;
    if (state !== LinkState.WaitingForApproval) live.verification = null;
    if (changed) {
      if (state === LinkState.Failed || state === LinkState.Disconnected)
        this.log.warn(`${id}: ${state}: ${error ?? ''}`);
      this.changed(id);
    }
  }

  private changed(id: string): void {
    const live = this.liveOf(id);
    this.hub.publish(
      { event: 'environment.changed', at: new Date().toISOString(), data: { id, state: live.state } },
      'loopback',
    );
  }

  private liveOf(id: string): Live {
    let live = this.live.get(id);
    if (!live) {
      live = {
        state: LinkState.Connecting,
        error: null,
        verification: null,
        prompt: null,
        connection: null,
        connecting: null,
        timer: null,
        retryMs: RETRY_MIN_MS,
        addresses: null,
        inFlight: 0,
      };
      this.live.set(id, live);
    }
    return live;
  }

  private rows(): Row[] {
    return this.store.db
      .select()
      .from(linkedEnvironments)
      .all()
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  private row(id: string): Row {
    const row = this.store.db.select().from(linkedEnvironments).where(eq(linkedEnvironments.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such Linked environment');
    return row;
  }

  private targetOf(row: Row): EnvironmentLinkTarget {
    return linkTargetSchema.parse(JSON.parse(row.target));
  }

  private view(row: Row): LinkedEnvironment {
    const live = this.liveOf(row.id);
    const target = this.targetOf(row);
    if (target.kind === LinkKind.Console && live.addresses === null) {
      const host = new URL(target.url).hostname;
      live.addresses = new StaleWhileRevalidate(
        async () => (await lookup(host, { all: true })).map((one) => one.address),
        5 * 60_000,
        [],
      );
    }
    const capabilities = z.array(z.enum(EnvironmentCapability)).catch([]).parse(JSON.parse(row.capabilities));
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      target,
      state: live.state,
      error: live.error,
      remote_id: row.remoteId,
      remote_version: row.remoteVersion,
      machine_kind: z.enum(MachineKind).nullable().catch(null).parse(row.machineKind),
      platform: z.enum(['darwin', 'linux', 'win32']).nullable().catch(null).parse(row.platform),
      capabilities,
      outdated: row.remoteVersion !== null && row.remoteVersion !== this.session.version,
      scopes: z.array(z.enum(Scope)).catch([]).parse(JSON.parse(row.scopes)),
      verification_code: live.verification,
      password_prompt: live.prompt?.text ?? null,
      addresses: live.addresses?.peek() ?? [],
      created_at: row.createdAt,
      last_connected_at: row.lastConnectedAt,
    };
  }

  private logAction(command: string): void {
    const action = this.actions.start({
      sessionId: null,
      kind: ActionKind.Access,
      target: 'environments',
      command,
      actor: ActionActor.Operator,
    });
    this.actions.finish(action, ActionOutcome.Ok);
  }
}

class WaitingForApproval extends Error {
  constructor(readonly verification: string) {
    super('waiting for approval');
  }
}

class LinkRevoked extends Error {}

function stateWords(state: LinkState): string {
  switch (state) {
    case LinkState.Connecting:
      return 'still connecting';
    case LinkState.Connected:
      return 'connected';
    case LinkState.WaitingForApproval:
      return 'waiting for approval on the other machine';
    case LinkState.NeedsPassword:
      return 'waiting for its SSH password';
    case LinkState.Disconnected:
      return 'not answering; the console keeps trying';
    case LinkState.Failed:
      return 'not connected';
  }
}

/** The other console's refusal, passed on with its code where this version knows it. */
export function remoteError(label: string, status: number, body: unknown): ApiError {
  const parsed = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(body);
  if (!parsed.success) return new ApiError(502, ErrorCode.UpstreamFailed, `${label} answered ${status}.`);
  const code = z.enum(ErrorCode).catch(ErrorCode.UpstreamFailed).parse(parsed.data.error.code);
  return new ApiError(status >= 400 && status < 600 ? status : 502, code, `${label}: ${parsed.data.error.message}`);
}
