import { MCP_DEFERRED_QUERY, mcpClientListSchema, type Runtime } from '@ops-console/shared';

const MCP_USAGE = 'Usage: ops-console mcp url';

/**
 * `mcp url`: the MCP URL an outside agent calls (docs/specs/mcp-policy.md), as Settings › MCP clients shows it. Exit 1
 * when the Managed policy turned outside MCP clients off.
 */
export async function mcp(runtime: Runtime, args: string[]): Promise<number> {
  if (args.length !== 1 || args[0] !== 'url') {
    console.error(MCP_USAGE);
    return 2;
  }
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api/mcp-clients`, {
    headers: { Authorization: `Bearer ${runtime.token}` },
    signal: AbortSignal.timeout(10_000),
  });
  const parsed = mcpClientListSchema.safeParse(await response.json().catch(() => null));
  if (!response.ok || !parsed.success) {
    console.error(`Could not read the MCP URL: the daemon answered ${response.status}`);
    return 1;
  }
  const { meta } = parsed.data;
  if (!meta.allowed) {
    console.error(meta.message ?? 'The Managed policy turned outside MCP clients off.');
    return 1;
  }
  console.log(meta.url);
  // The hint goes to stderr, so `$(ops-console mcp url)` holds the URL alone.
  console.error(
    `Add ?${MCP_DEFERRED_QUERY} to list only tool_search. Clients sign in with your Allow, or use a Client token from Settings › MCP clients.`,
  );
  return 0;
}
