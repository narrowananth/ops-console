import type { Keychain } from '../keychain/keychain';
import { OnePassword } from './onepassword';
import { ResolvingKeychain, SecretResolver } from './secret-references';

export const SECRET_PARTS = Symbol('SECRET_PARTS');

/** The Keychain with Secret references read through, the resolver behind it, and 1Password with its account. */
export type SecretParts = {
  keychain: ResolvingKeychain;
  resolver: SecretResolver;
  onePassword: OnePassword;
  /** The account Settings names; the module keeps it current. */
  account: { current: string };
};

/** Wraps `keychain` so Secret references in its items resolve through 1Password's `op`, found by `findOp`. */
export function secretParts(keychain: Keychain, findOp: () => Promise<string | null>): SecretParts {
  const account = { current: '' };
  const onePassword = new OnePassword(findOp, () => account.current);
  const resolver = new SecretResolver([onePassword]);
  return { keychain: new ResolvingKeychain(keychain, resolver), resolver, onePassword, account };
}
