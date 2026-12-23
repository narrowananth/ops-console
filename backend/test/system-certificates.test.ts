import { X509Certificate } from 'node:crypto';
import { getCACertificates } from 'node:tls';
import { describe, expect, it } from 'vitest';
import { trustSystemCertificates } from '../src/common/system-certificates';

const bundled = getCACertificates('bundled');
const [first, second, third] = bundled as [string, string, string];
const validAt = (pem: string) => new Date(Date.parse(new X509Certificate(pem).validFrom) + 1000);

describe('trusting the OS certificate store', () => {
  it('adds the system roots Node lacks, once each, to what it already trusts', () => {
    let set: string[] | null = null;
    const read = (kind: 'default' | 'system') => (kind === 'system' ? [second, first, third] : [first]);
    const now = new Date(Math.max(validAt(first).getTime(), validAt(second).getTime(), validAt(third).getTime()));
    expect(trustSystemCertificates(read, (certs) => (set = certs), now)).toBe(2);
    expect(set).toEqual([first, second, third]);
  });

  it('leaves out an expired root and changes nothing when none is new', () => {
    let calls = 0;
    const read = (kind: 'default' | 'system') => (kind === 'system' ? [second] : [first]);
    const after = new Date(Date.parse(new X509Certificate(second).validTo) + 1000);
    expect(trustSystemCertificates(read, () => calls++, after)).toBe(0);
    expect(calls).toBe(0);
  });

  it('carries on when the OS store can’t be read', () => {
    const read = (kind: 'default' | 'system') => {
      if (kind === 'system') throw new Error('no store');
      return [first];
    };
    expect(trustSystemCertificates(read, () => {})).toBe(0);
  });
});
