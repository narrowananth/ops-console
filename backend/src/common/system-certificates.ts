import { X509Certificate } from 'node:crypto';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

type Read = (kind: 'default' | 'system') => string[];

/**
 * Adds the OS's root certificates (the macOS Keychain, the Windows store, the Linux system bundle) to the ones Node
 * trusts, so the daemon's own fetches, direct or through a proxy, accept a company root the operator installed. An
 * expired or unreadable one is left out. Returns how many were added; 0 when the OS store can't be read.
 */
export function trustSystemCertificates(
  read: Read = getCACertificates,
  set: (certs: string[]) => void = setDefaultCACertificates,
  now: Date = new Date(),
): number {
  let system: string[];
  try {
    system = read('system');
  } catch {
    return 0;
  }
  const trusted = read('default');
  const known = new Set(trusted.map((pem) => pem.trim()));
  const added = system.filter((pem) => !known.has(pem.trim()) && unexpired(pem, now));
  if (added.length === 0) return 0;
  set([...trusted, ...added]);
  return added.length;
}

function unexpired(pem: string, now: Date): boolean {
  try {
    const cert = new X509Certificate(pem);
    return Date.parse(cert.validFrom) <= now.getTime() && now.getTime() < Date.parse(cert.validTo);
  } catch {
    return false;
  }
}
