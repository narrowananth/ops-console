import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { type Device, DevicePlatform, DeviceState, type DeviceTool, LOCAL_DEVICE_SOURCE } from '@ops-console/shared';

export type CommandResult = { code: number; stdout: string; stderr: string };

/** Runs the device tools. A test hands in a fake. */
export interface DeviceRunner {
  /** Runs `bin` with `args` and no shell; a missing program answers code 127. */
  run(bin: string, args: string[], timeoutMs?: number): Promise<CommandResult>;
  /** Starts a program that outlives the call, such as an emulator window. */
  start(bin: string, args: string[]): void;
}

export const DEVICE_RUNNER = Symbol('DEVICE_RUNNER');

const RUN_TIMEOUT_MS = 20_000;

/** The real runner: `execFile`, output as text, at most 16 MiB of it. */
export class ExecDeviceRunner implements DeviceRunner {
  run(bin: string, args: string[], timeoutMs = RUN_TIMEOUT_MS): Promise<CommandResult> {
    return new Promise((resolve) => {
      execFile(
        bin,
        args,
        { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (!error) return resolve({ code: 0, stdout, stderr });
          const code = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : Number(error.code ?? 1) || 1;
          resolve({ code, stdout: stdout ?? '', stderr: stderr || error.message });
        },
      );
    });
  }

  start(bin: string, args: string[]): void {
    const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  }
}

/** `adb` and `emulator`: from the Android SDK the environment names, else the PATH. */
export function androidBin(name: 'adb' | 'emulator', env: NodeJS.ProcessEnv = process.env): string {
  const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  if (sdk) {
    const file = path.join(sdk, name === 'adb' ? 'platform-tools' : 'emulator', name);
    if (existsSync(file)) return file;
  }
  return name;
}

/** `iOS 18.2` from a runtime id such as `com.apple.CoreSimulator.SimRuntime.iOS-18-2`. */
export function runtimeLabel(id: string): string {
  const tail = id.split('.').at(-1) ?? id;
  const [os, ...version] = tail.split('-');
  return version.length > 0 ? `${os} ${version.join('.')}` : tail;
}

const stateOf = (state: string): DeviceState =>
  state === 'Booted' ? DeviceState.Booted : state === 'Shutdown' ? DeviceState.Shutdown : DeviceState.Other;

/** The simulators `xcrun simctl list devices --json` names, the available ones only. */
export function parseSimctl(json: string, source = LOCAL_DEVICE_SOURCE): Device[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const devices = (parsed as { devices?: Record<string, unknown> }).devices;
  if (typeof devices !== 'object' || devices === null) return [];
  const out: Device[] = [];
  for (const [runtime, list] of Object.entries(devices)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list as { udid?: unknown; name?: unknown; state?: unknown; isAvailable?: unknown }[]) {
      if (typeof entry.udid !== 'string' || typeof entry.name !== 'string' || entry.isAvailable === false) continue;
      out.push({
        id: entry.udid,
        name: entry.name,
        platform: DevicePlatform.Ios,
        runtime: runtimeLabel(runtime),
        state: stateOf(String(entry.state ?? '')),
        source,
      });
    }
  }
  return out;
}

/** The running emulators and phones `adb devices -l` names: serial, model and state. */
export function parseAdbDevices(text: string): { serial: string; model: string | null; online: boolean }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('List of devices') && !line.startsWith('*'))
    .flatMap((line) => {
      const [serial, state, ...rest] = line.split(/\s+/);
      if (!serial || !state) return [];
      const model = rest.find((part) => part.startsWith('model:'))?.slice('model:'.length) ?? null;
      return [{ serial, model: model?.replaceAll('_', ' ') ?? null, online: state === 'device' }];
    });
}

/** The AVD names `emulator -list-avds` prints, without its log lines. */
export function parseAvds(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+$/.test(line));
}

/** The first version number in a tool's output, such as `Xcode 16.2` or `35.0.2`. */
export function versionOf(output: string, prefix = ''): string | null {
  const match = output.match(/(\d+(?:\.\d+)+)/);
  return match?.[1] ? `${prefix}${match[1]}` : null;
}

/** Each device tool on this machine and its version. */
export async function readTools(runner: DeviceRunner, platform = process.platform): Promise<DeviceTool[]> {
  const [xcode, adb, emulator] = await Promise.all([
    platform === 'darwin' ? runner.run('xcodebuild', ['-version'], 8_000) : null,
    runner.run(androidBin('adb'), ['version'], 8_000),
    runner.run(androidBin('emulator'), ['-version'], 8_000),
  ]);
  const ok = (result: CommandResult | null) => (result && result.code === 0 ? result.stdout : null);
  const adbOut = ok(adb);
  return [
    { id: 'simctl', name: 'Xcode simulators', version: ok(xcode) ? versionOf(ok(xcode) ?? '', 'Xcode ') : null },
    {
      id: 'adb',
      name: 'Android Debug Bridge',
      // `adb version` names the protocol first and the platform-tools release on its second line.
      version: adbOut ? (versionOf(adbOut.split('\n')[1] ?? '') ?? versionOf(adbOut)) : null,
    },
    { id: 'emulator', name: 'Android Emulator', version: ok(emulator) ? versionOf(ok(emulator) ?? '') : null },
  ];
}

/**
 * This machine's simulators and emulators: iOS simulators from simctl, running Android emulators and phones from adb
 * (each named by its AVD), and the AVDs not running as off.
 */
export async function readLocalDevices(
  runner: DeviceRunner,
  tools: DeviceTool[],
): Promise<{ devices: Device[]; error: string | null }> {
  const has = (id: DeviceTool['id']) => tools.some((tool) => tool.id === id && tool.version !== null);
  const errors: string[] = [];
  const devices: Device[] = [];
  if (has('simctl')) {
    const listed = await runner.run('xcrun', ['simctl', 'list', 'devices', '--json']);
    if (listed.code === 0) devices.push(...parseSimctl(listed.stdout));
    else errors.push(`simctl: ${firstLine(listed.stderr)}`);
  }
  const running = new Set<string>();
  if (has('adb')) {
    const listed = await runner.run(androidBin('adb'), ['devices', '-l']);
    if (listed.code !== 0) errors.push(`adb: ${firstLine(listed.stderr)}`);
    for (const one of listed.code === 0 ? parseAdbDevices(listed.stdout) : []) {
      let name = one.model ?? one.serial;
      if (one.serial.startsWith('emulator-')) {
        const avd = await runner.run(androidBin('adb'), ['-s', one.serial, 'emu', 'avd', 'name'], 5_000);
        const first = avd.code === 0 ? avd.stdout.split('\n')[0]?.trim() : '';
        if (first) {
          name = first;
          running.add(first);
        }
      }
      devices.push({
        id: one.serial,
        name,
        platform: DevicePlatform.Android,
        runtime: null,
        state: one.online ? DeviceState.Booted : DeviceState.Other,
        source: LOCAL_DEVICE_SOURCE,
      });
    }
  }
  if (has('emulator')) {
    const listed = await runner.run(androidBin('emulator'), ['-list-avds']);
    for (const avd of listed.code === 0 ? parseAvds(listed.stdout) : []) {
      if (running.has(avd)) continue;
      devices.push({
        id: avd,
        name: avd,
        platform: DevicePlatform.Android,
        runtime: null,
        state: DeviceState.Shutdown,
        source: LOCAL_DEVICE_SOURCE,
      });
    }
  }
  return { devices, error: errors.length > 0 ? errors.join('; ') : null };
}

const firstLine = (text: string) => text.trim().split('\n')[0]?.slice(0, 300) || 'failed';
