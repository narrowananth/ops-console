import { remoteOrigin, socketCredential } from '../lib/session';
import { isLoopbackUrl } from './loopback';

type TunnelBridge = {
  open(port: number, ticket: () => Promise<string | null>): Promise<{ url: string } | { error: string } | null>;
};

const bridge = (): TunnelBridge | null =>
  (window as unknown as { opsConsoleTunnel?: TunnelBridge }).opsConsoleTunnel ?? null;

/** The loopback port of `address` when this page can open it through the Preview tunnel; null when it cannot. */
export function tunnelPort(address: string): number | null {
  if (!remoteOrigin() || bridge() === null || !isLoopbackUrl(address)) return null;
  const url = new URL(address);
  return Number(url.port || (url.protocol === 'https:' ? 443 : 80));
}

/**
 * Opens `address`, a page on the console's machine, in this device's own browser through the Preview tunnel the
 * Desktop app keeps; its path and query follow the tunnel's local address. Answers why it could not.
 */
export async function openThroughTunnel(address: string): Promise<string | null> {
  const port = tunnelPort(address);
  const tunnel = bridge();
  if (port === null || tunnel === null) return 'The Preview tunnel needs the Desktop app on a Paired device.';
  const answer = await tunnel.open(port, socketCredential);
  if (answer === null) return 'The Desktop app refused the Preview tunnel.';
  if ('error' in answer) return answer.error;
  const { pathname, search, hash } = new URL(address);
  // The app's link rule sends an address of this machine to the operator's browser.
  window.open(`${answer.url}${pathname}${search}${hash}`, '_blank', 'noopener');
  return null;
}
