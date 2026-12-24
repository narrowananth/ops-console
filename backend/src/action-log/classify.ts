import { ActionKind } from '@ops-console/shared';
import { skillNameOf } from '../agent/skill-plugin';

export type LoggedCall = { kind: ActionKind; target: string; command: string };

/**
 * `mcp__<server>__<tool>`. A server saved under a name that holds `__` itself is found by `known`, which says whether a
 * name is a server's; any other name ends at the first `__`.
 */
export function mcpTool(
  toolName: string,
  known: (server: string) => boolean = () => false,
): { server: string; tool: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (!match) return null;
  const parts = toolName.split('__');
  for (let end = parts.length - 1; end > 2; end--) {
    const server = parts.slice(1, end).join('__');
    if (known(server)) return { server, tool: parts.slice(end).join('__') };
  }
  return { server: match[1] ?? '', tool: match[2] ?? '' };
}

/**
 * What a tool call runs in a shell: the command of Claude Code's `Bash`, `PowerShell` or `Monitor`, or the WebSocket a
 * `Monitor` call opens in place of one. Null for any other tool.
 */
export function shellCommand(toolName: string, input: Record<string, unknown>): string | null {
  if (toolName !== 'Bash' && toolName !== 'PowerShell' && toolName !== 'Monitor') return null;
  const socket = (input.ws as { url?: unknown } | null | undefined)?.url;
  return typeof socket === 'string' ? `WebSocket ${socket}` : String(input.command ?? '');
}

function field(input: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value) return value;
    if (typeof value === 'number') return String(value);
  }
  return null;
}

/**
 * The Action Log row for a tool call, before redaction: every shell command, every MCP tool call and every Skill load.
 * Other tools (reads, edits inside the working directory, web fetches) return `null` and are not logged. `known` says
 * whether a name is an MCP server's (`mcpTool`).
 */
export function classifyCall(
  toolName: string,
  input: Record<string, unknown>,
  workingDir: string,
  known?: (server: string) => boolean,
): LoggedCall | null {
  const command = shellCommand(toolName, input);
  if (command !== null) {
    const words = command.trim().split(/\s+/);
    const pr = (words[0] === 'gh' && words[1] === 'pr') || (words[0] === 'glab' && words[1] === 'mr');
    const kind = pr ? ActionKind.Pr : words[0] === 'git' ? ActionKind.Git : ActionKind.Shell;
    const number = pr ? words.slice(3).find((word) => /^\d+$/.test(word)) : undefined;
    return { kind, target: number ? `${workingDir}#${number}` : workingDir, command };
  }
  if (toolName === 'Skill') {
    // A console Skill arrives as `<plugin>:<name>`; the row names the Skill.
    const name = skillNameOf(field(input, 'skill') ?? '');
    return { kind: ActionKind.Skill, target: workingDir, command: `Skill ${name}`.trim() };
  }
  const mcp = mcpTool(toolName, known);
  if (!mcp) return null;
  const call = `${mcp.tool} ${JSON.stringify(input)}`;
  if (/slack/i.test(mcp.server)) {
    return { kind: ActionKind.Message, target: field(input, 'channel_id', 'channel') ?? mcp.server, command: call };
  }
  if (/atlassian|jira/i.test(mcp.server) && /issue/i.test(mcp.tool)) {
    const target = field(input, 'issueIdOrKey', 'issueKey', 'key') ?? mcp.server;
    return { kind: ActionKind.Ticket, target, command: call };
  }
  return { kind: ActionKind.Query, target: mcp.server, command: call };
}
