import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

/** The header a DPoP proof rides in (RFC 9449). */
export const DPOP_HEADER = 'dpop';

/** A proof made longer ago than this, or this far ahead of the daemon's clock, is refused. */
const PROOF_AGE_MS = 5 * 60_000;
/** A proof's `jti` is remembered this long, longer than any proof stays fresh. */
const MARKER_MS = 2 * PROOF_AGE_MS;

const jwkSchema = z.object({ kty: z.literal('EC'), crv: z.literal('P-256'), x: z.string(), y: z.string() });
const headerSchema = z.object({ typ: z.literal('dpop+jwt'), alg: z.literal('ES256'), jwk: jwkSchema });
const payloadSchema = z.object({
  jti: z.string().min(8).max(200),
  htm: z.string(),
  htu: z.string(),
  /** Seconds since the epoch. */
  iat: z.number(),
  /** base64url SHA-256 of the token the request carries; absent only on the request that binds a new token. */
  ath: z.string().optional(),
});

const b64url = (bytes: Buffer) => bytes.toString('base64url');

/** RFC 7638 thumbprint of a P-256 key: what a bound token stores. */
export function thumbprint(jwk: z.infer<typeof jwkSchema>): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return b64url(createHash('sha256').update(canonical).digest());
}

/** What `ath` must be for a token. */
export function tokenHashForProof(token: string): string {
  return b64url(createHash('sha256').update(token).digest());
}

function decode(part: string | undefined): unknown {
  if (part === undefined) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Checks Device key proofs (DPoP) and keeps replay markers: each proof's `jti` is accepted once. Markers live in
 * memory; a restart forgets them, as the spec allows.
 */
export class DeviceProofs {
  private readonly markers = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * The thumbprint of the key that signed `proof` for this request, or null when the proof is missing, malformed, signed
   * wrongly, for another method or path, stale, seen before, or (with `token`) made for another token.
   */
  check(proof: string | undefined, method: string, path: string, token: string | null): string | null {
    if (proof === undefined || proof.length > 4096) return null;
    const [head, body, signature] = proof.split('.');
    const header = headerSchema.safeParse(decode(head));
    const payload = payloadSchema.safeParse(decode(body));
    if (!header.success || !payload.success || signature === undefined) return null;
    const claims = payload.data;
    let htuPath: string;
    try {
      htuPath = new URL(claims.htu).pathname;
    } catch {
      return null;
    }
    if (claims.htm.toUpperCase() !== method.toUpperCase() || htuPath !== path) return null;
    const now = this.now();
    if (Math.abs(now - claims.iat * 1000) > PROOF_AGE_MS) return null;
    if (token !== null && claims.ath !== tokenHashForProof(token)) return null;
    let valid: boolean;
    try {
      const key = createPublicKey({ key: header.data.jwk, format: 'jwk' });
      valid = verify(
        'sha256',
        Buffer.from(`${head}.${body}`),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      );
    } catch {
      return null;
    }
    if (!valid) return null;
    for (const [jti, until] of this.markers) if (until <= now) this.markers.delete(jti);
    if (this.markers.has(claims.jti)) return null;
    this.markers.set(claims.jti, now + MARKER_MS);
    return thumbprint(header.data.jwk);
  }
}
