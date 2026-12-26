import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  ModelInfo,
  Options,
  SDKMessage,
  SDKPermissionDenial,
  SDKUserMessage,
  SlashCommand,
  WarmQuery,
} from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { collectMessage, parseJson } from '../../src/accounts/harness/anthropic';
import { SseParser } from '../../src/accounts/harness/sse';
import type { AgentSdk } from '../../src/agent/agent-sdk';

type RateLimit = {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  five_hour?: { pct: number; resetsInHours: number };
  seven_day?: { pct: number; resetsInHours: number };
};

/** One scripted step of a run. */
export type Step =
  | { text: string }
  | {
      tool: string;
      input: Record<string, unknown>;
      fails?: string;
      /** What the call prints, as its `PostToolUse` `tool_response`; `ok` when not given. */
      output?: string;
      classifierAsks?: boolean;
      /** Holds the call open, between its `PreToolUse` and its result, until the promise settles. */
      hold?: Promise<unknown>;
      /** The subagent making the call, as the permission callback's `agentID` says; none means the main agent. */
      agent?: string;
      /**
       * The call's input streams first, in two halves, as `input_json_delta` events. `hold` holds the stream after the
       * first half until it settles; `abandon` ends the stream there and the call never runs.
       */
      streams?: { hold?: Promise<unknown>; abandon?: true };
    }
  /** What the run's final `result` message reports as its cost. */
  | { cost: { usd: number; tokens: number } }
  | { rateLimit: RateLimit }
  /** A rate-limit event exactly as given, for shapes a later SDK might send. */
  | { rateLimitInfo: object }
  /** The API refuses the account for its limit; the run ends. */
  | { rejected: true }
  /** The account's sign-in expired and cannot refresh; the run ends. */
  | { signInExpired: true }
  /** Claude Code calls the API at `ANTHROPIC_BASE_URL`, when set, and ends the run as an authentication failure when it is refused. */
  | { callApi: true }
  /**
   * Claude Code asks the run's model at `ANTHROPIC_BASE_URL`, streamed, with a system prompt and `tools`, and runs each
   * tool call the answer makes (its result `ok`) until an answer makes none. A refused request ends the run as Claude
   * Code ends it: a 429 as a limit, a 401 or 403 as a failed sign-in, anything else as an API error.
   */
  | { callModel: { tools?: { name: string; description: string; input_schema: object }[] } }
  /** The model's API answers with an error, as Claude Code's API-error message and failed result say; the run ends. */
  | { apiError: { code: string; text: string } }
  /** Claude Code fails mid-run with no API error: an `error_during_execution` result; the run ends. */
  | { executionError: string }
  /** Holds the run until the promise settles. */
  | { wait: Promise<unknown> }
  /** The agent changes its folder as its own commands would, a `git commit` included: called with the run's `cwd`. */
  | { act: (cwd: string) => unknown }
  /** The SDK throws, as when the Claude Code process dies. */
  | { crash: string }
  /**
   * The agent starts a subagent, as Claude Code's `task_started` says; `parent` is the task that launched it. `toolUseId`
   * is the call that started it, `tu-<id>` when not given: a SendMessage resume names its own call.
   */
  | { task: { id: string; description: string; type?: string; parent?: string; toolUseId?: string } }
  /**
   * A model message with its usage, as Claude Code emits one per content block: `repeat` sends the same message id
   * again. `task` names the subagent it came from; none means the main agent. `toolUseId` is the call its messages
   * name, `tu-<task>` when not given: a resumed subagent's messages keep naming the call that first started it.
   */
  | {
      usage: {
        id: string;
        model?: string;
        task?: string;
        toolUseId?: string;
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        repeat?: number;
      };
    }
  /** A subagent ends, as `task_notification` says. */
  | { taskEnds: { id: string; status: 'completed' | 'failed' | 'stopped'; summary?: string } }
  /** The live background tasks after a change, as `background_tasks_changed` says: a shell is `local_bash`. */
  | { background: { id: string; type?: string; ambient?: boolean }[] }
  /** A reply of Claude Code's own, not the model's (`<synthetic>`), as it answers `/goal`. */
  | { synthetic: string }
  /** A blocking Stop hook continues the turn with its feedback, as the `/goal` check does. */
  | { stopHook: string }
  /** Claude Code compacts the conversation, as `/compact` does. */
  | { compactBoundary: true }
  /** Claude Code names the conversation: an `ai-title` entry in the transcript, outside the message chain. */
  | { aiTitle: string }
  /** A request failed and Claude Code sends it again after a wait, as its `api_retry` message says. */
  | { apiRetry: { attempt: number; max: number; delayMs: number } };

export type Call = { prompt: string; options: Options; configDir: string; sessionId: string };

const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const READS = new Set(['Read', 'Glob', 'Grep']);

/** The project key Claude Code files a working directory's transcripts under. */
const projectKey = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-');

const sdk = (message: object) => message as SDKMessage;

/** Whether an in-process MCP tool is annotated read only: in plan mode a hook's `allow` covers no other MCP tool. */
async function readsOnly(options: Options, tool: string): Promise<boolean> {
  const [, server = '', name] = tool.split('__');
  const config = options.mcpServers?.[server];
  if (!config || !('instance' in config)) return false;
  const [inside, outside] = InMemoryTransport.createLinkedPair();
  await config.instance.connect(inside);
  const client = new Client({ name: 'fake-claude', version: '1' });
  await client.connect(outside);
  try {
    return (await client.listTools()).tools.some((one) => one.name === name && one.annotations?.readOnlyHint === true);
  } finally {
    await client.close();
  }
}

/**
 * Stands in for the Claude Agent SDK. Replays scripted runs the way Claude Code would: transcripts written to the
 * config dir in `CLAUDE_CONFIG_DIR` (or `home`), `PreToolUse` hooks first, then `disallowedTools`, then the
 * permission mode and `canUseTool`, then `PostToolUse` hooks.
 */
export class FakeAgentSdk implements AgentSdk {
  readonly calls: Call[] = [];
  /** Tool calls that ran, with the input they ran with. */
  readonly ran: { tool: string; input: Record<string, unknown> }[] = [];
  private readonly scripts: Step[][] = [];
  /** The status of each model request a `callModel` step made. */
  readonly modelAnswers: number[] = [];
  /** What the next runs' `init` message says about MCP servers. */
  mcpServers: { name: string; status: string }[] = [];
  /** Each process `startup` made, with whether a message used it or it was closed first. */
  readonly warmed: { options: Options; used: boolean; closed: boolean }[] = [];

  async startup(options: Options): Promise<WarmQuery> {
    const process = { options, used: false, closed: false };
    this.warmed.push(process);
    return {
      query: (prompt) => {
        process.used = true;
        if (typeof prompt === 'string') throw new Error('the console sends its message as streaming input');
        return this.query(prompt, options) as ReturnType<WarmQuery['query']>;
      },
      close: () => {
        process.closed = true;
      },
      [Symbol.asyncDispose]: async () => {
        process.closed = true;
      },
    };
  }

  constructor(private readonly home: string) {}

  /** What `supportedModels` answers; null rejects, as a Claude Code that cannot start. */
  models: ModelInfo[] | null = [];
  /** The options each `supportedModels` read was asked with. */
  readonly modelReads: Options[] = [];

  async supportedModels(options: Options): Promise<ModelInfo[]> {
    this.modelReads.push(options);
    if (this.models === null) throw new Error('Claude Code did not start');
    return this.models;
  }

  /** What `supportedCommands` answers; null rejects, as a Claude Code that cannot start. */
  commands: SlashCommand[] | null = [];
  /** The options each `supportedCommands` read was asked with. */
  readonly commandReads: Options[] = [];

  async supportedCommands(options: Options): Promise<SlashCommand[]> {
    this.commandReads.push(options);
    if (this.commands === null) throw new Error('Claude Code did not start');
    return this.commands;
  }

  script(...steps: Step[]): void {
    this.scripts.push(steps);
  }

  /** The Steers each run got after its prompt, in order. */
  readonly steers: string[] = [];

  async *query(input: AsyncIterable<SDKUserMessage>, options: Options): AsyncGenerator<SDKMessage> {
    // The prompt is the first message; Steers follow it while the input stays open, as Claude Code reads them.
    const reader = input[Symbol.asyncIterator]();
    const first = await reader.next();
    if (first.done) throw new Error('Claude Code got no prompt');
    const textOf = (message: SDKUserMessage) =>
      typeof message.message.content === 'string' ? message.message.content : JSON.stringify(message.message.content);
    const prompt = textOf(first.value);
    const promptUuid = first.value.uuid ?? crypto.randomUUID();
    const inbox: { uuid: string; text: string }[] = [];
    let inputEnded = false;
    let heard = () => {};
    void (async () => {
      for (let next = await reader.next(); !next.done; next = await reader.next()) {
        inbox.push({ uuid: next.value.uuid ?? crypto.randomUUID(), text: textOf(next.value) });
        heard();
      }
      inputEnded = true;
      heard();
    })();
    const configDir = options.env?.CLAUDE_CONFIG_DIR ?? this.home;
    const sessionId = options.resume ?? crypto.randomUUID();
    const dir = path.join(configDir, 'projects', projectKey(options.cwd ?? ''));
    const file = path.join(dir, `${sessionId}.jsonl`);
    if (options.resume && !existsSync(file)) throw new Error(`No conversation found with session ID: ${sessionId}`);
    // Aborting the controller ends the query with an error wherever it waits, as Claude Code's does. It listens
    // before the first await, so a stop that lands while the run starts still ends it.
    const signal = options.abortController?.signal;
    const aborted = new Promise<never>((_resolve, reject) => {
      const fail = () => reject(new Error('Claude Code process aborted by user'));
      if (signal?.aborted) fail();
      else signal?.addEventListener('abort', fail, { once: true });
    });
    aborted.catch(() => {});
    const abortable = <T>(promise: Promise<T>) => Promise.race([promise, aborted]);
    this.calls.push({ prompt, options, configDir, sessionId });
    const steps = this.scripts.shift() ?? [{ text: 'Done.' }];
    await mkdir(dir, { recursive: true });

    // A resumed run chains onto the transcript's last entry, or onto `resumeSessionAt`, as Claude Code does.
    const existing = options.resume ? (await readFile(file, 'utf8')).trim().split('\n') : [];
    let parent: string | null =
      options.resumeSessionAt ?? (existing.length ? JSON.parse(existing.at(-1) ?? '{}').uuid : null);
    const write = async (type: 'user' | 'assistant', content: unknown, model?: string): Promise<string> => {
      const uuid = crypto.randomUUID();
      const message =
        type === 'user' ? { role: 'user', content } : { role: 'assistant', type: 'message', content, model };
      const entry = {
        parentUuid: parent,
        isSidechain: false,
        type,
        message,
        uuid,
        timestamp: new Date().toISOString(),
        userType: 'external',
        cwd: options.cwd,
        sessionId,
      };
      await appendFile(file, `${JSON.stringify(entry)}\n`);
      parent = uuid;
      return uuid;
    };
    const assistant = async (content: unknown[], extra: object = {}) =>
      sdk({
        type: 'assistant',
        message: { role: 'assistant', content },
        parent_tool_use_id: null,
        uuid: await write('assistant', content),
        session_id: sessionId,
        ...extra,
      });
    const hooks = async (event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', input: object, id: string) => {
      const outputs: HookJSONOutput[] = [];
      const matchers: HookCallbackMatcher[] = options.hooks?.[event] ?? [];
      for (const matcher of matchers) {
        for (const hook of matcher.hooks) {
          const hookInput = { hook_event_name: event, session_id: sessionId, cwd: options.cwd, ...input } as HookInput;
          outputs.push(await abortable(hook(hookInput, id, { signal: new AbortController().signal })));
        }
      }
      return outputs;
    };

    yield sdk({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      mcp_servers: this.mcpServers,
      uuid: crypto.randomUUID(),
    });
    await write('user', prompt);
    const denials: SDKPermissionDenial[] = [];
    let cost = { usd: 0, tokens: 0 };

    // The prompts the turn has read: its own, then each Steer folded in at a step, as `user_message_uuids` says.
    const read: string[] = [promptUuid];
    // A Steer that came while the turn ran is folded in at its next step: a `queued_command` attachment in the
    // transcript, and the next reply echoes its uuid.
    const foldIn = async function* (this: FakeAgentSdk) {
      for (const steer of inbox.splice(0)) {
        this.steers.push(steer.text);
        const uuid = crypto.randomUUID();
        await appendFile(
          file,
          `${JSON.stringify({
            parentUuid: parent,
            isSidechain: false,
            type: 'attachment',
            attachment: { type: 'queued_command', prompt: steer.text, source_uuid: steer.uuid },
            uuid,
            timestamp: new Date().toISOString(),
            sessionId,
          })}\n`,
        );
        parent = uuid;
        read.push(steer.uuid);
        yield await assistant([{ type: 'text', text: 'Noted.' }], {
          user_message_uuid: steer.uuid,
          user_message_uuids: [...read],
        });
      }
    }.bind(this);

    // Tool results as Claude Code streams them, after the call: a user message on the main thread.
    const results: SDKMessage[] = [];
    for (const step of steps) {
      yield* foldIn();
      yield* results.splice(0);
      if ('cost' in step) {
        cost = step.cost;
      } else if ('wait' in step) {
        await abortable(step.wait);
      } else if ('act' in step) {
        await abortable(Promise.resolve(step.act(options.cwd ?? '')));
      } else if ('task' in step) {
        yield sdk({
          type: 'system',
          subtype: 'task_started',
          task_id: step.task.id,
          tool_use_id: step.task.toolUseId ?? `tu-${step.task.id}`,
          description: step.task.description,
          subagent_type: step.task.type ?? 'general-purpose',
          ...(step.task.parent ? { parent_task_id: step.task.parent } : {}),
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('usage' in step) {
        const { usage } = step;
        for (let again = 0; again <= (usage.repeat ?? 0); again++) {
          yield sdk({
            type: 'assistant',
            message: {
              id: usage.id,
              role: 'assistant',
              model: usage.model ?? 'claude-sonnet-5-5',
              content: [{ type: 'text', text: 'working' }],
              usage: {
                input_tokens: usage.input,
                output_tokens: usage.output,
                cache_read_input_tokens: usage.cacheRead ?? 0,
                cache_creation_input_tokens: usage.cacheWrite ?? 0,
              },
            },
            parent_tool_use_id: usage.toolUseId ?? (usage.task ? `tu-${usage.task}` : null),
            uuid: crypto.randomUUID(),
            session_id: sessionId,
          });
        }
      } else if ('taskEnds' in step) {
        yield sdk({
          type: 'system',
          subtype: 'task_notification',
          task_id: step.taskEnds.id,
          status: step.taskEnds.status,
          output_file: '',
          summary: step.taskEnds.summary ?? '',
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('background' in step) {
        yield sdk({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: step.background.map((task) => ({
            task_id: task.id,
            task_type: task.type ?? 'local_bash',
            description: 'background task',
            ...(task.ambient ? { ambient: true } : {}),
          })),
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('apiRetry' in step) {
        yield sdk({
          type: 'system',
          subtype: 'api_retry',
          attempt: step.apiRetry.attempt,
          max_retries: step.apiRetry.max,
          retry_delay_ms: step.apiRetry.delayMs,
          error_status: 529,
          error: 'server_error',
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('aiTitle' in step) {
        await appendFile(file, `${JSON.stringify({ type: 'ai-title', aiTitle: step.aiTitle, sessionId })}\n`);
      } else if ('crash' in step) {
        throw new Error(step.crash);
      } else if ('synthetic' in step) {
        const content = [{ type: 'text', text: step.synthetic }];
        yield sdk({
          type: 'assistant',
          message: { role: 'assistant', model: '<synthetic>', content },
          parent_tool_use_id: null,
          uuid: await write('assistant', content, '<synthetic>'),
          session_id: sessionId,
        });
      } else if ('stopHook' in step) {
        yield sdk({
          type: 'user',
          isSynthetic: true,
          message: { role: 'user', content: `Stop hook feedback:\n${step.stopHook}` },
          parent_tool_use_id: null,
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('compactBoundary' in step) {
        const uuid = crypto.randomUUID();
        await appendFile(
          file,
          `${JSON.stringify({ type: 'system', subtype: 'compact_boundary', parentUuid: parent, uuid, sessionId, timestamp: new Date().toISOString() })}\n`,
        );
        parent = uuid;
        // Claude Code goes on from its summary of what came before.
        const summary = crypto.randomUUID();
        await appendFile(
          file,
          `${JSON.stringify({ parentUuid: parent, isSidechain: false, type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' }, uuid: summary, timestamp: new Date().toISOString(), userType: 'external', cwd: options.cwd, sessionId })}\n`,
        );
        parent = summary;
        yield sdk({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { trigger: 'manual', pre_tokens: 1000 },
          uuid,
          session_id: sessionId,
        });
      } else if ('text' in step) {
        const half = Math.ceil(step.text.length / 2);
        const event = (value: object) =>
          sdk({
            type: 'stream_event',
            event: value,
            parent_tool_use_id: null,
            uuid: crypto.randomUUID(),
            session_id: sessionId,
          });
        yield event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        yield event({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: step.text.slice(0, half) },
        });
        yield event({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: step.text.slice(half) },
        });
        yield await assistant([{ type: 'text', text: step.text }]);
      } else if ('rateLimit' in step) {
        const window = (value?: { pct: number; resetsInHours: number }) =>
          value && {
            utilization: value.pct / 100,
            resetsAt: Math.floor(Date.now() / 1000 + value.resetsInHours * 3600),
            status: step.rateLimit.status,
          };
        yield sdk({
          type: 'rate_limit_event',
          rate_limit_info: {
            status: step.rateLimit.status,
            unifiedWindows: {
              five_hour: window(step.rateLimit.five_hour),
              seven_day: window(step.rateLimit.seven_day),
            },
          },
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('rateLimitInfo' in step) {
        yield sdk({
          type: 'rate_limit_event',
          rate_limit_info: step.rateLimitInfo,
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
      } else if ('callApi' in step) {
        const base = options.env?.ANTHROPIC_BASE_URL;
        const answer = base
          ? await fetch(`${base}/v1/messages`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${options.env?.ANTHROPIC_AUTH_TOKEN}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ messages: [{ role: 'user', content: prompt }] }),
            })
          : null;
        await answer?.text();
        if (answer && !answer.ok) {
          yield await assistant([{ type: 'text', text: `API Error: ${answer.status}` }], {
            error: 'authentication_failed',
          });
          yield sdk({
            type: 'result',
            subtype: 'success',
            is_error: true,
            permission_denials: denials,
            session_id: sessionId,
          });
          return;
        }
      } else if ('callModel' in step) {
        const base = options.env?.ANTHROPIC_BASE_URL;
        if (!base) throw new Error('Claude Code has no API to call');
        const messages: unknown[] = [{ role: 'user', content: prompt }];
        for (let turn = 0; turn < 5; turn++) {
          const answer = await abortable(
            fetch(`${base}/v1/messages?beta=true`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${options.env?.ANTHROPIC_AUTH_TOKEN}`,
                'content-type': 'application/json',
                'anthropic-version': '2023-06-01',
              },
              body: JSON.stringify({
                model: options.model,
                max_tokens: 32_000,
                stream: true,
                system: [{ type: 'text', text: 'You are Claude Code.' }],
                messages,
                tools: step.callModel.tools ?? [],
              }),
            }),
          );
          this.modelAnswers.push(answer.status);
          const body = await answer.text();
          if (!answer.ok) {
            const error =
              answer.status === 429
                ? 'rate_limit'
                : answer.status === 401 || answer.status === 403
                  ? 'authentication_failed'
                  : 'unknown';
            const said = `API Error: ${answer.status} ${body}`;
            yield await assistant([{ type: 'text', text: said }], { error });
            yield sdk({
              type: 'result',
              subtype: 'success',
              is_error: true,
              result: said,
              permission_denials: denials,
              session_id: sessionId,
            });
            return;
          }
          const parser = new SseParser();
          const events = [...parser.push(body), ...parser.end()].map((event) => ({
            event: event.event ?? '',
            data: parseJson(event.data) as Record<string, unknown>,
          }));
          const message = collectMessage(events);
          const content = message.content as { type: string; id?: string; name?: string; input?: unknown }[];
          const usage = message.usage as Record<string, number>;
          yield sdk({
            type: 'assistant',
            message: { id: message.id, role: 'assistant', model: message.model, content, usage },
            parent_tool_use_id: null,
            uuid: await write('assistant', content),
            session_id: sessionId,
          });
          const calls = content.filter((block) => block.type === 'tool_use');
          if (calls.length === 0) break;
          const results = calls.map((call) => {
            this.ran.push({ tool: String(call.name), input: call.input as Record<string, unknown> });
            return { type: 'tool_result', tool_use_id: call.id, content: 'ok' };
          });
          await write('user', results);
          messages.push({ role: 'assistant', content }, { role: 'user', content: results });
        }
      } else if ('signInExpired' in step) {
        yield await assistant(
          [{ type: 'text', text: 'Failed to authenticate: OAuth session expired and could not be refreshed' }],
          { error: 'authentication_failed' },
        );
        yield sdk({
          type: 'result',
          subtype: 'success',
          is_error: true,
          permission_denials: denials,
          session_id: sessionId,
        });
        return;
      } else if ('apiError' in step) {
        yield await assistant([{ type: 'text', text: step.apiError.text }], { error: step.apiError.code });
        yield sdk({
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: step.apiError.text,
          permission_denials: denials,
          session_id: sessionId,
        });
        return;
      } else if ('executionError' in step) {
        yield sdk({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: [step.executionError],
          permission_denials: denials,
          session_id: sessionId,
        });
        return;
      } else if ('rejected' in step) {
        yield sdk({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1 },
          uuid: crypto.randomUUID(),
          session_id: sessionId,
        });
        yield await assistant([{ type: 'text', text: "You've hit your limit" }], { error: 'rate_limit' });
        yield sdk({
          type: 'result',
          subtype: 'success',
          is_error: true,
          permission_denials: denials,
          session_id: sessionId,
        });
        return;
      } else {
        const id = `toolu_${crypto.randomUUID()}`;
        if (step.streams) {
          const json = JSON.stringify(step.input);
          const half = Math.ceil(json.length / 2);
          const event = (value: object) =>
            sdk({
              type: 'stream_event',
              event: value,
              parent_tool_use_id: null,
              uuid: crypto.randomUUID(),
              session_id: sessionId,
            });
          yield event({
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id, name: step.tool, input: {} },
          });
          yield event({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: json.slice(0, half) },
          });
          if (step.streams.hold) await step.streams.hold;
          if (step.streams.abandon) continue;
          yield event({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: json.slice(half) },
          });
        }
        yield await assistant([{ type: 'tool_use', id, name: step.tool, input: step.input }]);
        const result = async (content: string, isError: boolean) => {
          const blocks = [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }];
          const uuid = await write('user', blocks);
          if (!step.agent) {
            results.push(
              sdk({
                type: 'user',
                message: { role: 'user', content: blocks },
                parent_tool_use_id: null,
                uuid,
                session_id: sessionId,
              }),
            );
          }
        };
        const deny = async (message: string) => {
          denials.push({ tool_name: step.tool, tool_use_id: id, tool_input: step.input });
          await result(message, true);
        };
        // The `skills` list hides every other skill from the main agent, and the Skill tool refuses it before any hook.
        const skill = step.tool === 'Skill' ? String(step.input.skill ?? '') : null;
        if (skill !== null && !step.agent && Array.isArray(options.skills) && !options.skills.includes(skill)) {
          await result(`Unknown skill: ${skill}`, true);
          continue;
        }

        const pre = await hooks(
          'PreToolUse',
          {
            tool_name: step.tool,
            tool_input: step.input,
            tool_use_id: id,
            ...(step.agent ? { agent_id: step.agent } : {}),
          },
          id,
        );
        const decisions = pre.flatMap((output) =>
          'hookSpecificOutput' in output && output.hookSpecificOutput?.hookEventName === 'PreToolUse'
            ? [output.hookSpecificOutput]
            : [],
        );
        const hookDeny = decisions.find((decision) => decision.permissionDecision === 'deny');
        if (hookDeny) {
          await deny(hookDeny.permissionDecisionReason ?? 'Denied by hook');
          continue;
        }
        if (this.disallowed(options.disallowedTools ?? [], step.tool, step.input)) {
          await deny(`Permission to use ${step.tool} has been denied.`);
          continue;
        }
        let input = step.input;
        const hookAllowed =
          decisions.some((decision) => decision.permissionDecision === 'allow') &&
          !(
            options.permissionMode === 'plan' &&
            step.tool.startsWith('mcp__') &&
            !(await readsOnly(options, step.tool))
          );
        if (!hookAllowed && this.asks(options.permissionMode ?? 'default', step)) {
          const answer = await abortable(
            Promise.resolve(
              options.canUseTool?.(step.tool, input, {
                signal: new AbortController().signal,
                toolUseID: id,
                ...(step.agent ? { agentID: step.agent } : {}),
                requestId: crypto.randomUUID(),
              }),
            ),
          );
          if (!answer || answer.behavior === 'deny') {
            await deny(answer?.message ?? 'denied');
            continue;
          }
          input = answer.updatedInput ?? input;
        }
        if (step.hold) await abortable(step.hold);
        this.ran.push({ tool: step.tool, input });
        if (step.fails) {
          await hooks(
            'PostToolUseFailure',
            { tool_name: step.tool, tool_input: input, tool_use_id: id, error: step.fails },
            id,
          );
          await result(step.fails, true);
        } else {
          await hooks(
            'PostToolUse',
            { tool_name: step.tool, tool_input: input, tool_use_id: id, tool_response: step.output ?? 'ok' },
            id,
          );
          await result(step.output ?? 'ok', false);
        }
      }
    }
    yield* results.splice(0);
    yield* foldIn();
    yield sdk({
      type: 'result',
      subtype: 'success',
      is_error: false,
      total_cost_usd: cost.usd,
      usage: { input_tokens: cost.tokens, output_tokens: 0 },
      permission_denials: denials,
      session_id: sessionId,
      user_message_uuid: read.at(-1),
      user_message_uuids: [...read],
    });
    // A Steer that came after the turn's last step is answered as the next turn, until the input ends.
    while (true) {
      const steer = inbox.shift();
      if (steer) {
        this.steers.push(steer.text);
        await write('user', steer.text);
        yield await assistant([{ type: 'text', text: 'Done.' }], {
          user_message_uuid: steer.uuid,
          user_message_uuids: [steer.uuid],
        });
        yield sdk({
          type: 'result',
          subtype: 'success',
          is_error: false,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          permission_denials: [],
          session_id: sessionId,
          user_message_uuid: steer.uuid,
          user_message_uuids: [steer.uuid],
        });
        continue;
      }
      if (inputEnded) return;
      await abortable(
        new Promise<void>((resolve) => {
          heard = resolve;
        }),
      );
    }
  }

  /**
   * `Bash(<prefix>:*)`, `Skill(<name>)`, tool names and a trailing `*` on a tool name, as Claude Code reads deny rules.
   * A plugin's skill answers to its own name too, as Claude Code keeps it as an alias of `<plugin>:<name>`.
   */
  private disallowed(rules: string[], tool: string, input: Record<string, unknown>): boolean {
    return rules.some((rule) => {
      const skill = /^Skill\((.+)\)$/.exec(rule);
      if (skill) {
        const name = String(input.skill ?? '');
        return tool === 'Skill' && (name === skill[1] || name.slice(name.lastIndexOf(':') + 1) === skill[1]);
      }
      const bash = /^Bash\((.+):\*\)$/.exec(rule);
      if (bash)
        return (
          tool === 'Bash' &&
          String(input.command ?? '')
            .trim()
            .startsWith(bash[1] ?? '')
        );
      return rule.endsWith('*') && !rule.startsWith('Bash(') ? tool.startsWith(rule.slice(0, -1)) : rule === tool;
    });
  }

  private asks(mode: string, step: { tool: string; classifierAsks?: boolean }): boolean {
    if (step.tool === 'AskUserQuestion' || step.tool === 'ExitPlanMode') return true;
    if (READS.has(step.tool)) return false;
    // Plan mode sends every write and command to the callback.
    if (mode === 'default' || mode === 'plan') return true;
    if (mode === 'acceptEdits') return !EDITS.has(step.tool);
    if (mode === 'auto') return step.classifierAsks === true;
    return false;
  }
}
