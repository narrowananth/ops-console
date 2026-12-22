import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  DEVICES_DEFAULT,
  DEVICES_SETTING,
  type Device,
  type DeviceAction,
  DevicePlatform,
  type DeviceSource,
  type DeviceSourceCheck,
  type DeviceSourceConfig,
  type DeviceSourceInput,
  DeviceSourceKind,
  DeviceState,
  type DevicesSetting,
  type DevicesView,
  type DeviceTool,
  deviceSourceConfigSchema,
  devicesSettingSchema,
  ErrorCode,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { checkSource, DEVICE_FETCH, type DeviceFetch } from './device-sources';
import { androidBin, DEVICE_RUNNER, type DeviceRunner, readLocalDevices, readTools } from './local-devices';

/** Settings key of the saved Device sources; their tokens are in the Keychain under `device-source:<id>`. */
export const DEVICE_SOURCES_SETTING = 'device_sources';

const savedSourceSchema = z.object({
  id: z.string(),
  config: deviceSourceConfigSchema,
  has_token: z.boolean().default(false),
});
const savedSourcesSchema = z.array(savedSourceSchema).max(50);
type SavedSource = z.infer<typeof savedSourceSchema>;

const tokenKey = (id: string) => `device-source:${id}`;
/** Tool versions are read again after this long, or when the operator asks. */
const TOOLS_TTL_MS = 5 * 60_000;

const notFound = (what: string) => new ApiError(404, ErrorCode.NotFound, `${what} not found`);
const invalid = (message: string) => new ApiError(409, ErrorCode.InvalidState, message);

/**
 * Devices: the simulators and emulators on this machine, and Device sources elsewhere (a Mac over SSH, Expo
 * Simulators, a Simlock pool). Lists them, starts and stops this machine's, checks each source, and runs the agents'
 * device tools while Agent device access is on.
 */
@Injectable()
export class DevicesService {
  private tools: { at: number; list: DeviceTool[] } | null = null;
  private readonly checks = new Map<string, DeviceSourceCheck & { devices: Device[] }>();

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(DEVICE_RUNNER) private readonly runner: DeviceRunner,
    @Inject(DEVICE_FETCH) private readonly fetcher: DeviceFetch,
  ) {
    registry.register({ key: DEVICES_SETTING, schema: devicesSettingSchema, default: DEVICES_DEFAULT });
    registry.register({ key: DEVICE_SOURCES_SETTING, schema: savedSourcesSchema, default: [] });
  }

  setting(): DevicesSetting {
    return this.settings.get(DEVICES_SETTING, devicesSettingSchema);
  }

  /** Whether the agents get the device tools: the Device hub and Agent device access are both on. */
  agentAccess(): boolean {
    const setting = this.setting();
    return setting.enabled && setting.agent_access;
  }

  private saved(): SavedSource[] {
    return this.settings.get(DEVICE_SOURCES_SETTING, savedSourcesSchema);
  }

  private save(sources: SavedSource[]): void {
    this.settings.update({ [DEVICE_SOURCES_SETTING]: sources });
  }

  async toolList(fresh = false): Promise<DeviceTool[]> {
    if (!fresh && this.tools && Date.now() - this.tools.at < TOOLS_TTL_MS) return this.tools.list;
    const list = await readTools(this.runner);
    this.tools = { at: Date.now(), list };
    return list;
  }

  async view(fresh = false): Promise<DevicesView> {
    const setting = this.setting();
    const tools = await this.toolList(fresh);
    const local = setting.enabled ? await readLocalDevices(this.runner, tools) : null;
    const platforms = [
      ...(tools.some((tool) => tool.id === 'simctl' && tool.version) ? [DevicePlatform.Ios] : []),
      ...(tools.some((tool) => tool.id !== 'simctl' && tool.version) ? [DevicePlatform.Android] : []),
    ];
    return {
      setting,
      tools,
      local: { devices: local?.devices ?? null, platforms, error: local?.error ?? null },
      sources: this.saved().map((one) => this.sourceOf(one)),
    };
  }

  private sourceOf(one: SavedSource): DeviceSource {
    const check = this.checks.get(one.id);
    return {
      id: one.id,
      config: one.config,
      has_token: one.has_token,
      check: check ? { ok: check.ok, detail: check.detail, at: check.at } : null,
    };
  }

  /** Turns the Device hub or Agent device access on or off. Agent access needs the hub; the hub off turns it off. */
  updateSetting(patch: Partial<DevicesSetting>): DevicesSetting {
    const next = { ...this.setting(), ...patch };
    if (patch.agent_access === true && !next.enabled) throw invalid('Turn the Device hub on first');
    if (!next.enabled) next.agent_access = false;
    this.settings.update({ [DEVICES_SETTING]: next });
    return next;
  }

  private async storeToken(id: string, config: DeviceSourceConfig, token: string | undefined): Promise<boolean | null> {
    if (token === undefined) return null;
    if (config.kind === DeviceSourceKind.Ssh) return false;
    if (token === '') {
      await this.keychain.delete(tokenKey(id));
      return false;
    }
    await this.keychain.set(tokenKey(id), token);
    return true;
  }

  async addSource(input: DeviceSourceInput): Promise<DeviceSource> {
    const id = randomUUID();
    const stored = await this.storeToken(id, input.source, input.token);
    const one: SavedSource = { id, config: input.source, has_token: stored ?? false };
    this.save([...this.saved(), one]);
    await this.check(id);
    return this.sourceOf(one);
  }

  async updateSource(id: string, input: DeviceSourceInput): Promise<DeviceSource> {
    const sources = this.saved();
    const had = sources.find((one) => one.id === id);
    if (!had) throw notFound('Device source');
    if (had.config.kind !== input.source.kind) throw invalid('A Device source keeps its kind');
    const stored = await this.storeToken(id, input.source, input.token);
    const one: SavedSource = { id, config: input.source, has_token: stored ?? had.has_token };
    this.save(sources.map((entry) => (entry.id === id ? one : entry)));
    await this.check(id);
    return this.sourceOf(one);
  }

  async removeSource(id: string): Promise<void> {
    const sources = this.saved();
    const had = sources.find((one) => one.id === id);
    if (!had) throw notFound('Device source');
    if (had.has_token) await this.keychain.delete(tokenKey(id));
    this.checks.delete(id);
    this.save(sources.filter((one) => one.id !== id));
  }

  /** Checks one source now, and keeps what it found. */
  async check(id: string): Promise<DeviceSource> {
    const one = this.saved().find((entry) => entry.id === id);
    if (!one) throw notFound('Device source');
    const token = one.has_token
      ? await this.keychain.get(tokenKey(id))
      : one.config.kind === DeviceSourceKind.Eas
        ? (process.env.EXPO_TOKEN ?? null)
        : null;
    const found = await checkSource(id, one.config, token, { runner: this.runner, fetch: this.fetcher });
    this.checks.set(id, { ...found, at: new Date().toISOString() });
    return this.sourceOf(one);
  }

  /** Checks every source, one after another. */
  async checkAll(): Promise<DeviceSource[]> {
    const out: DeviceSource[] = [];
    for (const one of this.saved()) out.push(await this.check(one.id));
    return out;
  }

  private requireHub(): void {
    if (!this.setting().enabled) throw invalid('The Device hub is off: turn it on in Settings › Devices');
  }

  /** Every device: this machine's, then each source's from its last check. */
  async devices(): Promise<Device[]> {
    this.requireHub();
    const local = await readLocalDevices(this.runner, await this.toolList());
    return [...local.devices, ...[...this.checks.values()].flatMap((check) => check.devices)];
  }

  private async localDevice(id: string): Promise<Device> {
    this.requireHub();
    const local = await readLocalDevices(this.runner, await this.toolList());
    const device = local.devices.find((one) => one.id === id);
    if (!device) throw notFound('Device on this machine');
    return device;
  }

  private async must(bin: string, args: string[], what: string): Promise<string> {
    const done = await this.runner.run(bin, args, 60_000);
    if (done.code !== 0) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `${what} failed: ${done.stderr.trim().split('\n')[0] ?? ''}`);
    }
    return done.stdout;
  }

  /** Starts or stops a device on this machine. An iOS simulator opens in Simulator; an AVD starts its emulator. */
  async act(id: string, input: DeviceAction): Promise<Device> {
    const device = await this.localDevice(id);
    if (device.platform === DevicePlatform.Ios) {
      if (input.action === 'boot') {
        if (device.state !== DeviceState.Booted) await this.must('xcrun', ['simctl', 'boot', id], 'Boot');
        this.runner.start('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', id]);
      } else if (device.state !== DeviceState.Shutdown) {
        await this.must('xcrun', ['simctl', 'shutdown', id], 'Shut down');
      }
    } else if (input.action === 'boot') {
      if (device.state === DeviceState.Shutdown) this.runner.start(androidBin('emulator'), ['-avd', id]);
    } else if (device.state !== DeviceState.Shutdown) {
      await this.must(androidBin('adb'), ['-s', id, 'emu', 'kill'], 'Shut down');
    }
    const state = input.action === 'boot' ? DeviceState.Booted : DeviceState.Shutdown;
    return { ...device, state };
  }

  /** Opens a link on a running device on this machine. */
  async openUrl(id: string, url: string): Promise<void> {
    const device = await this.localDevice(id);
    if (device.state !== DeviceState.Booted) throw invalid(`${device.name} is not running: boot it first`);
    if (device.platform === DevicePlatform.Ios) await this.must('xcrun', ['simctl', 'openurl', id, url], 'Open link');
    else
      await this.must(
        androidBin('adb'),
        ['-s', id, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url],
        'Open link',
      );
  }

  /** A PNG of a running device's screen on this machine. */
  async screenshot(id: string): Promise<string> {
    const device = await this.localDevice(id);
    if (device.state !== DeviceState.Booted) throw invalid(`${device.name} is not running: boot it first`);
    const dir = await mkdtemp(path.join(tmpdir(), 'ops-console-device-'));
    const file = path.join(dir, 'screen.png');
    try {
      if (device.platform === DevicePlatform.Ios) {
        await this.must('xcrun', ['simctl', 'io', id, 'screenshot', '--type=png', file], 'Screenshot');
      } else {
        await this.must(
          androidBin('adb'),
          ['-s', id, 'shell', 'screencap', '-p', '/sdcard/ops-console.png'],
          'Screenshot',
        );
        await this.must(androidBin('adb'), ['-s', id, 'pull', '/sdcard/ops-console.png', file], 'Screenshot');
      }
      return (await readFile(file)).toString('base64');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
