import {
  type Device,
  DevicePlatform,
  type DeviceSourceConfig,
  DeviceSourceKind,
  DeviceState,
} from '@ops-console/shared';
import { type DeviceRunner, parseAdbDevices, parseSimctl } from './local-devices';

/** What a check found: whether the source answered, what it said, and the devices it lists. */
export type SourceCheck = { ok: boolean; detail: string; devices: Device[] };

/** The `fetch` the checks call. A test hands in a stand-in. */
export type DeviceFetch = (url: string, init: RequestInit) => Promise<Response>;
export const DEVICE_FETCH = Symbol('DEVICE_FETCH');

export const EXPO_GRAPHQL_URL = 'https://api.expo.dev/graphql';
const CHECK_TIMEOUT_MS = 12_000;

/** The ssh arguments that reach `target` without a prompt: keys only, a short connect wait. */
export function sshArgs(config: Extract<DeviceSourceConfig, { kind: DeviceSourceKind.Ssh }>, command: string[]) {
  return [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=8',
    ...(config.port === null ? [] : ['-p', String(config.port)]),
    ...(config.identity_file === null ? [] : ['-i', config.identity_file]),
    '--',
    config.target,
    ...command,
  ];
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** A Mac or Linux machine over SSH: its simulators through simctl, else its emulators through adb. */
async function checkSsh(
  id: string,
  config: Extract<DeviceSourceConfig, { kind: DeviceSourceKind.Ssh }>,
  runner: DeviceRunner,
): Promise<SourceCheck> {
  const simctl = await runner.run('ssh', sshArgs(config, ['xcrun', 'simctl', 'list', 'devices', '--json']));
  if (simctl.code === 255) {
    return { ok: false, detail: `Could not reach ${config.target}: ${firstLine(simctl.stderr)}`, devices: [] };
  }
  if (simctl.code === 0) {
    const devices = parseSimctl(simctl.stdout, id);
    return { ok: true, detail: `Reached ${config.target}: ${plural(devices.length, 'simulator')}`, devices };
  }
  const adb = await runner.run('ssh', sshArgs(config, ['adb', 'devices', '-l']));
  if (adb.code === 0) {
    const devices = parseAdbDevices(adb.stdout).map(
      (one): Device => ({
        id: one.serial,
        name: one.model ?? one.serial,
        platform: DevicePlatform.Android,
        runtime: null,
        state: one.online ? DeviceState.Booted : DeviceState.Other,
        source: id,
      }),
    );
    return { ok: true, detail: `Reached ${config.target}: ${plural(devices.length, 'emulator')}`, devices };
  }
  return {
    ok: false,
    detail: `Reached ${config.target}, but it has neither Xcode's simctl nor adb on its PATH.`,
    devices: [],
  };
}

async function withTimeout(fetcher: DeviceFetch, url: string, init: RequestInit): Promise<Response> {
  return fetcher(url, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
}

/** Expo Simulators: who the token signs in as. Sessions start only when a device is opened, as each one bills. */
async function checkEas(token: string | null, fetcher: DeviceFetch): Promise<SourceCheck> {
  if (!token) return { ok: false, detail: 'No Expo access token: paste one, or set EXPO_TOKEN.', devices: [] };
  try {
    const response = await withTimeout(fetcher, EXPO_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        query: '{ meActor { __typename ... on User { username } ... on Robot { firstName } } }',
      }),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, detail: 'Expo refused the access token.', devices: [] };
    }
    if (!response.ok) return { ok: false, detail: `Expo answered HTTP ${response.status}.`, devices: [] };
    const body = (await response.json()) as {
      data?: { meActor?: { __typename?: string; username?: string; firstName?: string } | null };
    };
    const actor = body.data?.meActor;
    if (!actor) return { ok: false, detail: 'Expo refused the access token.', devices: [] };
    const name = actor.username ?? actor.firstName ?? actor.__typename ?? 'a robot';
    return { ok: true, detail: `Signed in to Expo as ${name}`, devices: [] };
  } catch (error) {
    return { ok: false, detail: `Could not reach Expo: ${(error as Error).message}`, devices: [] };
  }
}

/** A Simlock gateway: who the agent token is, from `GET /v1/identity`. */
async function checkSimlock(
  config: Extract<DeviceSourceConfig, { kind: DeviceSourceKind.Simlock }>,
  token: string | null,
  fetcher: DeviceFetch,
): Promise<SourceCheck> {
  const gateway = config.gateway_url.replace(/\/$/, '');
  if (!token) return { ok: false, detail: 'No agent token for the gateway: paste one.', devices: [] };
  try {
    const response = await withTimeout(fetcher, `${gateway}/v1/identity`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, detail: 'The Simlock gateway refused the agent token.', devices: [] };
    }
    if (!response.ok) {
      return { ok: false, detail: `The Simlock gateway answered HTTP ${response.status}.`, devices: [] };
    }
    const body = (await response.json()) as { name?: unknown; role?: unknown };
    if (typeof body.name !== 'string') {
      return { ok: false, detail: 'The Simlock gateway sent an answer the console could not read.', devices: [] };
    }
    const role = typeof body.role === 'string' ? ` (${body.role})` : '';
    return { ok: true, detail: `Signed in to the gateway as ${body.name}${role}`, devices: [] };
  } catch (error) {
    return {
      ok: false,
      detail: `Could not reach the Simlock gateway at ${gateway}: ${(error as Error).message}`,
      devices: [],
    };
  }
}

/** Checks one Device source: SSH by running simctl or adb there, Expo and Simlock by asking who the token is. */
export function checkSource(
  id: string,
  config: DeviceSourceConfig,
  token: string | null,
  deps: { runner: DeviceRunner; fetch: DeviceFetch },
): Promise<SourceCheck> {
  switch (config.kind) {
    case DeviceSourceKind.Ssh:
      return checkSsh(id, config, deps.runner);
    case DeviceSourceKind.Eas:
      return checkEas(token, deps.fetch);
    case DeviceSourceKind.Simlock:
      return checkSimlock(config, token, deps.fetch);
  }
}

const firstLine = (text: string) => text.trim().split('\n')[0]?.slice(0, 300) || 'no answer';
