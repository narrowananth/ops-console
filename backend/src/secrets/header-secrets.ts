/** As `rememberSecret`'s shortest value. */
const MIN_PART = 6;

/**
 * The parts of a credential value a server may echo alone: a `Bearer` token, a `Basic` value's encoded credential and
 * the password or API token inside it, and the token inside a bare base64 `<label>:<token>`, as Azure DevOps's
 * `PERSONAL_ACCESS_TOKEN` holds. Empty for any other value.
 */
export function headerSecrets(value: string): string[] {
  const match = /^(Bearer|Basic)\s+(\S+)$/i.exec(value.trim());
  if (!match) return encodedPairSecret(value.trim());
  const [, scheme = '', credential = ''] = match;
  const decoded = scheme.toLowerCase() === 'bearer' ? '' : Buffer.from(credential, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  const parts = colon < 0 ? [credential] : [credential, decoded.slice(colon + 1)];
  // A part this short is no secret worth hiding, and masking it would blank ordinary words in errors.
  return parts.filter((part) => part.length >= MIN_PART);
}

/** The token inside a bare base64 `<label>:<token>`; a value that does not decode to printable text holds none. */
function encodedPairSecret(value: string): string[] {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return [];
  const decoded = Buffer.from(value, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 1 || !/^[\x20-\x7e]+$/.test(decoded)) return [];
  const token = decoded.slice(colon + 1);
  return token.length >= MIN_PART ? [token] : [];
}
