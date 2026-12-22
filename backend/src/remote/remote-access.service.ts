import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  consolePlatform,
  ErrorCode,
  LAN_ENV,
  machineFromHost,
  type PairedDevice,
  PairedDeviceState,
  parseServiceEnv,
  RemoteAccessMode,
  type RemoteAccess as RemoteAccessView,
  SERVICE_ENV_FILE,
  TAILSCALE_HTTPS_PORT_DEFAULT,
  type TailscaleCheck,
  TailscaleState,
  tailscaleUrl,
  upsertServiceEnv,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { DAEMON_ADDRESS, type DaemonAddress } from '../common/daemon-address';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { tuneListener } from '../common/http-guard';
import { WsHub } from '../common/ws-hub';
import { nowIso, settings } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { isPrivateAddress, lanAddresses } from './networks';
import { PairedDevices } from './paired-devices';
import { SocketTickets } from './pairing-codes';
import { markRemote } from './principal';
import { SignIns } from './sign-ins';
import { TAILSCALE, type Tailscale, type TailscaleStatus, TailscaleUnavailable } from './tailscale';

/**
 * Not in the settings registry, so `PATCH /settings` cannot change it: only a Loopback client sets Remote access, through
 * `PUT /remote-access`.
 */
const SETTING_KEY = 'remote_access';

/** `OPS_CONSOLE_LAN` from `service.env` as the daemon started: true listens on the network, false keeps `lan` off. */
export const REMOTE_LAN = Symbol('REMOTE_LAN');

const storedSchema = z.object({
  mode: z.enum(RemoteAccessMode),
  port: z.number().int().min(1).max(65535).nullable(),
  // Off by default, as t3code: a Pairing code alone lets a device in.
  require_approval: z.boolean().default(false),
  /** The address Pairing code links use while it is one of `addresses`; null for the first. */
  pairing_address: z.string().nullable().default(null),
  /** The Machine name every device shows; null is the host name. */
  machine_name: z.string().nullable().default(null),
  tailscale_port: z.number().int().min(1).max(65535).default(TAILSCALE_HTTPS_PORT_DEFAULT),
});
type Stored = z.infer<typeof storedSchema>;

/** Tailscale's state is read again when a client looks after this long; the client gets the last read meanwhile. */
const TAILNET_STALE_MS = 60_000;

const HTTPS_OFF =
  "Tailscale Serve needs HTTPS enabled on the tailnet. Enable HTTPS certificates in the Tailscale admin console's DNS page.";

/**
 * Remote access (ADR 0003): the Remote port, a second listener that serves the same app but trusts only Device tokens
 * and Socket tickets. `lan` binds it on every interface; `tailscale` binds it on loopback behind `tailscale serve`.
 */
@Injectable()
export class RemoteAccess {
  private readonly log = new Logger('remote-access');
  private handler: RequestListener | null = null;
  private server: Server | null = null;
  private stored: Stored = {
    mode: RemoteAccessMode.Off,
    port: null,
    require_approval: false,
    pairing_address: null,
    machine_name: null,
    tailscale_port: TAILSCALE_HTTPS_PORT_DEFAULT,
  };
  private error: string | null = null;
  private tailscaleAddress: string | null = null;
  /** What the last read of Tailscale found: the MagicDNS name, its exit node and SSH; null when it is not up. */
  private tailnet: { dnsName: string | null; exitNode: TailscaleStatus['exitNode']; ssh: boolean } | null = null;
  private tailnetReadAt = 0;
  private tailnetReading: Promise<void> | null = null;
  /** Changes run one at a time: each opens and closes listeners and may run `tailscale serve`. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(DAEMON_ADDRESS) private readonly address: DaemonAddress,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
    @Inject(TAILSCALE) private readonly tailscale: Tailscale,
    @Inject(SocketTickets) tickets: SocketTickets,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(REMOTE_LAN) private readonly lan: boolean | null,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(SignIns) signIns: SignIns,
  ) {
    devices.onEnd((id) => hub.closeRemote(id));
    signIns.onEnd((id) => hub.closeSignIn(id));
    // A ticket works only on the port its holder belongs to: a device's on the Remote port, a Sign-in's on this one.
    hub.useTickets((ticket, remote) => {
      const holder = tickets.redeem(ticket);
      if (holder === null) return null;
      if (holder.kind === 'device') {
        const device = remote ? devices.active(holder.id) : null;
        return device === null ? null : { kind: 'device', device };
      }
      return !remote && signIns.active(holder.id) ? { kind: 'loopback', signInId: holder.id } : null;
    });
  }

  mode(): RemoteAccessMode {
    return this.stored.mode;
  }

  /** The console's machine as a Loopback client names it: the Machine name, else the host name. */
  machine(): string {
    return this.stored.machine_name ?? hostname().replace(/\.local$/, '');
  }

  port(): number {
    return this.stored.port ?? this.address.port + 1;
  }

  /** Opens the Remote port as the stored mode says, once the daemon's own port listens. A failure is kept for the tab. */
  async start(handler: RequestListener): Promise<void> {
    this.handler = handler;
    const row = this.store.db.select().from(settings).where(eq(settings.key, SETTING_KEY)).get();
    if (row) this.stored = storedSchema.parse(JSON.parse(row.value));
    // `service.env` decides between this machine only and the network at each start; Tailscale is neither.
    if (this.lan === true && this.stored.mode !== RemoteAccessMode.Lan) {
      this.save({ ...this.stored, mode: RemoteAccessMode.Lan });
    } else if (this.lan === false && this.stored.mode === RemoteAccessMode.Lan) {
      this.save({ ...this.stored, mode: RemoteAccessMode.Off });
    }
    // A mode the Managed policy leaves out stays closed, and a Tailscale route this console added comes down.
    const denied = this.policy.remoteModeDenial(this.stored.mode);
    if (denied !== null) {
      if (this.stored.mode === RemoteAccessMode.Tailscale)
        await this.unpublish(this.port(), this.stored.tailscale_port);
      this.save({ ...this.stored, mode: RemoteAccessMode.Off });
      this.error = denied;
      this.log.warn(`Remote access is off: ${denied}`);
      return;
    }
    if (this.stored.mode === RemoteAccessMode.Off) return;
    try {
      await this.open(this.stored.mode, this.port());
      if (this.stored.mode === RemoteAccessMode.Tailscale) {
        await this.publishOnTailscale(this.port(), this.stored.tailscale_port);
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.log.warn(`could not open Remote access (${this.stored.mode}): ${this.error}`);
    }
  }

  async stop(): Promise<void> {
    await this.close();
  }

  /** What a client reads; a Paired device gets no device count, and the machine named by the `host` it reached. */
  view(device: PairedDevice | null, host: string | null = null): RemoteAccessView {
    if (this.server !== null && Date.now() - this.tailnetReadAt > TAILNET_STALE_MS) void this.readTailnet();
    return {
      mode: this.stored.mode,
      port: this.port(),
      tailscale_port: this.stored.tailscale_port,
      addresses: this.addresses(),
      error: this.error,
      tailnet: this.tailnetView(),
      active_devices: device === null ? this.devices.count(PairedDeviceState.Active) : null,
      pending_devices: device === null ? this.devices.count(PairedDeviceState.Pending) : null,
      require_approval: this.requiresApproval(),
      // A Paired device names it by the address it reached, unless the operator named it: that name shows everywhere.
      machine:
        device === null || host === null || this.stored.machine_name !== null ? this.machine() : machineFromHost(host),
      machine_name: device === null ? this.stored.machine_name : null,
      device,
      pairing_address: this.pairingAddress(),
    };
  }

  /** The address Pairing code links use: the one the operator picked while Remote access still shows it, else the first. */
  pairingAddress(): string | null {
    const addresses = this.addresses();
    const picked = this.stored.pairing_address;
    if (picked !== null && addresses.includes(picked)) return picked;
    return addresses[0] ?? null;
  }

  /** Whether `address` is one Remote access shows now, so a link may use it. */
  shows(address: string): boolean {
    return this.addresses().includes(address);
  }

  /** Keeps the Pairing address; null goes back to the first. It must be one of the addresses shown now. */
  setPairingAddress(address: string | null): RemoteAccessView {
    if (address !== null && !this.shows(address)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'Pick one of the addresses Remote access shows.');
    }
    if (address !== this.stored.pairing_address) {
      this.save({ ...this.stored, pairing_address: address });
      this.announce();
    }
    return this.view(null);
  }

  /** Applies a mode; on a failure the mode stays as it was and the error says why. */
  set(mode: RemoteAccessMode, port: number | undefined, tailscalePort?: number): Promise<RemoteAccessView> {
    const run = this.queue.then(() =>
      this.apply(mode, port, tailscalePort).catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error);
        this.announce();
        throw error;
      }),
    );
    this.queue = run.catch(() => {});
    return run;
  }

  /** Whether a device that pairs waits for approval here. Devices already in stay in; devices waiting keep waiting. */
  requiresApproval(): boolean {
    return this.stored.require_approval || this.policy.requiresApproval();
  }

  /** Names the console's machine on every device; null goes back to the host name. */
  setMachineName(name: string | null): RemoteAccessView {
    if (name !== this.stored.machine_name) {
      this.save({ ...this.stored, machine_name: name });
      const id = this.actions.start({
        sessionId: null,
        kind: ActionKind.Access,
        target: 'remote access',
        command: name === null ? 'machine name reset to the host name' : `machine name ${name}`,
        actor: ActionActor.Operator,
      });
      this.actions.finish(id, ActionOutcome.Ok);
      this.announce();
    }
    return this.view(null);
  }

  setRequireApproval(required: boolean): RemoteAccessView {
    if (!required && this.policy.requiresApproval()) {
      throw new ApiError(
        409,
        ErrorCode.SettingLocked,
        `${this.policy.organization} requires approval for every new device.`,
      );
    }
    if (required !== this.stored.require_approval) {
      this.save({ ...this.stored, require_approval: required });
      const id = this.actions.start({
        sessionId: null,
        kind: ActionKind.Access,
        target: 'remote access',
        command: `require approval for new devices ${required ? 'on' : 'off'}`,
        actor: ActionActor.Operator,
      });
      this.actions.finish(id, ActionOutcome.Ok);
      this.announce();
    }
    return this.view(null);
  }

  private save(next: Stored): void {
    this.stored = next;
    this.store.write((tx) =>
      tx
        .insert(settings)
        .values({ key: SETTING_KEY, value: JSON.stringify(next) })
        .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(next), updatedAt: nowIso } })
        .run(),
    );
  }

  private async apply(
    mode: RemoteAccessMode,
    port: number | undefined,
    tailscalePort: number | undefined,
  ): Promise<RemoteAccessView> {
    const denied = this.policy.remoteModeDenial(mode);
    if (denied !== null) throw new ApiError(403, ErrorCode.PolicyDenied, denied);
    const before = { mode: this.stored.mode, port: this.port(), tailscalePort: this.stored.tailscale_port };
    const next: Stored = {
      ...this.stored,
      mode,
      port: port ?? this.stored.port,
      tailscale_port: tailscalePort ?? this.stored.tailscale_port,
    };
    const nextPort = next.port ?? this.address.port + 1;
    if (nextPort === this.address.port) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'The Remote port must differ from the daemon’s own port.');
    }
    if (mode === RemoteAccessMode.Tailscale) await this.checkTailscale(nextPort, next.tailscale_port);

    const wasTailscale = before.mode === RemoteAccessMode.Tailscale;
    await this.close();
    try {
      if (mode !== RemoteAccessMode.Off) await this.open(mode, nextPort);
      if (mode === RemoteAccessMode.Tailscale) await this.publishOnTailscale(nextPort, next.tailscale_port, true);
    } catch (error) {
      await this.close();
      if (before.mode !== RemoteAccessMode.Off) await this.open(before.mode, before.port).catch(() => {});
      throw error;
    }
    const moved = nextPort !== before.port || next.tailscale_port !== before.tailscalePort;
    if (wasTailscale && (mode !== RemoteAccessMode.Tailscale || moved)) {
      await this.unpublish(before.port, before.tailscalePort);
    }
    if (mode !== RemoteAccessMode.Tailscale) this.tailscaleAddress = null;

    this.save(next);
    this.error = null;
    await this.followInServiceEnv(mode);
    const id = this.actions.start({
      sessionId: null,
      kind: ActionKind.Access,
      target: 'remote access',
      command: `remote access ${mode}${mode === RemoteAccessMode.Off ? '' : ` on port ${nextPort}`}${
        mode === RemoteAccessMode.Tailscale ? `, HTTPS port ${next.tailscale_port}` : ''
      }`,
      actor: ActionActor.Operator,
    });
    this.actions.finish(id, ActionOutcome.Ok);
    this.announce();
    return this.view(null);
  }

  /**
   * A `service.env` that sets `OPS_CONSOLE_LAN` is changed to match, so the next start keeps the mode just set. A file
   * without the line is left alone.
   */
  private async followInServiceEnv(mode: RemoteAccessMode): Promise<void> {
    const file = path.join(this.dataDir, SERVICE_ENV_FILE);
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null || parseServiceEnv(text).values[LAN_ENV] === undefined) return;
    const value = mode === RemoteAccessMode.Lan ? 'true' : 'false';
    await writeFile(file, upsertServiceEnv(text, LAN_ENV, value)).catch((error: unknown) => {
      this.log.warn(`could not update ${SERVICE_ENV_FILE}: ${error instanceof Error ? error.message : error}`);
    });
  }

  /** Whether Tailscale is installed, running and signed in on this machine, read now. */
  async tailscaleCheck(): Promise<TailscaleCheck> {
    const platform = consolePlatform(process.platform) ?? 'linux';
    try {
      const status = await this.tailscale.status();
      const state = status.running
        ? TailscaleState.Running
        : status.signedOut
          ? TailscaleState.SignedOut
          : TailscaleState.Stopped;
      return { state, detail: null, platform, dns_name: status.running ? status.dnsName : null };
    } catch (error) {
      if (!(error instanceof TailscaleUnavailable)) throw error;
      const state = {
        missing: TailscaleState.Missing,
        signed_out: TailscaleState.SignedOut,
        stopped: TailscaleState.Stopped,
        // A CLI that is there but cannot answer has nothing running behind it, as the macOS app before its first start.
        failed: TailscaleState.Stopped,
      }[error.problem];
      return { state, detail: error.problem === 'failed' ? error.message : null, platform, dns_name: null };
    }
  }

  /** Opens Tailscale's app on macOS, where the operator signs in. */
  async openTailscale(): Promise<void> {
    try {
      await this.tailscale.openApp();
    } catch (error) {
      if (error instanceof TailscaleUnavailable) throw new ApiError(424, ErrorCode.TailscaleUnavailable, error.message);
      throw error;
    }
  }

  /** Fails at once, before anything changes, when Tailscale cannot serve. */
  private async checkTailscale(localPort: number, httpsPort: number): Promise<void> {
    try {
      const status = await this.tailscale.status();
      if (status.signedOut) {
        throw new TailscaleUnavailable('Tailscale is signed out. Sign in to Tailscale, then try again.', 'signed_out');
      }
      if (!status.running) throw new TailscaleUnavailable('Tailscale is not running. Start Tailscale, then try again.');
      if (status.https === false) throw new TailscaleUnavailable(HTTPS_OFF);
      if (status.dnsName === null) {
        throw new TailscaleUnavailable(
          'Tailscale Serve needs MagicDNS. Turn on MagicDNS for the tailnet, then try again.',
        );
      }
      if ((await this.tailscale.holder(localPort, httpsPort)) === 'other') {
        throw new TailscaleUnavailable(
          `Another server already answers on Tailscale Serve’s HTTPS port ${httpsPort}. Remove it with \`tailscale serve\`, or pick another HTTPS port, then try again.`,
        );
      }
    } catch (error) {
      if (error instanceof TailscaleUnavailable) throw new ApiError(424, ErrorCode.TailscaleUnavailable, error.message);
      throw error;
    }
  }

  /**
   * Points Tailscale Serve's root route at the Remote port, unless it already does. Another server's route is left
   * alone. `checked` skips the status read `checkTailscale` just made.
   */
  private async publishOnTailscale(localPort: number, httpsPort: number, checked = false): Promise<void> {
    try {
      const status = await this.tailscale.status();
      if (!checked) {
        if (status.signedOut)
          throw new TailscaleUnavailable('Tailscale is signed out. Sign in to Tailscale, then Try again.');
        if (!status.running)
          throw new TailscaleUnavailable('Tailscale is not running. Start Tailscale, then Try again.');
        if (status.https === false) throw new TailscaleUnavailable(HTTPS_OFF);
      }
      const holder = await this.tailscale.holder(localPort, httpsPort);
      if (holder === 'other') {
        throw new TailscaleUnavailable(`Another server already answers on Tailscale Serve’s HTTPS port ${httpsPort}.`);
      }
      if (holder === 'none') await this.tailscale.serve(localPort, httpsPort);
      this.tailscaleAddress = status.dnsName === null ? null : tailscaleUrl(status.dnsName, httpsPort);
    } catch (error) {
      if (error instanceof TailscaleUnavailable) throw new ApiError(424, ErrorCode.TailscaleUnavailable, error.message);
      throw error;
    }
  }

  /** Removes the Serve route this console added; a route on that HTTPS port pointing elsewhere stays. */
  private async unpublish(localPort: number, httpsPort: number): Promise<void> {
    try {
      if ((await this.tailscale.holder(localPort, httpsPort)) === 'ours') await this.tailscale.off(httpsPort);
    } catch (error) {
      this.log.warn(`could not remove the Tailscale Serve route: ${error instanceof Error ? error.message : error}`);
    }
  }

  private open(mode: RemoteAccessMode, port: number): Promise<void> {
    const handler = this.handler;
    if (handler === null) throw new Error('Remote access opened before the daemon started');
    const server = createServer((request, response) => {
      markRemote(request);
      handler(request, response);
    });
    tuneListener(server);
    if (mode === RemoteAccessMode.Lan) {
      // Before any byte is read: a peer outside the private networks gets neither the page nor a socket.
      server.on('connection', (socket) => {
        if (!isPrivateAddress(socket.remoteAddress ?? '')) socket.destroy();
      });
    }
    this.hub.attach(server, true);
    const host = mode === RemoteAccessMode.Lan ? '0.0.0.0' : '127.0.0.1';
    return new Promise((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        reject(
          error.code === 'EADDRINUSE'
            ? new ApiError(409, ErrorCode.PortInUse, `port ${port} is in use`)
            : new Error(`could not open port ${port}: ${error.message}`),
        );
      });
      server.listen(port, host, () => {
        this.server = server;
        void this.readTailnet();
        this.log.log(`Remote access ${mode} on ${host}:${(server.address() as AddressInfo).port}`);
        resolve();
      });
    });
  }

  /** Closes the Remote port and every socket on it; Paired devices stay paired. */
  private async close(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    this.server = null;
    this.hub.closeRemote();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private addresses(): string[] {
    if (this.server === null) return [];
    if (this.stored.mode === RemoteAccessMode.Tailscale) {
      return this.tailscaleAddress === null ? [] : [this.tailscaleAddress];
    }
    const port = this.port();
    const lan = lanAddresses(networkInterfaces()).map((address) => `http://${address}:${port}`);
    // The `lan` listener answers on the tailnet address too; MagicDNS names it for devices on the tailnet.
    const dnsName = this.tailnet?.dnsName;
    return dnsName ? [...lan, `http://${dnsName}:${port}`] : lan;
  }

  /**
   * Reads Tailscale's state in the background. A slow or missing `tailscale` only drops the tailnet entry; the LAN
   * addresses never wait for it.
   */
  private readTailnet(): Promise<void> {
    this.tailnetReading ??= (async () => {
      const before = JSON.stringify(this.tailnet);
      try {
        const status = await this.tailscale.status();
        const ssh = status.running ? await this.tailscale.sshEnabled().catch(() => false) : false;
        this.tailnet = status.running ? { dnsName: status.dnsName, exitNode: status.exitNode, ssh } : null;
      } catch {
        this.tailnet = null;
      }
      this.tailnetReadAt = Date.now();
      if (JSON.stringify(this.tailnet) !== before) this.announce();
    })().finally(() => {
      this.tailnetReading = null;
    });
    return this.tailnetReading;
  }

  private tailnetView(): RemoteAccessView['tailnet'] {
    if (this.tailnet === null || this.server === null) return null;
    return {
      exit_node:
        this.tailnet.exitNode === null
          ? null
          : { name: this.tailnet.exitNode.name, online: this.tailnet.exitNode.online },
      ssh: this.tailnet.ssh,
    };
  }

  private announce(): void {
    const { device: _device, ...local } = this.view(null);
    const at = new Date().toISOString();
    this.hub.publish({ event: 'remote_access.changed', at, data: local }, 'loopback');
    this.hub.publish(
      { event: 'remote_access.changed', at, data: { ...local, active_devices: null, pending_devices: null } },
      'remote',
    );
  }
}
