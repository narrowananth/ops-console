import {
  type PairedDevice,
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

/** `remote [off|lan|tailscale] [--port <n>]`: prints Remote access, or changes it first. */
export async function remote(runtime: Runtime, args: string[]): Promise<number> {
  const mode = args[0];
  if (mode !== undefined && !MODES.includes(mode)) {
    console.error('Usage: ops-console remote [off|lan|tailscale] [--port <n>]');
    return 2;
  }
  let answer: Answer<z.infer<typeof remoteAccessSchema>>;
  if (mode === undefined) {
    answer = await call(runtime, 'GET', '/remote-access', remoteAccessSchema);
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
    `devices    ${view.active_devices ?? 0} active`,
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

function row(device: PairedDevice): string {
  const seen = device.last_seen_at.slice(0, 16).replace('T', ' ');
  return [
    device.id,
    device.state,
    device.route,
    seen,
    device.last_address ?? '-',
    device.scopes.join(','),
    device.name,
  ].join('  ');
}

/** `devices` lists Paired devices; `devices revoke <id>` ends one at once. */
export async function devices(runtime: Runtime, args: string[]): Promise<number> {
  if (args[0] === 'revoke') {
    const id = args[1];
    if (id === undefined) {
      console.error('Usage: ops-console devices revoke <id>');
      return 2;
    }
    const answer = await call(runtime, 'DELETE', `/paired-devices/${encodeURIComponent(id)}`, null);
    if (!answer.ok) {
      console.error(`Could not revoke ${id}: ${answer.message}`);
      return 1;
    }
    console.log(`Revoked ${id}: its next request is refused and its open sockets close.`);
    return 0;
  }
  if (args[0] !== undefined) {
    console.error('Usage: ops-console devices [revoke <id>]');
    return 2;
  }
  const answer = await call(runtime, 'GET', '/paired-devices', z.array(pairedDeviceSchema));
  if (!answer.ok) {
    console.error(`Could not list Paired devices: ${answer.message}`);
    return 1;
  }
  if (answer.data.length === 0) {
    console.log('No devices paired.');
    return 0;
  }
  console.log('id  state  route  last seen  last address  scopes  name');
  for (const device of answer.data) console.log(row(device));
  return 0;
}
