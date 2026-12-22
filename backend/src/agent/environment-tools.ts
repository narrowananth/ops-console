import { tool } from '@anthropic-ai/claude-agent-sdk';
import {
  type AccessMode,
  type DelegatedTask,
  EnvironmentTool,
  type EnvironmentToolCall,
  LinkKind,
  type LinkRequest,
  WRITE_ENVIRONMENT_TOOLS,
} from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { CONSOLE_TOOLS_SERVER, type ToolResult, text } from './session-tools';

const named = (name: string) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;

export const READ_ENVIRONMENT_TOOL = named('read_environment');
export const RENAME_ENVIRONMENT_TOOL = named('rename_environment');
export const DELEGATE_TASK_TOOL = named('delegate_task');
export const DELEGATED_TASKS_TOOL = named('delegated_tasks');
export const REPLY_DELEGATED_TASK_TOOL = named('reply_delegated_task');
export const CANCEL_DELEGATED_TASK_TOOL = named('cancel_delegated_task');
export const ENVIRONMENT_CALL_TOOL = named('environment_call');
export const REQUEST_ENVIRONMENT_LINK_TOOL = named('request_environment_link');

/** The Environment tools' longest wait for a change, so a call never holds a run past ten minutes. */
const WAIT_MAX_SECONDS = 600;

export const delegateTaskInputSchema = z.object({
  environment: z.string().min(1).describe('The Linked environment: its label or id, from read_environment.'),
  repo: z
    .string()
    .min(1)
    .max(500)
    .describe("The Repo there: its name, path or Git URL, from environment_call's list_repos."),
  task: z
    .string()
    .min(1)
    .max(100_000)
    .describe('The task, written so the agent there needs nothing else: it does not see this conversation.'),
});
export const delegatedTasksInputSchema = z.object({
  wait_seconds: z
    .number()
    .int()
    .min(0)
    .max(WAIT_MAX_SECONDS)
    .optional()
    .describe(
      'Wait up to this many seconds for one of the tasks to change before answering; 0 (the default) answers at once.',
    ),
});
export const replyDelegatedTaskInputSchema = z.object({
  task_id: z.string().min(1),
  text: z.string().trim().min(1).max(100_000).describe('An answer to its question, or more to do.'),
});
export const cancelDelegatedTaskInputSchema = z.object({ task_id: z.string().min(1) });
export const environmentCallInputSchema = z.object({
  environment: z.string().min(1).describe('The Linked environment: its label or id.'),
  tool: z.enum(EnvironmentTool),
  session_id: z.string().min(1).optional().describe('read_session, send_message, stop_session: the Session there.'),
  text: z.string().trim().min(1).max(100_000).optional().describe('send_message: what to send.'),
  limit: z.number().int().min(1).max(50).optional().describe('read_session: the newest this many replies.'),
});
export const renameEnvironmentInputSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .nullable()
    .describe("The new Environment label; null goes back to the machine's own name."),
});
export const requestEnvironmentLinkInputSchema = z.object({
  reason: z.string().trim().min(1).max(2000).describe('Why you need the machine, in a sentence the operator reads.'),
  kind: z.enum(LinkKind).optional().describe('ssh, wsl or console, when you know how it is reached.'),
  host: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe('The SSH host, WSL distribution or console address, when you know it.'),
  wait_seconds: z
    .number()
    .int()
    .min(0)
    .max(WAIT_MAX_SECONDS)
    .optional()
    .describe('Wait up to this many seconds for the answer; 0 answers at once with the request still open.'),
});

/** What the Environment agent tools call. The Environments module provides it. */
export interface EnvironmentAgentTools {
  /** This Environment, its Linked environments and the machine's load. */
  read(): Promise<unknown>;
  rename(label: string | null): Promise<unknown>;
  delegate(
    sessionId: string,
    input: z.infer<typeof delegateTaskInputSchema>,
    access: AccessMode,
  ): Promise<DelegatedTask>;
  status(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<DelegatedTask[]>;
  reply(sessionId: string, taskId: string, text: string): Promise<DelegatedTask>;
  cancel(sessionId: string, taskId: string): Promise<DelegatedTask>;
  forward(environment: string, tool: EnvironmentTool, input: EnvironmentToolCall, access: AccessMode): Promise<unknown>;
  ask(
    sessionId: string,
    input: { reason: string; kind?: LinkKind | undefined; host?: string | undefined },
  ): LinkRequest;
  awaitAnswer(id: string, waitMs: number, signal?: AbortSignal): Promise<LinkRequest>;
}

/** The calls that change something, here or on a Linked environment: each writes an Action Log row before it runs. */
export function environmentToolWrites(toolName: string, input: Record<string, unknown>): string | null {
  switch (toolName) {
    case RENAME_ENVIRONMENT_TOOL:
      return `rename_environment ${String(input.label ?? 'to the machine name')}`;
    case DELEGATE_TASK_TOOL:
      return `delegate_task to ${String(input.environment)} in ${String(input.repo)}`;
    case REPLY_DELEGATED_TASK_TOOL:
      return `reply_delegated_task ${String(input.task_id)}`;
    case CANCEL_DELEGATED_TASK_TOOL:
      return `cancel_delegated_task ${String(input.task_id)}`;
    case ENVIRONMENT_CALL_TOOL:
      return WRITE_ENVIRONMENT_TOOLS.includes(input.tool as EnvironmentTool)
        ? `${String(input.tool)} on ${String(input.environment)}`
        : null;
    default:
      return null;
  }
}

async function answer(work: () => Promise<unknown> | unknown, failure: string): Promise<ToolResult> {
  try {
    return text(await work());
  } catch (error) {
    const why = error instanceof ApiError || error instanceof Error ? error.message : failure;
    return { content: [{ type: 'text', text: why }], isError: true };
  }
}

/**
 * The Environment tools an agent gets (docs/specs/environments.md): read and name this machine, hand a task to a Linked
 * environment and follow it, call another console's Environment tools, and ask the operator to link a machine. A call
 * to another console never runs above `access`, the calling Session's Access mode.
 */
export function environmentAgentTools(
  deps: EnvironmentAgentTools,
  sessionId: string,
  access: AccessMode,
  signal?: AbortSignal,
) {
  return [
    tool(
      'read_environment',
      "Reads this machine's Environment (label, platform, Machine kind, version), its load (CPU, memory, running Sessions) and its Linked environments: other machines reached over SSH, WSL or another console, each with its state and what it can do.",
      {},
      () => answer(() => deps.read(), 'the Environment could not be read'),
    ),
    tool(
      'rename_environment',
      "Sets this machine's Environment label, the name other consoles and the switcher show; null goes back to the machine's own name. Only when the operator asks.",
      renameEnvironmentInputSchema.shape,
      (args) => answer(() => deps.rename(args.label), 'the Environment was not renamed'),
    ),
    tool(
      'delegate_task',
      "Hands a task to a Linked environment: the console there starts a Session in one of its Repos with your task, at no more than this Session's Access mode. Follow it with delegated_tasks; answer its questions with reply_delegated_task. Use it when the work belongs on that machine (its Repo, its hardware, its network).",
      delegateTaskInputSchema.shape,
      (args) => answer(() => deps.delegate(sessionId, args, access), 'the task was not delegated'),
    ),
    tool(
      'delegated_tasks',
      "Lists this Session's Delegated tasks with each one's state (working, waiting, done, failed, lost), its newest reply and any question it waits on. Give wait_seconds to wait for one to change rather than calling again and again.",
      delegatedTasksInputSchema.shape,
      (args) =>
        answer(() => deps.status(sessionId, (args.wait_seconds ?? 0) * 1000, signal), 'the tasks could not be read'),
    ),
    tool(
      'reply_delegated_task',
      "Sends a message to a Delegated task's Session: the answer to its question, or more to do.",
      replyDelegatedTaskInputSchema.shape,
      (args) => answer(() => deps.reply(sessionId, args.task_id, args.text), 'the reply was not sent'),
    ),
    tool(
      'cancel_delegated_task',
      "Stops a Delegated task's Session on its machine. The task ends as failed.",
      cancelDelegatedTaskInputSchema.shape,
      (args) => answer(() => deps.cancel(sessionId, args.task_id), 'the task was not cancelled'),
    ),
    tool(
      'environment_call',
      "Calls one of a Linked environment's Environment tools: read_environment, list_repos, list_sessions, read_session (session_id, limit), send_message (session_id, text) or stop_session (session_id). A link that holds fewer than every Scope reaches only the Sessions it delegated there. Never runs above this Session's Access mode.",
      environmentCallInputSchema.shape,
      ({ environment, tool: name, ...input }) =>
        answer(() => deps.forward(environment, name, input, access), 'the call did not reach that environment'),
    ),
    tool(
      'request_environment_link',
      'Asks the operator to link a machine you need, such as a build box over SSH or a WSL distribution: a card in this Session lets them link it or decline. Give the reason and, if you know them, how it is reached and its host. With wait_seconds, waits for the answer.',
      requestEnvironmentLinkInputSchema.shape,
      (args) =>
        answer(async () => {
          const asked = deps.ask(sessionId, { reason: args.reason, kind: args.kind, host: args.host });
          const wait = (args.wait_seconds ?? 0) * 1000;
          return wait > 0 ? deps.awaitAnswer(asked.id, wait, signal) : asked;
        }, 'the request was not made'),
    ),
  ];
}
