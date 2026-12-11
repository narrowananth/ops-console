/** As `rememberSecret`'s shortest value. */
const MIN_PART = 6;

/**
 * The parts of an `Authorization` value a server may echo alone: a `Bearer` token, and a `Basic` value's encoded
 * credential and the password or API token inside it. Empty for any other value.
 */
export function headerSecrets(value: string): string[] {
  const match = /^(Bearer|Basic)\s+(\S+)$/i.exec(value.trim());
  if (!match) return [];
  const [, scheme = '', credential = ''] = match;
  const decoded = scheme.toLowerCase() === 'bearer' ? '' : Buffer.from(credential, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  const parts = colon < 0 ? [credential] : [credential, decoded.slice(colon + 1)];
  // A part this short is no secret worth hiding, and masking it would blank ordinary words in errors.
  return parts.filter((part) => part.length >= MIN_PART);
}
