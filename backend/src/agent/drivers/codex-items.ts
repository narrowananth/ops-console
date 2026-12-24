import {
  HTML_RENDER_TOOL,
  type Message,
  type Part,
  TodoStatus,
  type ToolCall,
  ToolCallKind,
  ToolCallStatus,
  withoutMcpAppNotes,
} from '@ops-console/shared';
import { z } from 'zod';
import { CONSOLE_TOOLS_SERVER } from '../console-tools-bridge';
import { blockParts, keptOutput, type ServerLabel, stepText } from '../parts';

/**
 * The Codex app-server's thread items the console shows, as `@openai/codex` 0.178.0 sends them (`ThreadItem` in its
 * generated bindings). Fields the console does not read are left out; other item types are skipped.
 */
const agentMessageSchema = z.object({ type: z.literal('agentMessage'), id: z.string(), text: z.string() });
const userMessageSchema = z.object({
  type: z.literal('userMessage'),
  id: z.string(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
const commandSchema = z.object({
  type: z.literal('commandExecution'),
  id: z.string(),
  command: z.string(),
  cwd: z.string(),
  status: z.string(),
  aggregatedOutput: z.string().nullable(),
  exitCode: z.number().nullable(),
});
const fileChangeSchema = z.object({
  type: z.literal('fileChange'),
  id: z.string(),
  changes: z.array(z.object({ path: z.string(), kind: z.object({ type: z.string() }), diff: z.string() })),
  status: z.string(),
});
const mcpCallSchema = z.object({
  type: z.literal('mcpToolCall'),
  id: z.string(),
  server: z.string(),
  tool: z.string(),
  arguments: z.unknown(),
  status: z.string(),
  error: z.object({ message: z.string() }).nullable(),
  /** The call's result, which an MCP App under the call gets. */
  result: z.unknown().optional(),
  /** The `ui://` page the tool declares (MCP Apps); `mcpAppResourceUri` is the older field. */
  mcpAppUi: z.object({ resourceUri: z.string() }).nullable().optional(),
  mcpAppResourceUri: z.string().nullable().optional(),
});
const reasoningSchema = z.object({ type: z.literal('reasoning'), id: z.string(), summary: z.array(z.string()) });
/** The plan Codex proposed in plan mode; the completed item is the whole plan. */
const planSchema = z.object({ type: z.literal('plan'), id: z.string(), text: z.string() });

export const itemSchema = z.discriminatedUnion('type', [
  agentMessageSchema,
  userMessageSchema,
  commandSchema,
  fileChangeSchema,
  mcpCallSchema,
  reasoningSchema,
  planSchema,
]);

export type CodexItem = z.infer<typeof itemSchema>;

const PLAN_STATUS: Record<string, TodoStatus> = {
  pending: TodoStatus.Pending,
  inProgress: TodoStatus.InProgress,
  completed: TodoStatus.Completed,
};
const planUpdateSchema = z.object({
  plan: z.array(z.object({ step: z.string(), status: z.string() })),
});

/** Codex's `turn/plan/updated` as the todo list it is; null for a note of another shape. */
export function todosOfPlan(params: unknown): Extract<Part, { kind: 'todos' }> | null {
  const update = planUpdateSchema.safeParse(params).data;
  if (!update) return null;
  return {
    kind: 'todos',
    items: update.plan.map((step) => ({ text: step.step, status: PLAN_STATUS[step.status] ?? TodoStatus.Pending })),
  };
}
export type FileChangeItem = z.infer<typeof fileChangeSchema>;

/** An item the console shows, or null for one it skips (another type, or a shape it does not know). */
export function itemOf(value: unknown): CodexItem | null {
  return itemSchema.safeParse(value).data ?? null;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** The name the console's steps, classifier and Action Log give an MCP tool, as Claude Code names it. */
export const mcpToolName = (server: string, tool: string) => `mcp__${server}__${tool}`;

/** A command's step text: the command line, secrets hidden. */
export const commandText = (command: string) => stepText('Bash', { command });

/** The step text of an MCP tool call. */
export const mcpCallText = (server: string, tool: string, args: unknown, label?: ServerLabel | null) =>
  stepText(mcpToolName(server, tool), asRecord(args), label);

/** What a request for more access grants, a line each: the network, each path, and anything else as Codex sent it. */
export function accessLines(permissions: { network?: unknown; fileSystem?: unknown }): string[] {
  const { enabled, ...network } = asRecord(permissions.network);
  const { read, write, ...files } = asRecord(permissions.fileSystem);
  const paths = (verb: string, list: unknown) => (Array.isArray(list) ? list.map((one) => `${verb} ${one}`) : []);
  return [
    ...(enabled === true ? ['Use the network'] : []),
    ...paths('Read', read),
    ...paths('Write', write),
    ...Object.entries({ ...network, ...files }).flatMap(([name, value]) =>
      value === null ? [] : [`${name}: ${JSON.stringify(value)}`],
    ),
  ];
}

/** The files a change touches, for its step and its Approval. */
export const changedFiles = (item: FileChangeItem) => item.changes.map((change) => change.path).join(', ');

/** A file change's lines: a new file all added, a deleted one all removed, an update read from its unified diff. */
function diffLines(change: FileChangeItem['changes'][number]): Extract<Part, { kind: 'diff' }>['lines'] {
  const rows = change.diff.replace(/\n$/, '').split('\n');
  if (change.kind.type === 'add') return rows.map((text) => ({ sign: '+', text }));
  if (change.kind.type === 'delete') return rows.map((text) => ({ sign: '-', text }));
  return rows.flatMap((row) => {
    if (/^(---|\+\+\+|@@|diff |index )/.test(row)) return [];
    const sign = row[0];
    return sign === '+' || sign === '-' || sign === ' ' ? [{ sign, text: row.slice(1) }] : [];
  });
}

/** The title Codex gives a reasoning summary (its first line, bold), or its first line. */
function reasoningTitle(summary: string[]): string | null {
  const first = summary
    .join('\n')
    .split('\n')
    .find((line) => line.trim() !== '');
  return first === undefined ? null : first.replace(/\*\*/g, '').trim();
}

const toolStatus = (status: string, ok: boolean) =>
  status === 'inProgress' ? ToolCallStatus.Running : ok ? ToolCallStatus.Completed : ToolCallStatus.Failed;

/** The call behind a command or MCP tool item, as its step's work log row draws it; null for any other item. */
export function itemTool(item: CodexItem): ToolCall | null {
  if (item.type === 'commandExecution') {
    const ok = item.status === 'completed' && (item.exitCode === null || item.exitCode === 0);
    return {
      id: item.id,
      name: 'Bash',
      kind: ToolCallKind.Command,
      command: commandText(item.command).slice(2),
      path: item.cwd,
      status: toolStatus(item.status, ok),
      ...(item.aggregatedOutput === null ? {} : keptOutput(ToolCallKind.Command, item.aggregatedOutput)),
      exit_code: item.exitCode,
    };
  }
  if (item.type === 'mcpToolCall') {
    return {
      id: item.id,
      name: mcpToolName(item.server, item.tool),
      kind: ToolCallKind.Mcp,
      status: toolStatus(item.status, item.status === 'completed'),
      ...(item.error ? { output: item.error.message } : {}),
    };
  }
  return null;
}

/** The parts an item shows once it is whole: text, a step per command and tool call, a diff per changed file. */
export function itemParts(item: CodexItem, label?: ServerLabel | null): Part[] {
  switch (item.type) {
    case 'agentMessage':
      return blockParts({ type: 'text', text: item.text });
    case 'commandExecution':
      return [{ kind: 'step', text: commandText(item.command), tool: itemTool(item) ?? undefined }];
    case 'fileChange':
      return item.changes.map((change) => ({ kind: 'diff', file: change.path, lines: diffLines(change) }));
    case 'mcpToolCall': {
      if (item.server === CONSOLE_TOOLS_SERVER && item.tool === HTML_RENDER_TOOL) {
        const title = z.object({ title: z.string().trim().min(1) }).safeParse(item.arguments).data?.title ?? 'HTML';
        return item.error === null ? [{ kind: 'html_render', call_id: item.id, title }] : [];
      }
      return [
        {
          kind: 'step',
          text: mcpCallText(item.server, item.tool, item.arguments, label),
          call_id: item.id,
          tool: itemTool(item) ?? undefined,
        },
      ];
    }
    case 'reasoning': {
      const title = reasoningTitle(item.summary);
      return title === null ? [] : [{ kind: 'step', text: title }];
    }
    case 'plan':
      return item.text.trim() === '' ? [] : [{ kind: 'plan', text: item.text.trim() }];
    case 'userMessage':
      return [];
  }
}

const turnSchema = z.object({
  id: z.string(),
  items: z.array(z.unknown()),
  status: z.string(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable().optional(),
});

/** `thread/read`'s answer, with the thread's turns. */
export const threadReadSchema = z.object({ thread: z.object({ id: z.string(), turns: z.array(turnSchema) }) });

/** The operator's words, without the MCP App notes the console put before them. */
const userText = (item: Extract<CodexItem, { type: 'userMessage' }>) =>
  withoutMcpAppNotes(item.content.flatMap((one) => one.text ?? []).join('\n'));

/**
 * A thread's turns as the Session page shows them: the operator's prompt, then one agent message per turn, with each
 * Steer (a later user message in the turn, from `turn/steer`) where Codex took it. With `running`, the turn still going
 * shows only its prompt; the run serves its reply.
 */
export function threadMessages(
  turns: z.infer<typeof turnSchema>[],
  running: boolean,
  label?: ServerLabel | null,
): Message[] {
  return turns.flatMap((turn) => {
    const at = new Date((turn.startedAt ?? 0) * 1000).toISOString();
    const items = turn.items.flatMap((value) => itemOf(value) ?? []);
    const first = items.find((item) => item.type === 'userMessage');
    const prompts: Message[] = first
      ? [
          {
            id: first.id,
            role: 'user' as const,
            status: 'done' as const,
            parts: [{ kind: 'text' as const, text: userText(first) }],
            created_at: at,
          },
        ]
      : [];
    if (running && turn.status === 'inProgress') return prompts;
    const parts = items.flatMap((item): Part[] =>
      item.type === 'userMessage'
        ? item === first
          ? []
          : [{ kind: 'steer', text: userText(item) }]
        : itemParts(item, label),
    );
    const reply: Message = {
      id: turn.id,
      role: 'agent',
      status: turn.status === 'failed' ? 'failed' : 'done',
      parts,
      created_at: at,
      ended_at: turn.completedAt ? new Date(turn.completedAt * 1000).toISOString() : null,
      ...(turn.status === 'interrupted' ? { stopped: true } : {}),
    };
    return parts.length > 0 ? [...prompts, reply] : prompts;
  });
}

/** The `ui://` page of a finished MCP tool call, when its tool declares one. */
export function codexAppResourceUri(item: Extract<CodexItem, { type: 'mcpToolCall' }>): string | undefined {
  const uri = item.mcpAppUi?.resourceUri ?? item.mcpAppResourceUri ?? undefined;
  return typeof uri === 'string' && uri.startsWith('ui://') ? uri : undefined;
}
