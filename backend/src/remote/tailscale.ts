import { execFile } from 'node:child_process';
import { z } from 'zod';

/** The HTTPS port Tailscale Serve publishes the Remote port on. */
export const TAILSCALE_SERVE_PORT = 443;

const STATUS_TIMEOUT_MS = 3_500;
const SERVE_TIMEOUT_MS = 10_000;

export const TAILSCALE = Symbol('TAILSCALE');

export class TailscaleUnavailable extends Error {}

export type TailscaleStatus = {
  running: boolean;
  /** `devbox.example-tailnet.ts.net`, or null without MagicDNS. */
  dnsName: string | null;
  ipv4: string[];
  /** Whether the tailnet grants HTTPS certificates; null when the CLI does not say. */
  https: boolean | null;
};

/** Who answers at the root of the Serve port: nobody, this console's Remote port, or something else to leave alone. */
export type ServeHolder = 'none' | 'ours' | 'other';

/** What the console needs from the `tailscale` CLI; tests pass a fake CLI. */
export interface Tailscale {
  status(): Promise<TailscaleStatus>;
  holder(localPort: number): Promise<ServeHolder>;
  serve(localPort: number): Promise<void>;
  /** Removes the root route on the Serve port. Call only when `holder` says it is ours. */
  off(): Promise<void>;
}

const statusJson = z.object({
  BackendState: z.string().optional(),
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
    dnsName: dns.length > 0 ? dns : null,
    ipv4: (parsed.Self?.TailscaleIPs ?? []).filter(isTailnetIpv4),
    https: caps === undefined || caps === null ? null : Object.hasOwn(caps, 'https'),
  };
}

/** Which proxy a root handler on the Serve port dials, read from `tailscale serve status --json`. */
export function parseHolder(stdout: string, localPort: number): ServeHolder {
  const parsed = serveJson.parse(JSON.parse(stdout === '' ? 'null' : stdout));
  if (parsed === null) return 'none';
  if (parsed.TCP?.[String(TAILSCALE_SERVE_PORT)]?.TCPForward !== undefined) return 'other';
  const roots = Object.entries(parsed.Web ?? {})
    .filter(([hostPort]) => Number(hostPort.slice(hostPort.lastIndexOf(':') + 1)) === TAILSCALE_SERVE_PORT)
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

/** The words the operator reads for a CLI failure; stderr can hold auth keys, so it is never quoted. */
function reason(stderr: string): string {
  if (/not logged in|logged out|needs? login/i.test(stderr))
    return 'Tailscale is signed out. Sign in to Tailscale, then try again.';
  if (/doesn't appear to be running|tailscale is stopped|failed to connect to local tailscale/i.test(stderr)) {
    return 'Tailscale is not running. Start Tailscale, then try again.';
  }
  if (/permission denied|access denied|operation not permitted/i.test(stderr)) {
    return 'Tailscale refused the change: permission denied.';
  }
  return 'The tailscale command failed.';
}

/** The `tailscale` CLI found on the operator's login PATH. */
export class TailscaleCli implements Tailscale {
  constructor(private readonly bin: () => Promise<string | null>) {}

  async status(): Promise<TailscaleStatus> {
    const out = await this.run(['status', '--json'], STATUS_TIMEOUT_MS);
    try {
      return parseStatus(out);
    } catch {
      throw new TailscaleUnavailable('Could not read `tailscale status`.');
    }
  }

  async holder(localPort: number): Promise<ServeHolder> {
    const out = await this.run(['serve', 'status', '--json'], SERVE_TIMEOUT_MS);
    try {
      return parseHolder(out.trim(), localPort);
    } catch {
      throw new TailscaleUnavailable('Could not read `tailscale serve status`.');
    }
  }

  async serve(localPort: number): Promise<void> {
    await this.run(
      ['serve', '--bg', `--https=${TAILSCALE_SERVE_PORT}`, `http://127.0.0.1:${localPort}`],
      SERVE_TIMEOUT_MS,
    );
  }

  async off(): Promise<void> {
    await this.run(['serve', `--https=${TAILSCALE_SERVE_PORT}`, '--set-path=/', 'off'], SERVE_TIMEOUT_MS);
  }

  private async run(args: string[], timeout: number): Promise<string> {
    const bin = await this.bin();
    if (bin === null) {
      throw new TailscaleUnavailable('No `tailscale` command on the login PATH. Install Tailscale, then try again.');
    }
    return new Promise((resolve, reject) => {
      execFile(bin, args, { timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error)
          reject(new TailscaleUnavailable(error.killed ? 'The tailscale command did not answer.' : reason(stderr)));
        else resolve(stdout);
      });
    });
  }
}
