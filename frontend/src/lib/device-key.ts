/**
 * The Device key: a P-256 key pair this browser makes when it pairs or signs in, its private half never leaving
 * WebCrypto. The daemon binds the token to it, and every request carries a fresh proof signed with it (DPoP, RFC 9449),
 * so a copied token alone is refused. Kept in IndexedDB, which stores a CryptoKey without exposing it.
 */

const DB_NAME = 'ops-console';
const STORE = 'device-key';
const ID = 'current';

/** WebCrypto is there only in a secure context: HTTPS, or a page on this machine. Plain-HTTP `lan` has none. */
export function deviceKeysAvailable(): boolean {
  return (
    window.isSecureContext && typeof crypto !== 'undefined' && crypto.subtle !== undefined && 'indexedDB' in window
  );
}

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

let held: Promise<CryptoKeyPair | null> | null = null;

/** The kept Device key, or null when this browser has none. */
export function deviceKey(): Promise<CryptoKeyPair | null> {
  held ??= deviceKeysAvailable()
    ? inStore<CryptoKeyPair | undefined>('readonly', (store) => store.get(ID)).then(
        (pair) => pair ?? null,
        () => null,
      )
    : Promise.resolve(null);
  return held;
}

/** A new Device key in place of the kept one, or null without WebCrypto. */
export async function newDeviceKey(): Promise<CryptoKeyPair | null> {
  if (!deviceKeysAvailable()) return null;
  try {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    await inStore('readwrite', (store) => store.put(pair, ID));
    held = Promise.resolve(pair);
    return pair;
  } catch {
    return null;
  }
}

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = '';
  for (const byte of view) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const part = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));

/**
 * A proof for one request: method and path as sent, made now, never sent before, and naming the token's hash. Without
 * a token it is the proof that binds a new one, on pairing or signing in.
 */
export async function deviceProof(pair: CryptoKeyPair, method: string, url: string, token: string | null) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const target = new URL(url, window.location.origin);
  const payload: Record<string, unknown> = {
    jti: base64url(crypto.getRandomValues(new Uint8Array(16))),
    htm: method.toUpperCase(),
    htu: `${target.origin}${target.pathname}`,
    iat: Math.floor(Date.now() / 1000),
  };
  if (token !== null) payload.ath = base64url(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
  const signed = `${part({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } })}.${part(payload)}`;
  // WebCrypto signs ECDSA as r‖s, the form a JWS carries.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    pair.privateKey,
    encoder.encode(signed),
  );
  return `${signed}.${base64url(signature)}`;
}
