function ipv4(address: string): number[] | null {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : null;
}

/**
 * Whether a peer address belongs to a network the `lan` Remote port serves: loopback, the private ranges, link-local,
 * and the carrier-grade NAT range Tailscale uses. A public address is never another device of the operator's on the
 * same network, so it is refused even on a machine with a public interface.
 */
export function isPrivateAddress(address: string): boolean {
  const bare = address.toLowerCase().replace(/^::ffff:/, '');
  const v4 = ipv4(bare);
  if (v4 !== null) {
    const [a = 0, b = 0] = v4;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!bare.includes(':')) return false;
  return bare === '::1' || /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare);
}

/**
 * Interfaces that are not the machine's own network: container and VM bridges, VPN tunnels, Apple's peer-to-peer
 * links. A device on the LAN cannot reach their addresses, so they are never offered as a pairing address.
 */
const VIRTUAL =
  /^(docker|br-|veth|virbr|vmnet|vboxnet|vnic|utun|tun|tap|awdl|llw|bridge|zt|wg|tailscale|cni|flannel|kube|lxc|lxd|podman|cloudflare|warp|anpi|ap\d|gif|stf)|vethernet|virtualbox|vmware|hyper-v|wsl|loopback|pseudo/i;

/** The LAN addresses other devices may use: private IPv4 on a physical interface, not loopback, link-local or CGNAT. */
export function lanAddresses(
  interfaces: NodeJS.Dict<{ address: string; family: string; internal: boolean }[]>,
): string[] {
  const found: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const [a = 0, b = 0] = ipv4(entry.address) ?? [];
      const linkLocal = a === 169 && b === 254;
      const cgnat = a === 100 && b >= 64 && b <= 127;
      if (isPrivateAddress(entry.address) && !linkLocal && !cgnat) found.push(entry.address);
    }
  }
  return found;
}
