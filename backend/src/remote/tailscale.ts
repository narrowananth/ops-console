import { type ExecFileOptionsWithStringEncoding, execFile } from 'node:child_process';
import { TAILSCALE_HTTPS_PORT_DEFAULT } from '@ops-console/shared';
import { z } from 'zod';

/** The HTTPS port Tailscale Serve publishes the Remote port on, unless the operator picks another. */
export const TAILSCALE_SERVE_PORT = TAILSCALE_HTTPS_PORT_DEFAULT;

const STATUS_TIMEOUT_MS = 3_500;
const SERVE_TIMEOUT_MS = 10_000;

export const TAILSCALE = Symbol('TAILSCALE');

/** Why the CLI could not answer: not installed, its service not running, signed out, or anything else. */
export type TailscaleProblem = 'missing' | 'stopped' | 'signed_out' | 'failed';

export class TailscaleUnavailable extends Error {
  constructor(
    message: string,
    readonly problem: TailscaleProblem = 'failed',
  ) {
    super(message);
  }
}

export const TAILSCALE_MISSING = 'Tailscale is not installed on this machine. Install Tailscale, then try again.';

export type TailscaleStatus = {
  running: boolean;
  /** Up, but no one is signed in (or the tailnet's admin has yet to approve this machine). */
  signedOut: boolean;
  /** `devbox.example-tailnet.ts.net`, or null without MagicDNS. */
  dnsName: string | null;
  ipv4: string[];
  /** Whether the tailnet grants HTTPS certificates; null when the CLI does not say. */
  https: boolean | null;
  /** The exit node this machine sends its traffic through, which can cut it off from the LAN; null for none. */
  exitNode: { name: string | null; online: boolean } | null;
};

/** Who answers at the root of the Serve port: nobody, this console's Remote port, or something else to leave alone. */
export type ServeHolder = 'none' | 'ours' | 'other';

/** What the console needs from the `tailscale` CLI; tests pass a fake CLI. */
export interface Tailscale {
  status(): Promise<TailscaleStatus>;
  /** Who answers at the root of HTTPS port `httpsPort`. */
  holder(localPort: number, httpsPort: number): Promise<ServeHolder>;
  serve(localPort: number, httpsPort: number): Promise<void>;
  /** Removes the root route on HTTPS port `httpsPort`. Call only when `holder` says it is ours. */
  off(httpsPort: number): Promise<void>;
  /** Whether Tailscale SSH is on for this machine: anyone the tailnet policy lets in gets a shell. */
  sshEnabled(): Promise<boolean>;
  /** Opens Tailscale's app, where the operator signs in and connects; macOS only. */
  openApp(): Promise<void>;
}

const statusJson = z.object({
  BackendState: z.string().optional(),
  ExitNodeStatus: z.object({ Online: z.boolean().optional() }).nullable().optional(),
  Peer: z
    .record(
      z.string(),
      z.object({ ExitNode: z.boolean().optional(), DNSName: z.string().optional(), HostName: z.string().optional() }),
    )
    .nullable()
    .optional(),
  Self: z
    .object({
      DNSName: z.string().optional(),
      TailscaleIPs: z.array(z.string()).optional(),
      CapMap: z.record(z.string(), z.unknown()).nullable().optional(),
    })
    .optional(),
});

const serveJson = z
  .object({
    Web: z
      .record(
        z.string(),
        z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })).optional() }),
      )
      .optional(),
    TCP: z.record(z.string(), z.object({ TCPForward: z.string().optional() })).optional(),
  })
  .nullable();

export function isTailnetIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255) && parts[0] === 100
    ? (parts[1] ?? 0) >= 64 && (parts[1] ?? 0) <= 127
    : false;
}

export function parseStatus(stdout: string): TailscaleStatus {
  const parsed = statusJson.parse(JSON.parse(stdout));
  const dns = parsed.Self?.DNSName?.trim().replace(/\.$/, '') ?? '';
  const caps = parsed.Self?.CapMap;
  return {
    running: parsed.BackendState === 'Running',
    signedOut: parsed.BackendState === 'NeedsLogin' || parsed.BackendState === 'NeedsMachineAuth',
    dnsName: dns.length > 0 ? dns : null,
    ipv4: (parsed.Self?.TailscaleIPs ?? []).filter(isTailnetIpv4),
    https: caps === undefined || caps === null ? null : Object.hasOwn(caps, 'https'),
    exitNode: exitNodeOf(parsed),
  };
}

/** `ExitNodeStatus` is there only while an exit node is in use; its name comes from the peer marked `ExitNode`. */
function exitNodeOf(parsed: z.infer<typeof statusJson>): TailscaleStatus['exitNode'] {
  if (parsed.ExitNodeStatus === undefined || parsed.ExitNodeStatus === null) return null;
  const peer = Object.values(parsed.Peer ?? {}).find((candidate) => candidate.ExitNode === true);
  // The DNS label is the tailnet's name for the machine; HostName is the OS's and ignores renames.
  const name = peer?.DNSName?.split('.')[0] || peer?.HostName?.trim() || null;
  return { name, online: parsed.ExitNodeStatus.Online === true };
}

const prefsJson = z.object({ RunSSH: z.unknown().optional(), WantRunning: z.unknown().optional() });

/** `tailscale down` clears WantRunning and keeps RunSSH, so both count. */
export function parseSshEnabled(stdout: string): boolean {
  const prefs = prefsJson.parse(JSON.parse(stdout));
  return prefs.RunSSH === true && prefs.WantRunning !== false;
}

/** Which proxy a root handler on the Serve port dials, read from `tailscale serve status --json`. */
export function parseHolder(stdout: string, localPort: number, httpsPort = TAILSCALE_SERVE_PORT): ServeHolder {
  const parsed = serveJson.parse(JSON.parse(stdout === '' ? 'null' : stdout));
  if (parsed === null) return 'none';
  if (parsed.TCP?.[String(httpsPort)]?.TCPForward !== undefined) return 'other';
  const roots = Object.entries(parsed.Web ?? {})
    .filter(([hostPort]) => Number(hostPort.slice(hostPort.lastIndexOf(':') + 1)) === httpsPort)
    .map(([, site]) => site.Handlers?.['/']?.Proxy)
    .filter((proxy) => proxy !== undefined);
  if (roots.length === 0) return 'none';
  const ours = (proxy: string | undefined) =>
    proxy !== undefined &&
    [
      `http://127.0.0.1:${localPort}`,
      `127.0.0.1:${localPort}`,
      `http://localhost:${localPort}`,
      String(localPort),
    ].includes(proxy.replace(/\/$/, ''));
  return roots.every(ours) ? 'ours' : 'other';
}

/** The CLI failure the operator reads; stderr can hold auth keys, so it is never quoted. */
function failure(stderr: string): TailscaleUnavailable {
  if (/not logged in|logged out|needs? login/i.test(stderr))
    return new TailscaleUnavailable('Tailscale is signed out. Sign in to Tailscale, then try again.', 'signed_out');
  if (/doesn't appear to be running|tailscale is stopped|failed to connect to local tailscale/i.test(stderr)) {
    return new TailscaleUnavailable('Tailscale is not running. Start Tailscale, then try again.', 'stopped');
  }
  if (/permission denied|access denied|operation not permitted/i.test(stderr)) {
    return new TailscaleUnavailable('Tailscale refused the change: permission denied.');
  }
  return new TailscaleUnavailable('The tailscale command failed.');
}

/** The `tailscale` CLI: on the operator's login PATH, or inside Tailscale's app. */
export class TailscaleCli implements Tailscale {
  constructor(
    private readonly bin: () => Promise<string | null>,
    private readonly platform: string = process.platform,
  ) {}

  async status(): Promise<TailscaleStatus> {
    const out = await this.run(['status', '--json'], STATUS_TIMEOUT_MS);
    try {
      return parseStatus(out);
    } catch {
      throw new TailscaleUnavailable('Could not read `tailscale status`.');
    }
  }

  async holder(localPort: number, httpsPort: number): Promise<ServeHolder> {
    const out = await this.run(['serve', 'status', '--json'], SERVE_TIMEOUT_MS);
    try {
      return parseHolder(out.trim(), localPort, httpsPort);
    } catch {
      throw new TailscaleUnavailable('Could not read `tailscale serve status`.');
    }
  }

  async serve(localPort: number, httpsPort: number): Promise<void> {
    await this.run(['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${localPort}`], SERVE_TIMEOUT_MS);
  }

  async off(httpsPort: number): Promise<void> {
    await this.run(['serve', `--https=${httpsPort}`, '--set-path=/', 'off'], SERVE_TIMEOUT_MS);
  }

  async sshEnabled(): Promise<boolean> {
    const out = await this.run(['debug', 'prefs'], STATUS_TIMEOUT_MS);
    try {
      return parseSshEnabled(out);
    } catch {
      throw new TailscaleUnavailable('Could not read `tailscale debug prefs`.');
    }
  }

  async openApp(): Promise<void> {
    if (this.platform !== 'darwin') throw new TailscaleUnavailable('Only macOS has an app to open from here.');
    if ((await this.bin()) === null) throw new TailscaleUnavailable(TAILSCALE_MISSING, 'missing');
    await runBounded('open', ['-a', 'Tailscale'], STATUS_TIMEOUT_MS);
  }

  private async run(args: string[], timeout: number): Promise<string> {
    const bin = await this.bin();
    if (bin === null) throw new TailscaleUnavailable(TAILSCALE_MISSING, 'missing');
    return runBounded(bin, args, timeout);
  }
}

/** How long a `tailscale` killed on timeout has to exit after SIGTERM before it gets SIGKILL. */
const KILL_GRACE_MS = 500;

/**
 * Runs the CLI for at most `timeout`: then SIGTERM, and SIGKILL if it is still there half a second later, so a CLI
 * stuck on a wedged daemon never outlives the call.
 */
export function runBounded(bin: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (run: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run();
    };
    // Its own process group where the OS allows, so the kill reaches anything it started too.
    const group = process.platform !== 'win32';
    const child = execFile(
      bin,
      args,
      // `detached` reaches spawn, though execFile's types leave it out.
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, detached: group } as ExecFileOptionsWithStringEncoding,
      (error, stdout, stderr) => settle(() => (error ? reject(failure(stderr)) : resolve(stdout))),
    );
    const signal = (name: NodeJS.Signals) => {
      try {
        if (group && child.pid !== undefined) process.kill(-child.pid, name);
        else child.kill(name);
      } catch {
        child.kill(name);
      }
    };
    const timer = setTimeout(() => {
      signal('SIGTERM');
      setTimeout(() => {
        signal('SIGKILL');
        // A grandchild that kept the pipes open would hold the call until it exits; let go of them.
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(() => reject(new TailscaleUnavailable('The tailscale command did not answer.')));
      }, KILL_GRACE_MS).unref();
    }, timeout);
  });
}
