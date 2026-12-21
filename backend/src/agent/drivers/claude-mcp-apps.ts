import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk';
import { claudeMcpToolName, claudeMcpToolPrefix, type McpCallToolResult } from '@ops-console/shared';
import { z } from 'zod';
import { CONSOLE_TOOLS_SERVER } from '../console-tools-bridge';
import type { McpAppHost, McpAppHostTool } from '../mcp-apps';

/**
 * MCP Apps through a Claude Code run: the run's process holds the servers, so the console reads an app's page, lists
 * its server's tools and runs them through the SDK's control requests. Ported from T3 Code's `ClaudeAdapter` (MIT, see
 * NOTICE).
 */

/** What the Claude Code run must advertise in `system/init.capabilities` for its apps to work. */
export const CLAUDE_MCP_APP_CAPABILITIES = [
  'mcp_tool_ui_meta_v1',
  'mcp_read_resource_v1',
  'mcp_call_result_not_for_model_v1',
] as const;

export const claudeSupportsMcpApps = (capabilities: readonly string[] | undefined): boolean =>
  CLAUDE_MCP_APP_CAPABILITIES.every((capability) => capabilities?.includes(capability) === true);

/** The SDK's Query, as far as the console uses it for apps. `request` is the SDK's own control request call. */
export type ClaudeAppQuery = {
  mcpServerStatus(): Promise<McpServerStatus[]>;
  readMcpResource(server: string, uri: string): Promise<{ contents: unknown[] }>;
};

/** The run's query, when the SDK gave one that can serve apps. */
export function appQueryOf(value: unknown): ClaudeAppQuery | null {
  if (typeof value !== 'object' || value === null) return null;
  const query = value as Partial<ClaudeAppQuery>;
  return typeof query.mcpServerStatus === 'function' && typeof query.readMcpResource === 'function'
    ? (value as ClaudeAppQuery)
    : null;
}

type Rule = { behavior: 'allow' | 'deny' | 'ask'; rule: string; notInEffect?: boolean };
const rulesReply = z.object({
  state: z.object({
    rules: z.array(
      z.object({ behavior: z.enum(['allow', 'deny', 'ask']), rule: z.string(), notInEffect: z.boolean().optional() }),
    ),
    errors: z.array(z.unknown()).optional(),
  }),
});

/** Sends a control request the SDK has no method for, the way its own `readMcpResource` sends one. */
async function controlRequest(query: ClaudeAppQuery, request: Record<string, unknown>): Promise<unknown> {
  const send: unknown = Reflect.get(query, 'request');
  if (typeof send !== 'function') throw new Error(`This Claude Agent SDK cannot send ${String(request.subtype)}.`);
  const reply: unknown = await Reflect.apply(send, query, [request]);
  return typeof reply === 'object' && reply !== null && 'response' in reply ? reply.response : undefined;
}

/** Claude Code's permission rules; throws when a settings file it skipped may hold more. */
async function permissionRules(query: ClaudeAppQuery): Promise<Rule[]> {
  const { state } = rulesReply.parse(await controlRequest(query, { subtype: 'list_permission_rules' }));
  if ((state.errors ?? []).length > 0) throw new Error(`Claude skipped ${state.errors?.length} settings file(s)`);
  return state.rules;
}

/**
 * Broader than Claude Code's own matcher: a rule may name a server alias the console cannot list, so any `mcp__` rule
 * or wildcard may cover any MCP tool. A false match only asks first, or refuses an app's call.
 */
export function rulesMayCoverMcpTools(rules: readonly Rule[], behaviors: readonly Rule['behavior'][]): boolean {
  return rules.some((entry) => {
    const name = entry.rule.split('(', 1)[0] ?? entry.rule;
    return (
      behaviors.includes(entry.behavior) &&
      entry.notInEffect !== true &&
      (name.startsWith('mcp__') || name.includes('*'))
    );
  });
}

/** Claude Code routes `mcp__a__b__tool` to server `a` even when `a__b` is connected, so either prefix is ambiguous. */
export function serverPrefixOverlaps(statuses: readonly McpServerStatus[], server: string): boolean {
  const prefix = claudeMcpToolPrefix(server);
  return statuses.some((status) => {
    if (status.name === server) return false;
    const other = claudeMcpToolPrefix(status.name);
    return other.startsWith(prefix) || prefix.startsWith(other);
  });
}

type StatusTool = NonNullable<McpServerStatus['tools']>[number];

/** The connected server and tool a Claude tool name runs, when exactly one does and no other server's names overlap. */
export function findClaudeMcpTool(
  statuses: readonly McpServerStatus[],
  toolName: string,
): { server: string; tool: StatusTool } | undefined {
  const matches = statuses.flatMap((status) => {
    if (status.status !== 'connected') return [];
    return (status.tools ?? [])
      .filter((tool) => claudeMcpToolName(status.name, tool.name) === toolName)
      .map((tool) => ({ server: status.name, tool }));
  });
  const [match, ...others] = matches;
  return match === undefined || others.length > 0 || serverPrefixOverlaps(statuses, match.server) ? undefined : match;
}

/**
 * A tool as an app reads it, with MCP's `*Hint` names. An app's call skips Claude Code's permission check, so
 * `readOnlyHint`, which skips the console's question, needs readable rules with no ask or deny rule that may cover it.
 */
export function toolForApps(tool: StatusTool, rules: readonly Rule[] | null): McpAppHostTool {
  const annotations = tool.annotations ?? {};
  const readOnlyHint =
    annotations.readOnly !== true || (rules !== null && !rulesMayCoverMcpTools(rules, ['ask', 'deny']))
      ? annotations.readOnly
      : undefined;
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    // Claude Code reports no input schemas; an app reads one from its host context.
    inputSchema: { type: 'object' },
    ...(tool._meta === undefined ? {} : { _meta: tool._meta }),
    annotations: {
      ...(readOnlyHint === undefined ? {} : { readOnlyHint }),
      ...(annotations.destructive === undefined ? {} : { destructiveHint: annotations.destructive }),
      ...(annotations.openWorld === undefined ? {} : { openWorldHint: annotations.openWorld }),
    },
  };
}

/** An `mcp_call` answer as MCP's `CallToolResult`; a string `content` becomes one text block. */
export function callToolResult(value: unknown): McpCallToolResult {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const content = record === undefined ? value : record.content;
  return {
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [],
    ...(record?.structuredContent === undefined ? {} : { structuredContent: record.structuredContent }),
    ...(record?.isError === true ? { isError: true } : {}),
    ...(record?._meta === undefined ? {} : { _meta: record._meta }),
  };
}

/** The run's servers for its apps, through its Claude Code process. */
export function claudeAppHost(query: ClaudeAppQuery): McpAppHost {
  const statusesFor = async (server: string) => {
    const statuses = await query.mcpServerStatus();
    if (serverPrefixOverlaps(statuses, server))
      throw new Error("Another MCP server's tool names overlap this app's server.");
    return statuses;
  };
  return {
    listTools: async (server) => {
      const statuses = await statusesFor(server);
      const rules = await permissionRules(query).catch(() => null);
      return (statuses.find((status) => status.name === server)?.tools ?? []).map((tool) => toolForApps(tool, rules));
    },
    callTool: async (server, tool, args) => {
      const statuses = await statusesFor(server);
      const name = claudeMcpToolName(server, tool);
      const sameName = (statuses.find((status) => status.name === server)?.tools ?? []).filter(
        (candidate) => claudeMcpToolName(server, candidate.name) === name,
      );
      // `refresh.weather` and `refresh_weather` reach Claude Code as one name, so the checked tool may not be the one run.
      if (sameName.length > 1) throw new Error('Another tool on this MCP server has the same Claude tool name.');
      // `mcp_call` skips Claude Code's permission check, so its deny rules apply here.
      const rules = await permissionRules(query).catch(() => {
        throw new Error(`Claude's permission rules could not be read, so ${name} was not called.`);
      });
      if (rulesMayCoverMcpTools(rules, ['deny']))
        throw new Error(`A Claude deny rule may cover ${name}, so it was not called.`);
      return callToolResult(
        await controlRequest(query, { subtype: 'mcp_call', tool: name, arguments: args, result_not_for_model: true }),
      );
    },
    readResource: async (server, uri) => {
      await statusesFor(server);
      return { contents: (await query.readMcpResource(server, uri)).contents };
    },
  };
}

/** The server and tool definitions of a finished Claude tool call that may carry an app; null for the console's own. */
export async function claudeAppCall(
  query: ClaudeAppQuery,
  toolName: string,
): Promise<{ server: string; tool: string; definition: McpAppHostTool } | null> {
  if (!toolName.startsWith('mcp__') || toolName.startsWith(`mcp__${CONSOLE_TOOLS_SERVER}__`)) return null;
  const match = findClaudeMcpTool(await query.mcpServerStatus(), toolName);
  if (match === undefined) return null;
  return { server: match.server, tool: match.tool.name, definition: toolForApps(match.tool, null) };
}
