/** The Keychain item holding the operator's sudo password while Administrator access is on (Linux, macOS). */
export const ADMIN_PASSWORD_KEY = 'admin:sudo-password';

/**
 * What the askpass helper does when `sudo -A` runs it: writes the stored password and a newline, and answers 0; with
 * none stored, or a Keychain that cannot be read, writes nothing and answers 1, so sudo fails with its own error.
 */
export async function answerAskpass(
  keychain: { get(key: string): Promise<string | null> },
  write: (text: string) => void,
): Promise<number> {
  const password = await keychain.get(ADMIN_PASSWORD_KEY).catch(() => null);
  if (password === null) return 1;
  write(`${password}\n`);
  return 0;
}
