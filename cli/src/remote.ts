import {
  devicesNamed,
  type PairedDevice,
  PairedDeviceState,
  pairedDeviceSchema,
  pairingCodeSchema,
  RemoteAccessMode,
  type Runtime,
  remoteAccessSchema,
  SCOPE_BUNDLES,
  SCRIPT_TOKEN_MAX_DAYS,
  Scope,
  ScopeBundle,
  scriptTokenMadeSchema,
  scriptTokenSchema,
  signOutsSchema,
  unusedPairingCodeSchema,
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
const BUNDLE_NAMES = Object.values(ScopeBundle) as string[];

/** The Scopes `--bundle` and `--scope` name together, or a message saying which name is wrong. */
function scopesFrom(args: string[]): { ok: true; scopes: Scope[] } | { ok: false; message: string } {
  const named = values(args, '--scope');
  const wrong = named.filter((scope) => !SCOPE_NAMES.includes(scope));
  if (wrong.length > 0)
    return { ok: false, message: `Unknown scope ${wrong.join(', ')}. Scopes: ${SCOPE_NAMES.join(', ')}.` };
  const bundles = values(args, '--bundle');
  const wrongBundle = bundles.filter((bundle) => !BUNDLE_NAMES.includes(bundle));
  if (wrongBundle.length > 0) {
    return { ok: false, message: `Unknown bundle ${wrongBundle.join(', ')}. Bundles: ${BUNDLE_NAMES.join(', ')}.` };
  }
  const scopes = new Set<Scope>(named as Scope[]);
  for (const bundle of bundles) for (const scope of SCOPE_BUNDLES[bundle as ScopeBundle]) scopes.add(scope);
  return { ok: true, scopes: [...scopes] };
}

const PAIR_USAGE =
  'Usage: ops-console pair [--bundle <bundle>] [--scope <scope>]… [--name <label>] [--address <url>] | pair list | pair cancel <id>';

/**
 * `pair [--bundle <bundle>] [--scope <scope>]… [--name <label>] [--address <url>]`: a Pairing code as a QR, a link
 * and a code to type. `pair list` shows the unused codes; `pair cancel <id>` ends one.
 */
export async function pair(runtime: Runtime, args: string[]): Promise<number> {
  if (args[0] === 'list') return pairList(runtime);
  if (args[0] === 'cancel') {
    const id = args[1];
    if (id === undefined) {
      console.error(PAIR_USAGE);
      return 2;
    }
    const answer = await call(runtime, 'DELETE', `/pairing-codes/${encodeURIComponent(id)}`, null);
    if (!answer.ok) {
      console.error(`Could not cancel ${id}: ${answer.message}`);
      return 1;
    }
    console.log(`Cancelled ${id}: its link and code no longer pair a device.`);
    return 0;
  }
  if (args[0] !== undefined && !args[0].startsWith('--')) {
    console.error(PAIR_USAGE);
    return 2;
  }
  const picked = scopesFrom(args);
  if (!picked.ok) {
    console.error(picked.message);
    return 2;
  }
  const label = values(args, '--name')[0];
  const address = values(args, '--address')[0];
  const answer = await call(runtime, 'POST', '/pairing-codes', pairingCodeSchema, {
    scopes: picked.scopes,
    ...(label === undefined ? {} : { label }),
    ...(address === undefined ? {} : { address }),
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
expires  ${new Date(code.expires_at).toLocaleTimeString()} (10 minutes, one use)
id       ${code.id} (ops-console pair cancel ${code.id} ends it)`);
  if (code.scopes.includes(Scope.Sessions)) console.log('The agent can run commands on this machine for that device.');
  return 0;
}

async function pairList(runtime: Runtime): Promise<number> {
  const listed = await call(runtime, 'GET', '/pairing-codes', z.array(unusedPairingCodeSchema));
  if (!listed.ok) {
    console.error(`Could not list Pairing codes: ${listed.message}`);
    return 1;
  }
  if (listed.data.length === 0) {
    console.log('No unused Pairing codes.');
    return 0;
  }
  const now = Date.now();
  console.log('id  left  address  scopes  label');
  for (const code of listed.data) {
    console.log(
      [code.id, left(code.expires_at, now), code.address, code.scopes.join(','), code.label ?? '-'].join('  '),
    );
  }
  return 0;
}

const TOKENS_USAGE =
  'Usage: ops-console tokens [list] | tokens issue <name> [--bundle <bundle>] [--scope <scope>]… [--days <n>] | tokens revoke <id>';

/** A Script token lives this many days unless `--days` says otherwise. */
const SCRIPT_TOKEN_DEFAULT_DAYS = 30;

/** `tokens [list]`, `tokens issue <name> …`, `tokens revoke <id>`: Script tokens for scripts on any port. */
export async function tokens(runtime: Runtime, args: string[]): Promise<number> {
  const verb = args[0] ?? 'list';
  if (verb === 'list') {
    const listed = await call(runtime, 'GET', '/script-tokens', z.array(scriptTokenSchema));
    if (!listed.ok) {
      console.error(`Could not list Script tokens: ${listed.message}`);
      return 1;
    }
    if (listed.data.length === 0) {
      console.log('No Script tokens.');
      return 0;
    }
    console.log('id  state  expires  last used  scopes  name');
    for (const token of listed.data) {
      console.log(
        [
          token.id,
          token.state,
          token.expires_at.slice(0, 10),
          token.last_used_at?.slice(0, 16).replace('T', ' ') ?? 'never',
          token.scopes.join(','),
          token.name,
        ].join('  '),
      );
    }
    return 0;
  }
  if (verb === 'revoke') {
    const id = args[1];
    if (id === undefined) {
      console.error(TOKENS_USAGE);
      return 2;
    }
    const answer = await call(runtime, 'DELETE', `/script-tokens/${encodeURIComponent(id)}`, null);
    if (!answer.ok) {
      console.error(`Could not revoke ${id}: ${answer.message}`);
      return 1;
    }
    console.log(`Revoked ${id}: its next request is refused.`);
    return 0;
  }
  const name = args[1];
  if (verb !== 'issue' || name === undefined || name.startsWith('--')) {
    console.error(TOKENS_USAGE);
    return 2;
  }
  const picked = scopesFrom(args);
  if (!picked.ok) {
    console.error(picked.message);
    return 2;
  }
  const days = values(args, '--days')[0] ?? String(SCRIPT_TOKEN_DEFAULT_DAYS);
  if (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > SCRIPT_TOKEN_MAX_DAYS) {
    console.error(`--days takes 1 to ${SCRIPT_TOKEN_MAX_DAYS}.`);
    return 2;
  }
  const answer = await call(runtime, 'POST', '/script-tokens', scriptTokenMadeSchema, {
    name,
    scopes: picked.scopes,
    ttl_days: Number(days),
  });
  if (!answer.ok) {
    console.error(`No Script token: ${answer.message}`);
    return 1;
  }
  const made = answer.data;
  console.log(`token    ${made.token}
id       ${made.script_token.id}
scopes   ${made.script_token.scopes.join(', ')}
expires  ${made.script_token.expires_at.slice(0, 10)}
Shown once: keep it somewhere safe. Send it as Authorization: Bearer <token>.`);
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

const DEVICES_USAGE = 'Usage: ops-console devices [approve|deny|revoke <code-or-id>] | devices revoke --all';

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
  if (verb === 'revoke' && named === '--all') return signOutAll(runtime);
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

/** `devices revoke --all`: Sign out all other devices, every Paired device and every Sign-in. */
async function signOutAll(runtime: Runtime): Promise<number> {
  const answer = await call(runtime, 'POST', '/sign-outs', signOutsSchema);
  if (!answer.ok) {
    console.error(`Could not sign out other devices: ${answer.message}`);
    return 1;
  }
  console.log(
    `Signed out ${answer.data.devices} Paired device${answer.data.devices === 1 ? '' : 's'} and ${answer.data.sign_ins} browser${answer.data.sign_ins === 1 ? '' : 's'} on this machine.`,
  );
  return 0;
}
