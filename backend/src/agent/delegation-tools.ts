import { tool } from '@anthropic-ai/claude-agent-sdk';
import { agentQuestionSchema, RunOutcome, SpawnRole } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';
import type { ToolResult } from './session-tools';

const named = (name: string) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;

export const SESSION_STATUS_TOOL = named('session_status');
export const WAIT_FOR_SESSIONS_TOOL = named('wait_for_sessions');
export const CANCEL_SESSIONS_TOOL = named('cancel_sessions');
export const ANSWER_SESSION_QUESTION_TOOL = named('answer_session_question');
export const SEND_TO_SESSION_TOOL = named('send_to_session');

/** How long a wait lasts when the agent names no timeout, and the most it may name. */
export const WAIT_DEFAULT_SECONDS = 600;
export const WAIT_MAX_SECONDS = 1800;

/** Where a Spawned Session stands, as the starting Session's agent reads it. */
export enum DelegatedState {
  /** Its run goes. */
  Working = 'working',
  /** Its run waits on an Agent question the starting agent may answer. */
  Asks = 'asks_question',
  /** Its run waits on an Approval only the operator gives. */
  NeedsOperator = 'needs_operator',
  /** Its last run ended; `result` holds its reply. */
  Finished = 'finished',
  /** Nothing ran yet, or its last run was taken back. */
  Idle = 'idle',
}

export const delegatedStatusSchema = z.object({
  session_id: z.string(),
  title: z.string(),
  repo: z.string().nullable(),
  role: z.enum(SpawnRole).nullable(),
  state: z.enum(DelegatedState),
  run_outcome: z.enum(RunOutcome).nullable(),
  branch: z.string().nullable(),
  pull_request: z.string().nullable(),
  question: z.object({ request_id: z.string(), questions: z.array(agentQuestionSchema) }).nullable(),
  result: z.string().nullable(),
});
export type DelegatedStatus = z.infer<typeof delegatedStatusSchema>;

const ids = z.array(z.string().min(1)).min(1).max(50);

export const sessionStatusInputSchema = z.object({
  /** The Spawned Sessions to read; every one this Session started when left out. */
  session_ids: ids.optional(),
});
export const waitForSessionsInputSchema = z.object({
  session_ids: ids.optional(),
  timeout_seconds: z.number().int().min(1).max(WAIT_MAX_SECONDS).optional(),
});
export const cancelSessionsInputSchema = z.object({ session_ids: ids });
export const answerSessionQuestionInputSchema = z.object({
  session_id: z.string().min(1),
  request_id: z.string().min(1),
  /** One entry per question id: the option labels picked, or the typed answer as one entry. */
  answers: z.record(z.string(), z.array(z.string())),
});
export const sendToSessionInputSchema = z.object({
  session_id: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
  /** `auto` steers into a running turn or starts an idle Session; `queue` waits for the turn to end. */
  mode: z.enum(['auto', 'queue']).default('auto'),
});

export type WaitResult = { timed_out: boolean; sessions: DelegatedStatus[] };
export type SentToSession = { session_id: string; title: string; how: 'started' | 'steered' | 'queued' };

/** What the delegation tools reach. The Workspace provides it. */
export interface SessionDelegation {
  /** The Spawned Sessions `sessionId` started (all, or those named), each as it stands; reading a result delivers it. */
  status(sessionId: string, ids?: string[]): DelegatedStatus[];
  /**
   * Waits until every named Spawned Session (every working one when none is named) has finished, or one asks a
   * question or needs the operator, or `timeoutMs` passes or `signal` aborts.
   */
  wait(sessionId: string, ids: string[] | undefined, timeoutMs: number, signal?: AbortSignal): Promise<WaitResult>;
  /** Stops the runs of the named Spawned Sessions and clears their queues; their Sessions stay. */
  cancel(sessionId: string, ids: string[]): DelegatedStatus[];
  /** Answers a Spawned Session's open Agent question for it. */
  answer(sessionId: string, childId: string, requestId: string, answers: Record<string, string[]>): void;
  /** Sends a message to another Session, marked as from this one. */
  send(sessionId: string, input: z.infer<typeof sendToSessionInputSchema>): Promise<SentToSession>;
}

/** What a wait or status read tells the agent to do next. */
export function waitNote(result: WaitResult): string {
  if (result.sessions.some((one) => one.state === DelegatedState.Asks)) {
    return "A Session asks a question: answer it with answer_session_question when the answer follows from its task or the operator's instructions; otherwise ask the operator. Never guess an answer.";
  }
  if (result.timed_out) {
    return "The wait timed out; the Sessions still work. Each one's result reaches you as a message when it finishes, so end your turn when no other work is left instead of waiting again.";
  }
  return 'Every Session named has stopped working.';
}

async function answer(work: () => unknown | Promise<unknown>, failure: string): Promise<ToolResult> {
  try {
    const value = await work();
    return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
  } catch (error) {
    const why = error instanceof ApiError ? error.message : failure;
    return { content: [{ type: 'text', text: why }], isError: true };
  }
}

/**
 * The console tools that follow and steer the Sessions an agent started with `spawn_sessions` (t3code's `task_status`,
 * `task_cancel`, `t3_thread_wait`), and message any Session (`t3_thread_send`).
 */
export function delegationTools(delegation: SessionDelegation, sessionId: string, signal?: AbortSignal) {
  return [
    tool(
      'session_status',
      "Reads the Sessions this Session started with spawn_sessions: each one's state (working, asks_question, needs_operator, finished, idle), its branch, pull request, open question and, once finished, its final reply as result. Leave out session_ids to read all of them. Do not poll a working Session: its result reaches you as a message when it finishes.",
      sessionStatusInputSchema.shape,
      (args) =>
        answer(() => ({ sessions: delegation.status(sessionId, args.session_ids) }), 'the Sessions could not be read'),
    ),
    tool(
      'wait_for_sessions',
      `Waits for Sessions this Session started with spawn_sessions, and returns as session_status does once every one named has finished, one asks a question or needs the operator, or timeout_seconds pass (${WAIT_DEFAULT_SECONDS} by default, at most ${WAIT_MAX_SECONDS}). Leave out session_ids to wait for every working one. Wait only when this turn needs their results; a timeout does not stop them.`,
      waitForSessionsInputSchema.shape,
      (args) =>
        answer(async () => {
          const result = await delegation.wait(
            sessionId,
            args.session_ids,
            (args.timeout_seconds ?? WAIT_DEFAULT_SECONDS) * 1000,
            signal,
          );
          return { ...result, next: waitNote(result) };
        }, 'the wait failed'),
    ),
    tool(
      'cancel_sessions',
      'Stops the running turns of Sessions this Session started with spawn_sessions, and drops their queued messages. A finished Session keeps its result and its branch; the operator can still open it.',
      cancelSessionsInputSchema.shape,
      (args) =>
        answer(() => ({ sessions: delegation.cancel(sessionId, args.session_ids) }), 'the Sessions were not stopped'),
    ),
    tool(
      'answer_session_question',
      "Answers the open question of a Session this Session started, by its session_id and request_id from session_status or its message. Give answers as an object of question id to a list: the option labels picked, or one typed answer. Answer only what follows from the Session's task or the operator's instructions; ask the operator for anything else. A question asking for a secret is the operator's to answer.",
      answerSessionQuestionInputSchema.shape,
      (args) =>
        answer(() => {
          delegation.answer(sessionId, args.session_id, args.request_id, args.answers);
          return 'Answered: the Session carries on.';
        }, 'the question was not answered'),
    ),
    tool(
      'send_to_session',
      "Sends a message to another Session, such as the one that started this one or one you started, marked as coming from this Session. mode auto (the default) puts it into the turn it is running, or starts it when idle; queue waits for its turn to end. It cannot reach a Session whose Access mode allows more than this one's. The other Session's agent answers with send_to_session in turn, if it needs to.",
      sendToSessionInputSchema.shape,
      (args) =>
        answer(async () => {
          const sent = await delegation.send(sessionId, args);
          return `Sent to "${sent.title}" (${sent.session_id}): ${sent.how === 'started' ? 'its turn started' : sent.how === 'steered' ? 'it reads it at its next step' : 'it goes after the running turn'}.`;
        }, 'the message was not sent'),
    ),
  ];
}
