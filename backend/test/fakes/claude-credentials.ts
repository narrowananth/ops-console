import type { ClaudeCredentials, StoredSignIn, StoredToken } from '../../src/connectors/claude-credentials';

/** What Claude Code keeps for each MCP server, by name: the token, or none when the server has no sign-in or macOS refuses the read. */
export class FakeClaudeCredentials implements ClaudeCredentials {
  private readonly tokens = new Map<string, StoredToken>();
  /** Every read, as the server name and the address the console looked for. */
  readonly reads: { name: string; url: string }[] = [];
  /** The operator refuses the macOS prompt: every read finds nothing. */
  refused = false;

  /** Claude Code holds `token` for the server `name`, ending at `expiresAt` ms when it is known. */
  hold(name: string, accessToken: string, expiresAt: number | null = Date.now() + 3_600_000): void {
    this.tokens.set(name, { accessToken, expiresAt });
  }

  forget(name: string): void {
    this.tokens.delete(name);
  }

  /** Every account has an item, holding no sign-in where none was given; else a folder given none has no item. */
  everyItemExists = false;
  /** Per Claude account folder, what its own item holds, by server name. */
  private readonly accounts = new Map<string, Map<string, StoredToken>>();

  /** The item of the account at `configDir` holds `token` for the server `name`; it exists from the first call. */
  holdFor(configDir: string, name: string, accessToken: string, expiresAt: number | null = Date.now() + 3_600_000) {
    const held = this.accounts.get(configDir) ?? new Map<string, StoredToken>();
    held.set(name, { accessToken, expiresAt });
    this.accounts.set(configDir, held);
  }

  /** Claude sign-ins by account folder, as each account's item holds them. */
  readonly claude = new Map<string, StoredToken>();

  async claudeToken(configDir: string): Promise<StoredToken | null> {
    return this.refused ? null : (this.claude.get(configDir) ?? null);
  }

  /** The folder each `mcpToken` read named, `null` for Claude Code's unsuffixed item. */
  readonly folders: (string | null)[] = [];

  async mcpToken(name: string, url: string, configDir: string | null = null): Promise<StoredToken | null> {
    this.reads.push({ name, url });
    this.folders.push(configDir);
    return this.refused ? null : (this.tokens.get(name) ?? null);
  }

  async mcpSignIn(name: string, url: string, configDir: string): Promise<StoredSignIn> {
    this.reads.push({ name, url });
    if (this.refused) return { unread: "macOS did not let the console read Claude Code's sign-in" };
    const held = this.accounts.get(configDir);
    if (!held) {
      return this.everyItemExists ? { none: true } : { unread: 'Claude Code keeps no sign-in item for this account' };
    }
    const token = held.get(name);
    return token ? { token } : { none: true };
  }
}
