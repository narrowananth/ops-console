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
  /** The local port Serve's root route on 443 proxies to; `other` for a route another program set. */
  served: number | 'other' | null = null;
  readonly calls: string[] = [];

  async status(): Promise<TailscaleStatus> {
    this.calls.push('status');
    this.need();
    return this.state;
  }

  async holder(localPort: number): Promise<ServeHolder> {
    this.calls.push('holder');
    this.need();
    if (this.served === null) return 'none';
    return this.served === localPort ? 'ours' : 'other';
  }

  async serve(localPort: number): Promise<void> {
    this.calls.push(`serve ${localPort}`);
    this.need();
    this.served = localPort;
  }

  async off(): Promise<void> {
    this.calls.push('off');
    this.need();
    this.served = null;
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
