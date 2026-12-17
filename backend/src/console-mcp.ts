// `ops-console console-mcp`: the Console tools bridge. Its own entry, so a start loads the MCP SDK and not the daemon.
import { runConsoleToolsBridge } from './agent/console-tools-bridge';

process.exit(await runConsoleToolsBridge(process.env, process.stdin, process.stdout));
