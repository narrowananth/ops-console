import { randomBytes } from 'node:crypto';
import { type AnthropicEvent, arr, isRecord, type Json, num, parseJson, rec, str } from './anthropic';

/**
 * The Console relay's Responses door (docs/specs/relay-shared-accounts.md): Codex speaks OpenAI's Responses API, and for
 * an account that is not ChatGPT's the relay turns its request into Anthropic's Messages API, its own shape, sends it on
 * the agent's route, and turns the answer back into Responses events as they arrive.
 */

/** Claude's thinking budget for each Responses reasoning effort. */
const BUDGETS: Record<string, number> = { minimal: 1_024, low: 4_096, medium: 10_000, high: 24_000, xhigh: 32_000 };
/** The output ceiling a request with none asks for. */
const DEFAULT_MAX_TOKENS = 32_000;

/** What a tool Codex declares as something other than a function was, so its call goes back in its own shape. */
export type ToolShapes = Map<string, 'custom' | 'local_shell'>;

/** Output text of a Responses content list, or the string itself. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .map((part) => str(rec(part).text))
    .filter((text) => text !== '')
    .join('\n');
}

/** A Responses content part as Anthropic blocks: its text, or an image from a data address or a URL. */
function blocksOf(content: unknown): Json[] {
  if (typeof content === 'string') return content === '' ? [] : [{ type: 'text', text: content }];
  return arr(content).flatMap((raw): Json[] => {
    const part = rec(raw);
    const text = str(part.text);
    if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text')
      return text === '' ? [] : [{ type: 'text', text }];
    if (part.type === 'input_image') {
      const url = str(part.image_url);
      const data = /^data:([^;]+);base64,(.*)$/s.exec(url);
      if (data) return [{ type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } }];
      if (/^https?:\/\//i.test(url)) return [{ type: 'image', source: { type: 'url', url } }];
    }
    return [];
  });
}

/** A tool result's content: text, or text and images. */
function resultContent(output: unknown): unknown {
  if (typeof output === 'string') return output;
  const blocks = blocksOf(output);
  return blocks.length > 0 ? blocks : JSON.stringify(output ?? '');
}

/**
 * A Responses request as an Anthropic Messages request: `instructions` and developer and system messages as the system
 * prompt, user and assistant messages as turns, each function, custom or shell call as a tool use and its output as a
 * tool result, the reasoning effort as a thinking budget. Reasoning items stay behind: Anthropic signs only its own.
 */
export function responsesToMessages(request: Json, model: string): { request: Json; shapes: ToolShapes } {
  const system: string[] = [];
  if (str(request.instructions) !== '') system.push(str(request.instructions));
  const messages: { role: 'user' | 'assistant'; content: Json[] }[] = [];
  const add = (role: 'user' | 'assistant', blocks: Json[]) => {
    if (blocks.length === 0) return;
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  const shapes: ToolShapes = new Map();
  for (const raw of arr(request.tools)) {
    const tool = rec(raw);
    if (tool.type === 'custom') shapes.set(str(tool.name), 'custom');
    if (tool.type === 'local_shell') shapes.set('local_shell', 'local_shell');
  }
  const input =
    typeof request.input === 'string'
      ? [{ type: 'message', role: 'user', content: request.input }]
      : arr(request.input);
  for (const raw of input) {
    const item = rec(raw);
    const type = str(item.type) || (item.role !== undefined ? 'message' : '');
    switch (type) {
      case 'message': {
        const role = str(item.role);
        if (role === 'developer' || role === 'system') {
          const text = textOf(item.content);
          if (text !== '') system.push(text);
        } else add(role === 'assistant' ? 'assistant' : 'user', blocksOf(item.content));
        break;
      }
      case 'function_call':
        add('assistant', [
          {
            type: 'tool_use',
            id: str(item.call_id),
            name: str(item.name),
            input: rec(parseJson(str(item.arguments) || '{}')),
          },
        ]);
        break;
      case 'custom_tool_call':
        add('assistant', [
          { type: 'tool_use', id: str(item.call_id), name: str(item.name), input: { input: str(item.input) } },
        ]);
        break;
      case 'local_shell_call':
        add('assistant', [
          {
            type: 'tool_use',
            id: str(item.call_id) || str(item.id),
            name: 'local_shell',
            input: { command: arr(rec(item.action).command).map(String) },
          },
        ]);
        break;
      case 'function_call_output':
      case 'custom_tool_call_output':
      case 'local_shell_call_output':
        add('user', [{ type: 'tool_result', tool_use_id: str(item.call_id), content: resultContent(item.output) }]);
        break;
      default:
        // Reasoning, web searches and the like are the provider's own state.
        break;
    }
  }
  // Anthropic opens a conversation with the user.
  if (messages[0]?.role === 'assistant')
    messages.unshift({ role: 'user', content: [{ type: 'text', text: '(continued)' }] });

  const tools = arr(request.tools).flatMap((raw): Json[] => {
    const tool = rec(raw);
    if (tool.type === 'function') {
      return [
        {
          name: str(tool.name),
          description: str(tool.description),
          input_schema: isRecord(tool.parameters) ? tool.parameters : { type: 'object', properties: {} },
        },
      ];
    }
    if (tool.type === 'custom') {
      const format = rec(tool.format);
      const grammar = str(format.definition);
      return [
        {
          name: str(tool.name),
          description: str(tool.description),
          input_schema: {
            type: 'object',
            properties: {
              input: {
                type: 'string',
                description:
                  grammar === '' ? 'The tool input, as free text.' : `The tool input, in this grammar:\n${grammar}`,
              },
            },
            required: ['input'],
          },
        },
      ];
    }
    if (tool.type === 'local_shell') {
      return [
        {
          name: 'local_shell',
          description: 'Runs a command on this machine. Give the program and its arguments as a list.',
          input_schema: {
            type: 'object',
            properties: { command: { type: 'array', items: { type: 'string' } } },
            required: ['command'],
          },
        },
      ];
    }
    return [];
  });

  const effort = str(rec(request.reasoning).effort);
  const budget = BUDGETS[effort];
  const maxTokens = Math.max(num(request.max_output_tokens) || DEFAULT_MAX_TOKENS, (budget ?? 0) + 4_096);
  const out: Json = { model, max_tokens: maxTokens, stream: true, messages };
  if (system.length > 0) out.system = system.join('\n\n');
  if (tools.length > 0) {
    out.tools = tools;
    const choice = request.tool_choice;
    const forced = str(rec(choice).name);
    out.tool_choice =
      choice === 'required'
        ? { type: 'any' }
        : choice === 'none'
          ? { type: 'none' }
          : forced !== ''
            ? { type: 'tool', name: forced }
            : { type: 'auto', ...(request.parallel_tool_calls === false ? { disable_parallel_tool_use: true } : {}) };
  }
  if (budget !== undefined) out.thinking = { type: 'enabled', budget_tokens: budget };
  return { request: out, shapes };
}

/** One Responses SSE frame. */
export const responsesFrame = (data: Json): string => `event: ${str(data.type)}\ndata: ${JSON.stringify(data)}\n\n`;

type Open =
  | { kind: 'text'; index: number; id: string; text: string }
  | { kind: 'reasoning'; index: number; id: string; text: string }
  | { kind: 'call'; index: number; id: string; callId: string; name: string; args: string };

/**
 * Anthropic's streamed Messages events as Responses events, as they arrive: text as a message item, thinking as a
 * reasoning summary, each tool use as the call Codex declared (a function, custom or shell call), then
 * `response.completed` with the usage.
 */
export class MessagesToResponses {
  private readonly id = `resp_${randomBytes(12).toString('hex')}`;
  private model: string;
  private sequence = 0;
  private started = false;
  private done = false;
  private readonly open = new Map<number, Open>();
  private readonly output: Json[] = [];
  private usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

  constructor(
    model: string,
    private readonly shapes: ToolShapes,
  ) {
    this.model = model;
  }

  private event(type: string, fields: Json): Json {
    return { type, sequence_number: this.sequence++, ...fields };
  }

  private response(status: string, extra: Json = {}): Json {
    return {
      id: this.id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: this.model,
      status,
      output: status === 'in_progress' ? [] : this.output,
      ...extra,
    };
  }

  private start(out: Json[]): void {
    if (this.started) return;
    this.started = true;
    out.push(this.event('response.created', { response: this.response('in_progress') }));
    out.push(this.event('response.in_progress', { response: this.response('in_progress') }));
  }

  /** One Anthropic event; returns the Responses events to send now. */
  push(event: AnthropicEvent): Json[] {
    const out: Json[] = [];
    const data = event.data;
    if (data.type === 'error') {
      this.fail(str(rec(data.error).type) || 'api_error', str(rec(data.error).message) || 'the provider failed', out);
      return out;
    }
    this.start(out);
    const index = num(data.index);
    switch (data.type) {
      case 'message_start': {
        const message = rec(data.message);
        if (str(message.model) !== '') this.model = str(message.model);
        this.count(rec(message.usage));
        break;
      }
      case 'content_block_start': {
        const block = rec(data.content_block);
        const at = this.output.length + this.open.size;
        if (block.type === 'text') {
          const id = `msg_${randomBytes(8).toString('hex')}`;
          this.open.set(index, { kind: 'text', index: at, id, text: '' });
          out.push(
            this.event('response.output_item.added', {
              output_index: at,
              item: { id, type: 'message', role: 'assistant', status: 'in_progress', content: [] },
            }),
            this.event('response.content_part.added', {
              item_id: id,
              output_index: at,
              content_index: 0,
              part: { type: 'output_text', text: '', annotations: [] },
            }),
          );
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          const id = `rs_${randomBytes(8).toString('hex')}`;
          this.open.set(index, { kind: 'reasoning', index: at, id, text: '' });
          out.push(
            this.event('response.output_item.added', {
              output_index: at,
              item: { id, type: 'reasoning', summary: [] },
            }),
            this.event('response.reasoning_summary_part.added', {
              item_id: id,
              output_index: at,
              summary_index: 0,
              part: { type: 'summary_text', text: '' },
            }),
          );
        } else if (block.type === 'tool_use') {
          const id = `fc_${randomBytes(8).toString('hex')}`;
          const call: Open = { kind: 'call', index: at, id, callId: str(block.id), name: str(block.name), args: '' };
          this.open.set(index, call);
          out.push(
            this.event('response.output_item.added', { output_index: at, item: this.callItem(call, 'in_progress') }),
          );
        }
        break;
      }
      case 'content_block_delta': {
        const open = this.open.get(index);
        const delta = rec(data.delta);
        if (open?.kind === 'text' && delta.type === 'text_delta') {
          open.text += str(delta.text);
          out.push(
            this.event('response.output_text.delta', {
              item_id: open.id,
              output_index: open.index,
              content_index: 0,
              delta: str(delta.text),
            }),
          );
        } else if (open?.kind === 'reasoning' && delta.type === 'thinking_delta') {
          open.text += str(delta.thinking);
          out.push(
            this.event('response.reasoning_summary_text.delta', {
              item_id: open.id,
              output_index: open.index,
              summary_index: 0,
              delta: str(delta.thinking),
            }),
          );
        } else if (open?.kind === 'call' && delta.type === 'input_json_delta') {
          open.args += str(delta.partial_json);
          if (this.shapes.get(open.name) === undefined) {
            out.push(
              this.event('response.function_call_arguments.delta', {
                item_id: open.id,
                output_index: open.index,
                delta: str(delta.partial_json),
              }),
            );
          }
        }
        break;
      }
      case 'content_block_stop':
        this.close(index, out);
        break;
      case 'message_delta':
        this.count(rec(data.usage));
        break;
      case 'message_stop':
        this.finish(out);
        break;
    }
    return out;
  }

  /** The stream ended: an answer that never stopped fails, so Codex retries it. */
  end(): Json[] {
    const out: Json[] = [];
    if (!this.done) this.fail('server_error', 'the provider ended its answer early', out);
    return out;
  }

  private count(usage: Json): void {
    if (usage.input_tokens !== undefined) this.usage.input = num(usage.input_tokens);
    if (usage.cache_read_input_tokens !== undefined) this.usage.cacheRead = num(usage.cache_read_input_tokens);
    if (usage.cache_creation_input_tokens !== undefined) this.usage.cacheWrite = num(usage.cache_creation_input_tokens);
    if (usage.output_tokens !== undefined) this.usage.output = num(usage.output_tokens);
  }

  private callItem(call: Extract<Open, { kind: 'call' }>, status: string): Json {
    const shape = this.shapes.get(call.name);
    const input = rec(parseJson(call.args || '{}'));
    if (shape === 'custom') {
      return {
        id: call.id,
        type: 'custom_tool_call',
        status,
        call_id: call.callId,
        name: call.name,
        input: str(input.input),
      };
    }
    if (shape === 'local_shell') {
      return {
        id: call.id,
        type: 'local_shell_call',
        status,
        call_id: call.callId,
        action: { type: 'exec', command: arr(input.command).map(String), env: {} },
      };
    }
    return { id: call.id, type: 'function_call', status, call_id: call.callId, name: call.name, arguments: call.args };
  }

  private close(index: number, out: Json[]): void {
    const open = this.open.get(index);
    if (!open) return;
    this.open.delete(index);
    let item: Json;
    if (open.kind === 'text') {
      const part = { type: 'output_text', text: open.text, annotations: [] };
      out.push(
        this.event('response.output_text.done', {
          item_id: open.id,
          output_index: open.index,
          content_index: 0,
          text: open.text,
        }),
        this.event('response.content_part.done', {
          item_id: open.id,
          output_index: open.index,
          content_index: 0,
          part,
        }),
      );
      item = { id: open.id, type: 'message', role: 'assistant', status: 'completed', content: [part] };
    } else if (open.kind === 'reasoning') {
      const part = { type: 'summary_text', text: open.text };
      out.push(
        this.event('response.reasoning_summary_text.done', {
          item_id: open.id,
          output_index: open.index,
          summary_index: 0,
          text: open.text,
        }),
        this.event('response.reasoning_summary_part.done', {
          item_id: open.id,
          output_index: open.index,
          summary_index: 0,
          part,
        }),
      );
      item = { id: open.id, type: 'reasoning', summary: open.text === '' ? [] : [part] };
    } else {
      if (this.shapes.get(open.name) === undefined) {
        out.push(
          this.event('response.function_call_arguments.done', {
            item_id: open.id,
            output_index: open.index,
            arguments: open.args,
          }),
        );
      }
      item = this.callItem(open, 'completed');
    }
    this.output.push(item);
    out.push(this.event('response.output_item.done', { output_index: open.index, item }));
  }

  private finish(out: Json[]): void {
    if (this.done) return;
    for (const index of [...this.open.keys()]) this.close(index, out);
    const input = this.usage.input + this.usage.cacheRead + this.usage.cacheWrite;
    out.push(
      this.event('response.completed', {
        response: this.response('completed', {
          usage: {
            input_tokens: input,
            input_tokens_details: { cached_tokens: this.usage.cacheRead },
            output_tokens: this.usage.output,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: input + this.usage.output,
          },
        }),
      }),
    );
    this.done = true;
  }

  private fail(code: string, message: string, out: Json[]): void {
    if (this.done) return;
    this.start(out);
    out.push(this.event('response.failed', { response: this.response('failed', { error: { code, message } }) }));
    this.done = true;
  }
}
