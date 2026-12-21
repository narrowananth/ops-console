import {
  devicesNamed,
  type PairedDevice,
  PairedDeviceState,
  pairedDeviceSchema,
  pairingCodeSchema,
  RemoteAccessMode,
  type Runtime,
  remoteAccessSchema,
  Scope,
} from '@ops-console/shared';
import qrcode from 'qrcode-generator';
import { z } from 'zod';

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

type Answer<T> = { ok: true; data: T } | { ok: false; message: string };

/** One call to the daemon's own port with the session token: the CLI is a Loopback client (ADR 0003). */
export async function call<T extends z.ZodType>(
  runtime: Runtime,
  method: string,
  path: string,
  schema: T | null,
  body?: unknown,
): Promise<Answer<z.infer<T>>> {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Turning on Tailscale runs `tailscale serve`, which can take seconds.
    signal: AbortSignal.timeout(60_000),
  });
  const json: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (response.ok) {
    if (schema === null) return { ok: true, data: undefined as z.infer<T> };
    const parsed = schema.safeParse((json as { data?: unknown } | null)?.data);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, message: 'the daemon answered something unexpected' };
  }
  const error = errorSchema.safeParse(json);
  return { ok: false, message: error.success ? error.data.error.message : `the daemon answered ${response.status}` };
}

/** The value after `flag`, for each time it appears. */
function values(args: string[], flag: string): string[] {
  return args.flatMap((arg, at) => (arg === flag && args[at + 1] !== undefined ? [args[at + 1] as string] : []));
}

const MODES = Object.values(RemoteAccessMode) as string[];

const REMOTE_USAGE = 'Usage: ops-console remote [off|lan|tailscale] [--port <n>] | remote approval on|off';

/**
 * `remote [off|lan|tailscale] [--port <n>]`: prints Remote access, or changes it first. `remote approval on|off`
 * turns Require approval for new devices on or off.
 */
export async function remote(runtime: Runtime, args: string[]): Promise<number> {
  const mode = args[0];
  const approval = mode === 'approval' ? args[1] : undefined;
  if (mode === 'approval' ? approval !== 'on' && approval !== 'off' : mode !== undefined && !MODES.includes(mode)) {
    console.error(REMOTE_USAGE);
    return 2;
  }
  let answer: Answer<z.infer<typeof remoteAccessSchema>>;
  if (mode === undefined) {
    answer = await call(runtime, 'GET', '/remote-access', remoteAccessSchema);
  } else if (mode === 'approval') {
    answer = await call(runtime, 'PATCH', '/remote-access', remoteAccessSchema, {
      require_approval: approval === 'on',
    });
  } else {
    const port = values(args, '--port')[0];
    if (port !== undefined && !/^\d+$/.test(port)) {
      console.error('--port takes a port number.');
      return 2;
    }
    answer = await call(runtime, 'PUT', '/remote-access', remoteAccessSchema, {
      mode,
      ...(port === undefined ? {} : { port: Number(port) }),
    });
  }
  if (!answer.ok) {
    console.error(`Remote access did not change: ${answer.message}`);
    return 1;
  }
  printRemote(answer.data);
  return 0;
}

/** Remote access as `remote` and `up` print it. */
export function printRemote(view: z.infer<typeof remoteAccessSchema>): void {
  const lines = [
    `mode       ${view.mode}`,
    `port       ${view.port}`,
    `addresses  ${view.addresses.length === 0 ? '(none)' : view.addresses.join('\n           ')}`,
    `devices    ${view.active_devices ?? 0} active, ${view.pending_devices ?? 0} waiting for approval`,
    `approval   ${view.require_approval ? 'required for new devices' : 'off: a Pairing code alone lets a device in'}`,
  ];
  if (view.error !== null) lines.push(`error      ${view.error}`);
  if (view.mode === RemoteAccessMode.Lan) {
    lines.push('Plain HTTP: Pairing codes and Device tokens cross the network unencrypted. Tailscale is safer.');
  }
  console.log(lines.join('\n'));
}

/** The QR code as terminal blocks, two rows of modules to a line, with the quiet zone QR readers need. */
export function terminalQr(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  const quiet = 2;
  const dark = (row: number, col: number) => row >= 0 && col >= 0 && row < size && col < size && qr.isDark(row, col);
  const lines: string[] = [];
  for (let row = -quiet; row < size + quiet; row += 2) {
    let line = '';
    for (let col = -quiet; col < size + quiet; col++) {
      const top = dark(row, col);
      const bottom = dark(row + 1, col);
      // Light modules print as blocks, so the code reads on a dark terminal.
      line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

const SCOPE_NAMES = Object.values(Scope) as string[];

/** `pair [--scope <scope>]… [--name <label>]`: a Pairing code as a QR, a link and a code to type. */
export async function pair(runtime: Runtime, args: string[]): Promise<number> {
  const scopes = values(args, '--scope');
  const wrong = scopes.filter((scope) => !SCOPE_NAMES.includes(scope));
  if (wrong.length > 0) {
    console.error(`Unknown scope ${wrong.join(', ')}. Scopes: ${SCOPE_NAMES.join(', ')}.`);
    return 2;
  }
  const label = values(args, '--name')[0];
  const answer = await call(runtime, 'POST', '/pairing-codes', pairingCodeSchema, {
    scopes,
    ...(label === undefined ? {} : { label }),
  });
  if (!answer.ok) {
    console.error(`No Pairing code: ${answer.message}`);
    return 1;
  }
  const code = answer.data;
  console.log(terminalQr(code.link));
  console.log(`
link     ${code.link}
code     ${code.code}
scopes   ${code.scopes.join(', ')}
expires  ${new Date(code.expires_at).toLocaleTimeString()} (10 minutes, one use)`);
  if (code.scopes.includes(Scope.Sessions)) console.log('The agent can run commands on this machine for that device.');
  return 0;
}

/** The minutes and seconds left on a wait, `7:42`. */
function left(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function row(device: PairedDevice, now: number): string {
  const seen = device.last_seen_at.slice(0, 16).replace('T', ' ');
  const state =
    device.state === PairedDeviceState.Pending && device.approval_expires_at !== null
      ? `pending (${left(device.approval_expires_at, now)} left)`
      : device.state;
  return [
    device.id,
    device.verification_code,
    state,
    device.route,
    seen,
    device.last_address ?? '-',
    device.scopes.join(','),
    device.name,
  ].join('  ');
}

const DEVICES_USAGE = 'Usage: ops-console devices [approve|deny|revoke <code-or-id>]';

const waiting = (device: PairedDevice) => device.state === PairedDeviceState.Pending;

/** What each action does to the one device it names, and what it says after. */
const ACTIONS = {
  approve: {
    method: 'POST',
    path: (id: string) => `/paired-devices/${encodeURIComponent(id)}/approve`,
    // Only a waiting device is approved, though an active one may show the same code.
    wants: waiting,
    none: 'No device waiting for approval shows',
    done: (device: PairedDevice) =>
      `Approved ${device.name} (${device.verification_code}). It gets in on its next try.`,
    failed: 'Could not approve',
  },
  deny: {
    method: 'DELETE',
    path: (id: string) => `/paired-devices/${encodeURIComponent(id)}`,
    wants: waiting,
    none: 'No device waiting for approval shows',
    done: (device: PairedDevice) =>
      `Denied ${device.name} (${device.verification_code}). It can pair again only with a new code.`,
    failed: 'Could not deny',
  },
  revoke: {
    method: 'DELETE',
    path: (id: string) => `/paired-devices/${encodeURIComponent(id)}`,
    wants: (_device: PairedDevice) => true,
    none: 'No Paired device is',
    done: (device: PairedDevice) =>
      `Revoked ${device.name} (${device.id}): its next request is refused and its open sockets close.`,
    failed: 'Could not revoke',
  },
} as const;

/**
 * `devices` lists Paired devices. `devices approve <code>` lets in the waiting device that shows the code, `devices
 * deny <code>` turns it away, and `devices revoke <id>` ends a device at once. A code two devices show acts on neither.
 */
export async function devices(runtime: Runtime, args: string[]): Promise<number> {
  const verb = args[0];
  if (verb !== undefined && !Object.hasOwn(ACTIONS, verb)) {
    console.error(DEVICES_USAGE);
    return 2;
  }
  const named = args[1];
  if (verb !== undefined && named === undefined) {
    console.error(DEVICES_USAGE);
    return 2;
  }
  const listed = await call(runtime, 'GET', '/paired-devices', z.array(pairedDeviceSchema));
  if (!listed.ok) {
    console.error(`Could not list Paired devices: ${listed.message}`);
    return 1;
  }
  if (verb === undefined || named === undefined) {
    if (listed.data.length === 0) {
      console.log('No devices paired.');
      return 0;
    }
    const now = Date.now();
    console.log('id  code  state  route  last seen  last address  scopes  name');
    for (const device of listed.data) console.log(row(device, now));
    return 0;
  }
  const action = ACTIONS[verb as keyof typeof ACTIONS];
  const found = devicesNamed(listed.data, named).filter(action.wants);
  if (found.length === 0) {
    console.error(`${action.none} ${named}.`);
    return 1;
  }
  if (found.length > 1) {
    console.error(`More than one device shows ${named}; name it by its id from ops-console devices.`);
    return 1;
  }
  const device = found[0] as PairedDevice;
  const answer = await call(runtime, action.method, action.path(device.id), null);
  if (!answer.ok) {
    console.error(`${action.failed} ${device.name}: ${answer.message}`);
    return 1;
  }
  console.log(action.done(device));
  return 0;
}
