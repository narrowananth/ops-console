import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { LogSource } from '@ops-console/shared';
import { disabledMcpServers } from '../db/schema';
import type { Store } from '../db/store';
import { readRegistered } from '../mcp/claude-config';
import { lokiLogsConfig } from '../monitor/log-source-config';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import { mcpScope } from './mcp-scope';
import type { ReachableConnections } from './reachable-connections';
import type { Run } from './runs';

/** One MCP server a run of an agent with its own host (Codex, Cursor) starts. */
export type RunMcpServer =
  | { name: string; transport: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { name: string; transport: 'http'; url: string; headers: Record<string, string> };

/** Where the registered servers are read from, and what leaves some out. */
export type McpSources = {
  store: Store;
  dataDir: string;
  /** The Claude Code folders the console registers servers in: the home first, then each account's. */
  folders: string[];
  reachable: ReachableConnections;
};

/**
 * The MCP servers the console registers, as a run of an agent with its own host starts them: the servers a Claude run
 * of this kind starts, with those the operator disabled, out of reach Connections and the run's scope left out. A
 * stdio server keeps its launcher, which reads its secrets from the Keychain as it starts. The console's own server is
 * the Console tools bridge's name, so a registered server of that name stays out.
 */
export async function runMcpServers(
  sources: McpSources,
  run: Run,
  logSource: LogSource | null,
): Promise<RunMcpServer[]> {
  const lokiDirect =
    (logSource === null || logSource === 'loki_logs') && lokiLogsConfig(sources.store.db).route !== 'grafana_cloud';
  const scope = mcpScope(run.purpose, logSource, lokiDirect);
  if (scope.none) return [];
  const denied = new Set([
    ...sources.store.db
      .select()
      .from(disabledMcpServers)
      .all()
      .map(({ name }) => name),
    ...sources.reachable.outOfReach(),
    ...scope.withoutConnectors,
  ]);
  const local = path.join(sources.dataDir, 'mcp-local');
  await mkdir(local, { recursive: true });
  const localDir = await realpath(local);
  const servers = new Map<string, RunMcpServer>();
  for (const folder of sources.folders) {
    for (const entry of await readRegistered(folder, localDir).catch(() => [])) {
      if (servers.has(entry.name) || denied.has(entry.name) || entry.name === CONSOLE_TOOLS_SERVER) continue;
      if (entry.transport === 'stdio') {
        servers.set(entry.name, {
          name: entry.name,
          transport: 'stdio',
          command: entry.command,
          args: entry.args,
          env: entry.env ?? {},
        });
      } else if (entry.transport === 'http' && entry.url !== null) {
        servers.set(entry.name, { name: entry.name, transport: 'http', url: entry.url, headers: entry.headers });
      }
    }
  }
  return [...servers.values()];
}
