import { type McpCallToolResult, mcpCallToolResultSchema } from '@ops-console/shared';
import { z } from 'zod';
import type { McpAppHost, McpAppHostTool } from '../mcp-apps';
import type { CodexAppServer } from './codex-app-server';

const statusListSchema = z.object({
  data: z.array(z.object({ name: z.string(), tools: z.record(z.string(), z.unknown()).nullable().optional() })),
});
const readSchema = z.object({ contents: z.array(z.unknown()) });

/**
 * MCP Apps through a Codex run: its app-server holds the thread's MCP servers, and lists, calls and reads them for the
 * thread (`mcpServerStatus/list`, `mcpServer/tool/call`, `mcpServer/resource/read`), as T3 Code's `CodexAdapter` does
 * (MIT, see NOTICE).
 */
export function codexAppHost(server: Pick<CodexAppServer, 'request'>, threadId: string): McpAppHost {
  return {
    listTools: async (name) => {
      const answer = statusListSchema.parse(
        await server.request('mcpServerStatus/list', { threadId, serverName: name, detail: 'toolsAndAuthOnly' }),
      );
      return Object.values(answer.data.find((entry) => entry.name === name)?.tools ?? {}) as McpAppHostTool[];
    },
    callTool: async (name, tool, args): Promise<McpCallToolResult> =>
      mcpCallToolResultSchema.parse(
        await server.request('mcpServer/tool/call', { threadId, server: name, tool, arguments: args }),
      ),
    readResource: async (name, uri) =>
      readSchema.parse(await server.request('mcpServer/resource/read', { threadId, server: name, uri })),
  };
}
