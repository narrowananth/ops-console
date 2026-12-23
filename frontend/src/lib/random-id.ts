/** A random UUID. The console's page is on loopback, a secure origin, where `crypto.randomUUID` exists. */
export function randomId(): string {
  return crypto.randomUUID();
}
