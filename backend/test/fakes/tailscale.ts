import {
  type ServeHolder,
  TAILSCALE_MISSING,
  type Tailscale,
  type TailscaleStatus,
  TailscaleUnavailable,
} from '../../src/remote/tailscale';

/** Tests never run the real `tailscale` CLI: a tailnet that is up, with HTTPS and MagicDNS, and nothing served. */
export class FakeTailscale implements Tailscale {
  state: TailscaleStatus = {
    running: true,
    signedOut: false,
    dnsName: 'devbox.example-tailnet.ts.net',
    ipv4: ['100.64.0.1'],
    https: true,
    exitNode: null,
  };
  /** Whether Tailscale SSH is on. */
  ssh = false;
  /** Whether the CLI is on this machine at all. */
  installed = true;
  /** Serve's root routes: the local port each HTTPS port proxies to, or `other` for a route another program set. */
  readonly routes = new Map<number, number | 'other'>();

  /** The route on HTTPS port 443. */
  get served(): number | 'other' | null {
    return this.routes.get(443) ?? null;
  }

  set served(value: number | 'other' | null) {
    if (value === null) this.routes.delete(443);
    else this.routes.set(443, value);
  }
  readonly calls: string[] = [];

  async status(): Promise<TailscaleStatus> {
    this.calls.push('status');
    this.need();
    return this.state;
  }

  async holder(localPort: number, httpsPort: number): Promise<ServeHolder> {
    this.calls.push('holder');
    this.need();
    const route = this.routes.get(httpsPort);
    if (route === undefined) return 'none';
    return route === localPort ? 'ours' : 'other';
  }

  async serve(localPort: number, httpsPort: number): Promise<void> {
    this.calls.push(httpsPort === 443 ? `serve ${localPort}` : `serve ${localPort} on ${httpsPort}`);
    this.need();
    this.routes.set(httpsPort, localPort);
  }

  async off(httpsPort: number): Promise<void> {
    this.calls.push(httpsPort === 443 ? 'off' : `off ${httpsPort}`);
    this.need();
    this.routes.delete(httpsPort);
  }

  async sshEnabled(): Promise<boolean> {
    this.calls.push('ssh');
    this.need();
    return this.ssh;
  }

  async openApp(): Promise<void> {
    this.calls.push('open');
    this.need();
  }

  private need(): void {
    if (!this.installed) throw new TailscaleUnavailable(TAILSCALE_MISSING, 'missing');
  }
}
