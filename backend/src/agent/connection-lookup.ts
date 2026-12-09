import type { AccessLevel, ConnectionType } from '@ops-console/shared';

/** A Connection as the agent runtime sees it, found by the name of the MCP server that backs it. */
export type ConnectionInfo = { id: string; name: string; type: ConnectionType; access: AccessLevel };

/**
 * Lets the runtime tie an MCP tool call to its Connection. Until the Connections module supplies the source it finds
 * none.
 */
export class ConnectionLookup {
  private source: (server: string) => ConnectionInfo | null = () => null;
  private recheck: (id: string) => void = () => {};

  use(source: (server: string) => ConnectionInfo | null): void {
    this.source = source;
  }

  find(server: string): ConnectionInfo | null {
    return this.source(server);
  }

  /** What checks a Connection again once a call to its server failed; the Connections module supplies it. */
  onFailure(recheck: (id: string) => void): void {
    this.recheck = recheck;
  }

  /** A call to the Connection's server failed: its check runs again, so a bad credential shows where it was used. */
  failed(id: string): void {
    this.recheck(id);
  }
}
