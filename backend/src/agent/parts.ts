import {
  type Cell,
  type Message,
  type Part,
  TOOL_OUTPUT_LIMIT,
  TodoStatus,
  type ToolCall,
  ToolCallKind,
  ToolCallStatus,
  withoutMcpAppNotes,
  withoutUltrathink,
} from '@ops-console/shared';
import { z } from 'zod';
import { mcpTool, shellCommand } from '../action-log/classify';
import { redact } from '../action-log/redact';
import { maskSecrets } from '../secrets/secret-values';
import { backgroundStartOf, taskNotificationOf } from './claude-tasks';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import { isGoalAcknowledgement } from './goals';
import { HTML_RENDER_TOOL_NAME } from './html-render-tool';
import { SPAWN_SESSIONS_TOOL, spawnSessionsInputSchema } from './pull-request-tool';
import { skillNameOf } from './skill-plugin';
import type { KeepImage } from './tool-images';

const blockSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) }),
  z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    content: z.unknown().optional(),
    is_error: z.boolean().optional(),
  }),
  z.object({ type: z.string() }),
]);

export type ContentBlock = z.infer<typeof blockSchema>;

export const contentSchema = z.union([z.string(), z.array(blockSchema)]);

/**
 * One entry from `getSessionMessages`. `timestamp`, `is_meta`, `isCompactSummary` and `isQueuedCommand` are not in the
 * SDK's type. `isQueuedCommand` marks a user entry the SDK made from a `queued_command` attachment: a Steer.
 */
const entrySchema = z.object({
  type: z.enum(['user', 'assistant', 'system']),
  uuid: z.string(),
  message: z.object({ content: contentSchema }).loose(),
  parent_tool_use_id: z.string().nullable(),
  timestamp: z.string().optional(),
  is_meta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  isQueuedCommand: z.boolean().optional(),
});

export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

export const questionInputSchema = z.object({
  questions: z.array(
    z.object({
      question: z.string(),
      header: z.string().optional(),
      multiSelect: z.boolean().optional(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
    }),
  ),
});

/** Rows and characters per cell a Result shows (`10-dev-tools-compare`). */
const MAX_ROWS = 50;
const MAX_CELL = 200;

const resultBlockSchema = z.object({
  connection: z.string(),
  query: z.string().nullish(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  total: z.number().nullish(),
  ms: z.number().nullish(),
});

const compareBlockSchema = z.object({
  key: z.string(),
  value: z.union([z.string(), z.number()]),
  connections: z.array(z.string()).min(2),
  rows: z.array(z.object({ field: z.string(), values: z.array(z.unknown()) })),
});

function cell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  // Masked before the cut: a mask misses a secret that was cut short.
  return maskSecrets(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, MAX_CELL);
}

function nonEmpty(value: unknown): string | null {
  const shown = cell(value);
  return shown === null || shown === '' ? null : String(shown);
}

/** An `ops-result` or `ops-compare` fence as its part; null when the block does not read. */
function tablePart(lang: string, body: string): Part | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (lang === 'ops-result') {
    const block = resultBlockSchema.safeParse(json);
    if (!block.success) return null;
    return {
      kind: 'result',
      connection: block.data.connection,
      query: block.data.query ?? null,
      columns: block.data.columns,
      rows: block.data.rows.slice(0, MAX_ROWS).map((row) => row.map(cell)),
      total: block.data.total ?? null,
      ms: block.data.ms ?? null,
    };
  }
  const block = compareBlockSchema.safeParse(json);
  if (!block.success) return null;
  const { connections } = block.data;
  return {
    kind: 'comparison',
    key: block.data.key,
    value: String(block.data.value),
    connections,
    rows: block.data.rows.map((row) => {
      const values = connections.map((_, index) => nonEmpty(row.values[index]));
      const distinct = new Set(values.flatMap((value) => (value === null ? [] : [value.trim()])));
      return { field: row.field, values, differs: distinct.size > 1 };
    }),
  };
}

/** Splits ``` fences out of agent text into `code` parts, and Dev tools tables into `result` and `comparison` parts. */
function textParts(text: string): Part[] {
  const parts: Part[] = [];
  const fence = /```([\w+-]*)[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  for (let match = fence.exec(text); match !== null; match = fence.exec(text)) {
    const before = text.slice(last, match.index).trim();
    if (before) parts.push({ kind: 'text', text: before });
    const lang = match[1] ?? '';
    const body = (match[2] ?? '').replace(/\n$/, '');
    const table = lang === 'ops-result' || lang === 'ops-compare' ? tablePart(lang, body) : null;
    parts.push(table ?? { kind: 'code', lang, text: body });
    last = match.index + match[0].length;
  }
  const rest = text.slice(last).trim();
  if (rest) parts.push({ kind: 'text', text: rest });
  return parts;
}

const lines = (text: unknown, sign: '+' | '-') =>
  typeof text === 'string' && text ? text.split('\n').map((line) => ({ sign, text: line })) : [];

/** What a step calls an MCP server: by default its name; a kind may add the Connection's Access Level. */
export type ServerLabel = (server: string) => string | null;

export function stepText(name: string, input: Record<string, unknown>, label?: ServerLabel | null): string {
  const command = shellCommand(name, input);
  if (command !== null) return `$ ${redact(command)}`;
  if (name === 'Skill' && typeof input.skill === 'string') return `Skill ${skillNameOf(input.skill)}`;
  const mcp = mcpTool(name, (server) => (label?.(server) ?? null) !== null);
  if (mcp) return `${label?.(mcp.server) ?? mcp.server}: ${mcp.tool}`;
  const subject = input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return typeof subject === 'string' ? `${name} ${subject}` : name;
}

/**
 * What an Approval shows for a call: its command, or the whole input of one of the console's own tools and of a tool the
 * console has no words for. Another MCP Server's tool shows its name alone, since its input may hold a secret the
 * console does not know.
 */
export function commandSummary(toolName: string, input: Record<string, unknown>): string {
  const command = shellCommand(toolName, input);
  if (command !== null) return `$ ${command}`;
  if (toolName.startsWith(`mcp__${CONSOLE_TOOLS_SERVER}__`))
    return `${stepText(toolName, input)}\n${JSON.stringify(input)}`;
  return toolName !== 'Skill' && toolCallOf(toolName, input, '').kind === ToolCallKind.Other
    ? `${toolName} ${JSON.stringify(input)}`
    : stepText(toolName, input);
}

const word = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : undefined);

/** The call behind a tool step, before its result: what kind it is and what it ran, read or searched. */
export function toolCallOf(name: string, input: Record<string, unknown>, id: string): ToolCall {
  const base = { id, name, status: ToolCallStatus.Running };
  const command = shellCommand(name, input);
  if (command !== null) {
    return {
      ...base,
      kind: ToolCallKind.Command,
      command: redact(command),
      description: word(input.description),
    };
  }
  if (name === 'Read' || name === 'NotebookRead') {
    const offset = typeof input.offset === 'number' && Number.isInteger(input.offset) ? input.offset : null;
    return {
      ...base,
      kind: ToolCallKind.Read,
      path: word(input.file_path) ?? word(input.notebook_path),
      start_line: offset,
    };
  }
  if (name === 'Grep') {
    return {
      ...base,
      kind: ToolCallKind.Search,
      pattern: word(input.pattern),
      path: word(input.path) ?? word(input.glob),
    };
  }
  if (name === 'Glob' || name === 'LS') {
    return { ...base, kind: ToolCallKind.FileSearch, pattern: word(input.pattern), path: word(input.path) };
  }
  if (name === 'WebFetch') return { ...base, kind: ToolCallKind.Web, pattern: word(input.url) };
  if (name === 'WebSearch') return { ...base, kind: ToolCallKind.Web, pattern: word(input.query) };
  return { ...base, kind: mcpTool(name) ? ToolCallKind.Mcp : ToolCallKind.Other };
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** Most images one tool result keeps for the work log. */
const RESULT_IMAGES = 8;

/**
 * A tool result's text and images: its text blocks joined, an image named in the text and, with `keep`, saved for the
 * work log to show; Claude Code's reminders to the model left out.
 */
function resultOf(content: unknown, keep?: KeepImage): { text: string; images: string[] } {
  const images: string[] = [];
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((block: unknown) => {
              if (typeof block !== 'object' || block === null) return '';
              const { type, text: said, source } = block as { type?: unknown; text?: unknown; source?: unknown };
              if (type === 'text' && typeof said === 'string') return said;
              if (type !== 'image') return '';
              const data = (source as { type?: unknown; data?: unknown } | undefined)?.data;
              const kept = keep && images.length < RESULT_IMAGES && typeof data === 'string' ? keep(data) : null;
              if (kept !== null) images.push(kept);
              return '[image]';
            })
            .join('\n')
        : '';
  return { text: text.replace(REMINDER, '').trimEnd(), images };
}

/** A tool result's text: its text blocks joined, an image named, Claude Code's reminders to the model left out. */
export function resultText(content: unknown): string {
  return resultOf(content).text;
}

/**
 * `text` cut to `TOOL_OUTPUT_LIMIT`: a command keeps its end, where the result and the error are. Secrets are masked
 * before the cut, as a mask misses one that was cut short.
 */
export function keptOutput(kind: ToolCallKind, text: string): { output: string; truncated?: true } {
  const output = maskSecrets(text);
  if (output.length <= TOOL_OUTPUT_LIMIT) return { output };
  return kind === ToolCallKind.Command
    ? { output: output.slice(output.length - TOOL_OUTPUT_LIMIT), truncated: true }
    : { output: output.slice(0, TOOL_OUTPUT_LIMIT), truncated: true };
}

/**
 * Puts a tool's result on the step of its call, in `parts`: its output, whether it failed and, for a command, its exit
 * code. The index of the step, or -1 when no step has the call.
 */
export function attachResult(parts: Part[], id: string, content: unknown, failed: boolean, keep?: KeepImage): number {
  const index = parts.findIndex((part) => part.kind === 'step' && part.tool?.id === id);
  const part = parts[index];
  if (part?.kind !== 'step' || !part.tool) return -1;
  const { text, images } = resultOf(content, keep);
  const exit = /^Exit code (\d+)/.exec(text);
  const kept = keptOutput(part.tool.kind, exit ? text.slice(exit[0].length).replace(/^\n/, '') : text);
  parts[index] = {
    ...part,
    tool: {
      ...part.tool,
      ...kept,
      ...(images.length > 0 ? { images } : {}),
      status: failed ? ToolCallStatus.Failed : ToolCallStatus.Completed,
      ...(part.tool.kind === ToolCallKind.Command ? { exit_code: exit ? Number(exit[1]) : failed ? null : 0 } : {}),
    },
  };
  return index;
}

/** The tool results in a user entry's content: the calls they answer. */
export function toolResults(content: z.infer<typeof contentSchema>) {
  if (typeof content === 'string') return [];
  return content.flatMap((block) =>
    block.type === 'tool_result' && 'tool_use_id' in block
      ? [{ id: block.tool_use_id, content: block.content, failed: block.is_error === true }]
      : [],
  );
}

const planInputSchema = z.object({ plan: z.string().trim().min(1) });

const todoInputSchema = z.object({
  todos: z.array(z.object({ content: z.string(), status: z.enum(TodoStatus).catch(TodoStatus.Pending) })),
});

/**
 * A Bash step whose result says the command went to the background, as a background part; it ran until a task
 * notification says otherwise.
 */
function backgroundPart(parts: Part[], callId: string, content: unknown): void {
  const started = backgroundStartOf(resultText(content));
  if (started === null) return;
  const index = parts.findIndex((part) => part.kind === 'step' && part.tool?.id === callId);
  const step = parts[index];
  if (step?.kind !== 'step') return;
  parts[index] = {
    kind: 'background',
    task_id: started.taskId,
    command: step.tool?.command ?? step.text.replace(/^\$ /, ''),
    output: '',
    status: 'running',
  };
}

function toolParts(name: string, input: Record<string, unknown>, label?: ServerLabel | null, id = ''): Part[] {
  // Claude Code's plan mode ends with the plan as `ExitPlanMode`'s input.
  if (name === 'ExitPlanMode') {
    const parsed = planInputSchema.safeParse(input);
    if (parsed.success) return [{ kind: 'plan', text: parsed.data.plan }];
  }
  if (name === 'TodoWrite') {
    const parsed = todoInputSchema.safeParse(input);
    if (parsed.success) {
      return [{ kind: 'todos', items: parsed.data.todos.map((todo) => ({ text: todo.content, status: todo.status })) }];
    }
  }
  if (name === 'AskUserQuestion') {
    const parsed = questionInputSchema.safeParse(input);
    if (parsed.success) {
      return parsed.data.questions.map((question) => ({
        kind: 'question',
        text: question.question,
        header: question.header ?? '',
        multi_select: question.multiSelect ?? false,
        options: question.options.map((option) => ({ label: option.label, description: option.description ?? '' })),
      }));
    }
  }
  if (name === HTML_RENDER_TOOL_NAME) {
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'HTML';
    return [{ kind: 'html_render', call_id: id, title }];
  }
  if (name === SPAWN_SESSIONS_TOOL) {
    const parsed = spawnSessionsInputSchema.safeParse(input);
    if (parsed.success) return [{ kind: 'spawn', call_id: id, entries: parsed.data.sessions }];
  }
  const file = typeof input.file_path === 'string' ? input.file_path : null;
  if (file && (name === 'Edit' || name === 'MultiEdit' || name === 'Write')) {
    const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [input];
    const diff =
      name === 'Write'
        ? lines(input.content, '+')
        : edits.flatMap((edit) => [...lines(edit.old_string, '-'), ...lines(edit.new_string, '+')]);
    return [{ kind: 'diff', file, lines: diff }];
  }
  // An MCP tool's step keeps its call id: an MCP App captured under the call is drawn after it.
  return [
    {
      kind: 'step',
      text: stepText(name, input, label),
      tool: toolCallOf(name, input, id),
      ...(mcpTool(name) && id ? { call_id: id } : {}),
    },
  ];
}

/**
 * The step of a tool call whose input still streams: its path, command or URL as far as the input holds them. The
 * call's whole block replaces it.
 */
export function streamingStep(
  name: string,
  input: Record<string, unknown>,
  id: string,
  label?: ServerLabel | null,
): Part {
  return { kind: 'step', text: stepText(name, input, label), tool: toolCallOf(name, input, id) };
}

/** The step of a call whose input stopped streaming and never arrived whole: it did not run. */
export function abandonedStep(part: Part): Part {
  if (part.kind !== 'step' || !part.tool) return part;
  return { ...part, tool: { ...part.tool, status: ToolCallStatus.Failed, output: 'The call stopped before it ran.' } };
}

/** Parts for one assistant content block: text, tool calls, file edits, code blocks and questions. */
export function blockParts(block: ContentBlock, label?: ServerLabel | null): Part[] {
  if (block.type === 'text' && 'text' in block) return textParts(block.text);
  if (block.type === 'tool_use' && 'name' in block) return toolParts(block.name, block.input, label, block.id);
  return [];
}

function entryText(entry: z.infer<typeof entrySchema>): string {
  const { content } = entry.message;
  return typeof content === 'string'
    ? content
    : content.flatMap((block) => (block.type === 'text' && 'text' in block ? [block.text] : [])).join('\n');
}

const INTERRUPTED = /^\s*\[Request interrupted by user/;
const NOTIFICATION = /^\s*<task-notification>/;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const STEP_LIMIT = 140;

/** One line for a finished background task, from the `<summary>` the SDK writes as a user entry; null for any other text. */
function notificationStep(text: string): string | null {
  if (!NOTIFICATION.test(text)) return null;
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1] ?? '';
  const plain = summary.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity).trim();
  const line = maskSecrets(plain.replace(/\s+/g, ' '));
  if (!line) return 'Background task finished';
  return line.length > STEP_LIMIT ? `${line.slice(0, STEP_LIMIT - 1)}…` : line;
}

/** Prompts the operator typed; not tool results, compaction summaries, slash-command echoes or task notifications. */
function operatorText(entry: z.infer<typeof entrySchema>): string | null {
  if (entry.is_meta || entry.isCompactSummary) return null;
  const text = entryText(entry);
  if (!text.trim() || /^\s*<(command-|local-command-)/.test(text) || NOTIFICATION.test(text)) return null;
  // The notes MCP Apps left for the agent went before the operator's words; the page shows the words.
  return withoutUltrathink(withoutMcpAppNotes(text));
}

type BackgroundPart = Extract<Part, { kind: 'background' }>;

/** The background part of task `taskId` in `messages`, newest first; null when none has it. */
function backgroundOf(messages: Message[], taskId: string): { parts: Part[]; index: number } | null {
  for (let at = messages.length - 1; at >= 0; at--) {
    const parts = messages[at]?.parts ?? [];
    const index = parts.findIndex((part) => part.kind === 'background' && part.task_id === taskId);
    if (index >= 0) return { parts, index };
  }
  return null;
}

/**
 * Maps transcript entries to `Message`s, oldest first. Each operator prompt is one user message; the assistant
 * entries after it, with their tool calls and the Steers it read, are one agent message. Subagent entries and the uuids in `skip` (the
 * run in progress, served from memory) are left out.
 */
export function toMessages(
  raw: unknown[],
  skip: ReadonlySet<string> = new Set(),
  label?: ServerLabel | null,
  keep?: KeepImage,
): Message[] {
  const messages: Message[] = [];
  // Notifications and Steers that arrived before the agent's next entry; they open that message.
  let notices: Part[] = [];
  for (const value of raw) {
    const parsed = entrySchema.safeParse(value);
    if (!parsed.success) continue;
    const entry = parsed.data;
    if (entry.parent_tool_use_id !== null || entry.type === 'system' || skip.has(entry.uuid)) continue;
    // The goal row shows a goal change; Claude Code's reply that only acknowledges it does not.
    if (entry.type === 'assistant' && isGoalAcknowledgement({ type: 'assistant', message: entry.message })) continue;
    const createdAt = entry.timestamp ?? new Date(0).toISOString();
    if (entry.type === 'user') {
      const last = messages.at(-1);
      const results = toolResults(entry.message.content);
      if (results.length > 0) {
        if (last?.role === 'agent') {
          for (const result of results) {
            attachResult(last.parts, result.id, result.content, result.failed, keep);
            backgroundPart(last.parts, result.id, result.content);
          }
          last.ended_at = createdAt;
        }
        continue;
      }
      // Claude Code writes the stop as a user entry; it ends the agent's turn, and is not something the operator said.
      if (INTERRUPTED.test(entryText(entry))) {
        if (last?.role === 'agent') {
          last.stopped = true;
          last.ended_at = createdAt;
        }
        continue;
      }
      // Where Claude Code compacted the conversation (`/compact`), its summary stands in: the turn shows a step.
      if (entry.isCompactSummary) {
        const step: Part = { kind: 'step', text: 'Compacted the conversation' };
        if (last?.role === 'agent') last.parts.push(step);
        else notices.push(step);
        continue;
      }
      // A background shell's end shows on its part, wherever its turn was.
      const ended = taskNotificationOf(entryText(entry));
      const shell = ended === null ? null : backgroundOf(messages, ended.taskId);
      if (ended !== null && shell !== null) {
        shell.parts[shell.index] = { ...(shell.parts[shell.index] as BackgroundPart), status: ended.status };
        continue;
      }
      const notice = notificationStep(entryText(entry));
      if (notice !== null) {
        const last = messages.at(-1);
        if (last?.role === 'agent') last.parts.push({ kind: 'step', text: notice });
        else notices.push({ kind: 'step', text: notice });
        continue;
      }
      const text = operatorText(entry);
      // A Steer is the operator's words inside the agent's turn, where Claude Code read them.
      if (text !== null && entry.isQueuedCommand) {
        const last = messages.at(-1);
        if (last?.role === 'agent') last.parts.push({ kind: 'steer', text });
        else notices.push({ kind: 'steer', text });
        continue;
      }
      if (text !== null) {
        messages.push({
          id: entry.uuid,
          role: 'user',
          status: 'done',
          parts: [{ kind: 'text', text }],
          created_at: createdAt,
        });
      }
      continue;
    }
    const content = entry.message.content;
    const parts = [
      ...notices,
      ...(typeof content === 'string' ? textParts(content) : content.flatMap((block) => blockParts(block, label))),
    ];
    notices = [];
    const last = messages.at(-1);
    if (last?.role === 'agent') {
      last.parts.push(...parts);
      last.ended_at = createdAt;
    } else
      messages.push({
        id: entry.uuid,
        role: 'agent',
        status: 'done',
        parts,
        created_at: createdAt,
        ended_at: createdAt,
      });
  }
  return messages;
}
