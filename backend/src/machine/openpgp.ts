import { constants, createHash, createPublicKey, createVerify } from 'node:crypto';

type Packet = { tag: number; body: Buffer };

const PUBLIC_KEY = 6;
const SIGNATURE = 2;
const BINARY_DOCUMENT = 0x00;
const RSA = new Set([1, 3]);
const HASHES: Record<number, string> = { 8: 'sha256', 9: 'sha384', 10: 'sha512', 11: 'sha224' };

/** The packets of an OpenPGP message (RFC 4880 §4.2), old and new formats; partial lengths are not used by a detached signature. */
function packets(data: Buffer): Packet[] {
  const found: Packet[] = [];
  let at = 0;
  while (at < data.length) {
    const head = data.readUInt8(at++);
    if ((head & 0x80) === 0) throw new Error('not an OpenPGP packet');
    let tag: number;
    let length: number;
    if (head & 0x40) {
      tag = head & 0x3f;
      const first = data.readUInt8(at++);
      if (first < 192) length = first;
      else if (first < 224) length = ((first - 192) << 8) + data.readUInt8(at++) + 192;
      else if (first === 255) {
        length = data.readUInt32BE(at);
        at += 4;
      } else throw new Error('an OpenPGP packet of partial length is not supported');
    } else {
      tag = (head >> 2) & 0x0f;
      const kind = head & 3;
      if (kind === 0) length = data.readUInt8(at++);
      else if (kind === 1) {
        length = data.readUInt16BE(at);
        at += 2;
      } else if (kind === 2) {
        length = data.readUInt32BE(at);
        at += 4;
      } else throw new Error('an OpenPGP packet of indeterminate length is not supported');
    }
    if (at + length > data.length) throw new Error('the OpenPGP data is cut short');
    found.push({ tag, body: data.subarray(at, at + length) });
    at += length;
  }
  return found;
}

/** A multiprecision integer at `at`: its bytes, and where the next field starts. */
function mpi(body: Buffer, at: number): [Buffer, number] {
  const bytes = Math.ceil(body.readUInt16BE(at) / 8);
  if (at + 2 + bytes > body.length) throw new Error('the OpenPGP data is cut short');
  return [body.subarray(at + 2, at + 2 + bytes), at + 2 + bytes];
}

/** The bytes of an ASCII-armored block, or the data itself when it is binary already. */
export function dearmor(data: Buffer | string): Buffer {
  const text = data.toString();
  if (!text.startsWith('-----BEGIN PGP')) return Buffer.isBuffer(data) ? data : Buffer.from(data);
  const lines = text.split(/\r?\n/);
  const body = lines.slice(lines.findIndex((line) => line.trim() === '') + 1);
  // The body ends at its CRC line (`=…`) or the END line.
  const end = body.findIndex((line) => line.startsWith('=') || line.startsWith('-----END'));
  return Buffer.from(body.slice(0, end < 0 ? undefined : end).join(''), 'base64');
}

const base64url = (bytes: Buffer) => bytes.toString('base64url');

/**
 * Checks a detached OpenPGP signature over `data` against one RSA key whose v4 fingerprint is `fingerprint`; throws
 * otherwise. The key's expiry is not read: the key is pinned in the code, so a key the vendor replaces fails here.
 */
export function verifyDetached(data: Buffer, signature: Buffer, armoredKey: string, fingerprint: string): void {
  const key = packets(dearmor(armoredKey)).find((packet) => packet.tag === PUBLIC_KEY);
  if (key === undefined || key.body.readUInt8(0) !== 4 || !RSA.has(key.body.readUInt8(5))) {
    throw new Error('the signing key is not a v4 RSA key');
  }
  const header = Buffer.alloc(3);
  header.writeUInt8(0x99, 0);
  header.writeUInt16BE(key.body.length, 1);
  const actual = createHash('sha1').update(header).update(key.body).digest('hex');
  if (actual.toUpperCase() !== fingerprint.replace(/\s/g, '').toUpperCase()) {
    throw new Error('the signing key is not the one pinned');
  }
  const [modulus, next] = mpi(key.body, 6);
  const [exponent] = mpi(key.body, next);
  const publicKey = createPublicKey({
    key: { kty: 'RSA', n: base64url(modulus), e: base64url(exponent) },
    format: 'jwk',
  });

  const sig = packets(dearmor(signature)).find((packet) => packet.tag === SIGNATURE);
  if (sig === undefined || sig.body.readUInt8(0) !== 4) throw new Error('the signature is not a v4 OpenPGP signature');
  const body = sig.body;
  const hash = HASHES[body.readUInt8(3)];
  if (body.readUInt8(1) !== BINARY_DOCUMENT || !RSA.has(body.readUInt8(2)) || hash === undefined) {
    throw new Error('the signature is not an RSA signature of a file');
  }
  const hashedEnd = 6 + body.readUInt16BE(4);
  const unhashedEnd = hashedEnd + 2 + body.readUInt16BE(hashedEnd);
  const [value] = mpi(body, unhashedEnd + 2);
  const trailer = Buffer.alloc(6);
  trailer.writeUInt8(0x04, 0);
  trailer.writeUInt8(0xff, 1);
  trailer.writeUInt32BE(hashedEnd, 2);
  // An MPI drops leading zero bytes; RSA wants the signature as long as the modulus.
  const padded = Buffer.concat([Buffer.alloc(Math.max(0, modulus.length - value.length)), value]);
  const ok = createVerify(hash)
    .update(data)
    .update(body.subarray(0, hashedEnd))
    .update(trailer)
    .verify({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, padded);
  if (!ok) throw new Error('the signature does not match');
}
