/**
 * A Secret reference: a stored value that names where a secret lives instead of holding it, as 1Password's
 * `op://<vault>/<item>/<field>` (a section may come before the field). The daemon reads the secret at the moment of use.
 */
const SECRET_REFERENCE = /^op:\/\/[^/\s]+\/[^/\s]+(?:\/[^/\s]+){1,2}(?:\?[^\s]*)?$/;

export const isSecretReference = (value: string): boolean => SECRET_REFERENCE.test(value.trim());
