// `ops-console hosted-mcp <name> <http|sse> <url>`: the Hosted bridge. Its own entry, so a start loads the MCP SDK and
// not the daemon.
import { runHostedBridge } from './mcp/hosted-bridge';

process.exit(await runHostedBridge(process.argv.slice(2), process.env, process.stdin, process.stdout));
