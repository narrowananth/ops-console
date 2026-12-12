import { CONNECTOR_SERVERS, ConnectorId } from '@ops-console/shared';

/**
 * The servers Claude Code signs in to with an OAuth client secret the console holds. Claude Code keeps the secret in
 * its own Keychain item per folder and takes it only when the server is added, so each folder gets the server through
 * `claude mcp add-json --client-secret`, never a copied config entry.
 */
const SECRET_SERVERS = new Set([(CONNECTOR_SERVERS[ConnectorId.Gmail] as { name: string }).name]);

export const takesClientSecret = (name: string): boolean => SECRET_SERVERS.has(name);

/** The console's Keychain item for a server's client secret (ADR 0004). */
export const clientSecretKey = (name: string): string => `mcp-client-secret:${name}`;
