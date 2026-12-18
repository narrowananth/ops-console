// Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff): Copyright (c) 2025 Luis Pater; 2025.9-present
// Router-For.ME. internal/translator/codex/claude, as its xAI executor sends it: Anthropic Messages requests in, OpenAI
// Responses requests out, and the streamed Responses answer back as Anthropic's.

import { createHash } from 'node:crypto';
import { type AnthropicEvent, arr, isRecord, type Json, num, parseJson, rec, str } from './anthropic';
import {
  type AnthropicUsage,
  alignToolResults,
  blockDelta,
  blockStart,
  canonical,
  documentText,
  isAttribution,
  levelOfBudget,
  normalizeSchema,
  toolId,
} from './openai-chat';

/** The Responses API's longest tool name and call id. */
const NAME_LIMIT = 64;
const UNSUPPORTED_DOCUMENT = '[Unsupported document content]';

/** A call id as the Responses API takes one: a long one keeps its start and a hash of the whole. */
function callId(id: string): string {
  if (id.length <= NAME_LIMIT) return id;
  const suffix = `_${createHash('sha256').update(id).digest('hex').slice(0, 16)}`;
  return id.slice(0, NAME_LIMIT - suffix.length) + suffix;
}

/** One tool name within the limit; an MCP tool keeps `mcp__` and its own name. */
function shortName(name: string): string {
  if (name.length <= NAME_LIMIT) return name;
  if (name.startsWith('mcp__')) {
    const at = name.lastIndexOf('__');
    if (at > 0) return `mcp__${name.slice(at + 2)}`.slice(0, NAME_LIMIT);
  }
  return name.slice(0, NAME_LIMIT);
}

/** Each declared tool name's short name, unique within the request. */
export function shortNames(request: Json): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const tool of arr(request.tools)) {
    const name = str(rec(tool).name);
    if (name === '' || map.has(name)) continue;
    let short = shortName(name);
    for (let n = 1; used.has(short); n++) {
      const suffix = `_${n}`;
      short = shortName(name).slice(0, NAME_LIMIT - suffix.length) + suffix;
    }
    used.add(short);
    map.set(name, short);
  }
  return map;
}

/** An Anthropic image source as an `input_image` part, if it has bytes or an address. */
function imagePart(source: Json): Json | null {
  const data = str(source.data);
  if (data !== '')
    return {
      type: 'input_image',
      image_url: `data:${str(source.media_type) || 'application/octet-stream'};base64,${data}`,
    };
  if (source.type === 'url' && /^https?:\/\//i.test(str(source.url)))
    return { type: 'input_image', image_url: str(source.url) };
  return null;
}

/** An inline PDF or a PDF's address as an `input_file` part. */
function filePart(part: Json): Json | null {
  const source = rec(part.source);
  const filename = (str(part.filename) || str(part.title)).trim();
  if (source.type === 'base64') {
    const media = str(source.media_type).trim();
    if (media.toLowerCase() !== 'application/pdf' || str(source.data) === '') return null;
    return {
      type: 'input_file',
      file_data: `data:${media};base64,${str(source.data)}`,
      filename: filename || 'document.pdf',
    };
  }
  if (source.type === 'url' && /^https?:\/\//i.test(str(source.url))) {
    return { type: 'input_file', file_url: str(source.url), ...(filename ? { filename } : {}) };
  }
  return null;
}

/** A `document` block as Responses parts: its text, its own blocks, or the file. */
function documentParts(part: Json, text: (value: string) => Json): Json[] {
  const plain = documentText(part);
  if (plain !== null) return [text(plain)];
  const source = rec(part.source);
  if (source.type === 'content') {
    return arr(source.content).flatMap((one) => {
      const block = rec(one);
      if (block.type === 'text') return [text(str(block.text))];
      if (block.type === 'image') return [imagePart(rec(block.source))].filter((it): it is Json => it !== null);
      return [];
    });
  }
  const file = filePart(part);
  return file ? [file] : [];
}

/** A tool result's content as a `function_call_output`'s output: its text, or its parts when it holds media. */
function toolOutput(content: unknown): unknown {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  const items = Array.isArray(content) ? content : isRecord(content) ? [content] : null;
  if (items === null) return JSON.stringify(content);
  const text = (value: string): Json => ({ type: 'input_text', text: value });
  const parts: Json[] = [];
  let rich = false;
  for (const item of items) {
    const block = rec(item);
    if (block.type === 'text') {
      parts.push(text(str(block.text)));
      rich = true;
    } else if (block.type === 'image') {
      const image = imagePart(rec(block.source));
      if (image) parts.push(image);
      rich = true;
    } else if (block.type === 'document') {
      const converted = documentParts(block, text);
      parts.push(...(converted.length > 0 ? converted : [text(UNSUPPORTED_DOCUMENT)]));
      rich = true;
    }
  }
  return rich ? parts : JSON.stringify(content);
}

/** What one model takes beyond the request: its reasoning efforts (none: no reasoning setting) and output ceiling. */
export type ResponsesModel = { efforts: readonly string[]; maxOutput: number };

/** The run's effort as one the model takes: the nearest of its levels, `null` when it takes none. */
export function effortFor(wanted: string, levels: readonly string[]): string | null {
  if (levels.length === 0) return null;
  if (levels.includes(wanted)) return wanted;
  const order = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const at = wanted === 'auto' ? order.indexOf('medium') : order.indexOf(wanted);
  if (at < 0) return levels.includes('medium') ? 'medium' : (levels[0] ?? null);
  const ranked = levels
    .filter((level) => order.includes(level))
    .sort(
      (a, b) =>
        Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at) || order.indexOf(b) - order.indexOf(a),
    );
  return ranked[0] ?? null;
}

/**
 * An Anthropic Messages request as a streamed OpenAI Responses request for `model`, as CLIProxy's Codex translator
 * builds one for xAI: the system prompt as a developer message, tool calls and results as their own input items, the
 * run's thinking as `reasoning.effort`, nothing stored. Thinking blocks of earlier turns stay behind: their reasoning is
 * not replayed.
 */
export function toResponses(request: Json, model: string, spec: ResponsesModel, session: string | null): Json {
  const names = shortNames(request);
  const nameOf = (name: string) => names.get(name) ?? shortName(name);
  const out: Json = { model, instructions: '', input: [] };
  if (request.max_tokens !== undefined) out.max_output_tokens = Math.min(num(request.max_tokens), spec.maxOutput);
  const input: Json[] = [];

  const systemTexts =
    typeof request.system === 'string'
      ? [request.system]
      : arr(request.system).flatMap((one) => (rec(one).type === 'text' ? [str(rec(one).text)] : []));
  const system = systemTexts.filter((text) => text !== '' && !isAttribution(text));
  if (system.length > 0) {
    input.push({ type: 'message', role: 'developer', content: system.map((text) => ({ type: 'input_text', text })) });
  }

  let pending: string[] = [];
  let reminders: Json[] = [];
  const flushReminders = () => {
    input.push(...reminders);
    reminders = [];
  };
  for (const one of arr(request.messages)) {
    const message = rec(one);
    const role = str(message.role);
    if (role === 'system') {
      // A system message mid-conversation reads as a reminder from the user, after the tool results it follows.
      const texts =
        typeof message.content === 'string'
          ? [message.content]
          : arr(message.content).flatMap((block) => (rec(block).type === 'text' ? [str(rec(block).text)] : []));
      const text = texts.filter((part) => part !== '' && !isAttribution(part)).join('\n');
      if (text.trim() !== '') {
        const reminder = {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
        };
        if (pending.length > 0) reminders.push(reminder);
        else input.push(reminder);
      }
      continue;
    }
    let blocks = message.content;
    if (role === 'user' && pending.length > 0 && Array.isArray(blocks)) blocks = alignToolResults(blocks, pending);
    pending = [];
    const textType = role === 'assistant' ? 'output_text' : 'input_text';
    const text = (value: string): Json => ({ type: textType, text: value });
    let parts: Json[] = [];
    const flush = () => {
      if (parts.length > 0) input.push({ type: 'message', role, content: parts });
      parts = [];
    };
    if (typeof blocks === 'string') {
      parts.push(text(blocks));
      flush();
      flushReminders();
      continue;
    }
    for (const raw of arr(blocks)) {
      const part = rec(raw);
      switch (part.type) {
        case 'text':
          flushReminders();
          parts.push(text(str(part.text)));
          break;
        case 'image': {
          flushReminders();
          const image = imagePart(rec(part.source));
          if (image) parts.push(image);
          break;
        }
        case 'document':
        case 'container_upload':
          flushReminders();
          parts.push(
            ...(part.type === 'document'
              ? documentParts(part, text)
              : [filePart(part)].filter((it): it is Json => it !== null)),
          );
          break;
        case 'tool_use': {
          // A tool call is taken from the assistant only.
          if (role !== 'assistant') break;
          flush();
          const id = str(part.id);
          if (id !== '') pending.push(id);
          const args = part.input === undefined ? '{}' : JSON.stringify(part.input);
          input.push({ type: 'function_call', call_id: callId(id), name: nameOf(str(part.name)), arguments: args });
          break;
        }
        case 'tool_result':
          flush();
          input.push({
            type: 'function_call_output',
            call_id: callId(str(part.tool_use_id)),
            output: toolOutput(part.content),
          });
          break;
      }
    }
    flush();
    flushReminders();
  }
  flushReminders();
  out.input = input;

  // Server tools (web search and the like) are Anthropic's to run: only the functions go.
  const tools = arr(request.tools).flatMap((raw) => {
    const tool = rec(raw);
    if (tool.input_schema === undefined && typeof tool.type === 'string' && tool.type !== 'custom') return [];
    const schema = tool.input_schema;
    return [
      {
        type: 'function',
        name: nameOf(str(tool.name)),
        description: str(tool.description),
        parameters:
          schema === undefined || schema === null ? { type: 'object', properties: {} } : normalizeSchema(schema),
        strict: false,
      },
    ];
  });
  if (tools.length > 0) {
    out.tools = tools;
    const choice = request.tool_choice;
    const type = typeof choice === 'string' ? choice : str(rec(choice).type);
    const forced = str(rec(choice).name);
    out.tool_choice =
      type === 'any'
        ? 'required'
        : type === 'none'
          ? 'none'
          : type === 'tool' && forced !== ''
            ? { type: 'function', name: nameOf(forced) }
            : 'auto';
  }
  out.parallel_tool_calls = rec(request.tool_choice).disable_parallel_tool_use !== true;

  // Thinking: Claude's budget or effort as the Responses reasoning effort, medium when the request names none.
  const effort = str(rec(request.output_config).effort).trim().toLowerCase();
  let wanted = 'medium';
  const thinking = request.thinking;
  if (isRecord(thinking)) {
    if (thinking.type === 'enabled' && thinking.budget_tokens !== undefined)
      wanted = levelOfBudget(num(thinking.budget_tokens)) ?? wanted;
    else if (thinking.type === 'adaptive' || thinking.type === 'auto') wanted = effort || 'xhigh';
    else if (thinking.type === 'disabled') wanted = 'none';
  } else if (effort !== '') wanted = effort;
  const level = effortFor(wanted, spec.efforts);
  if (level !== null) out.reasoning = { effort: level };
  out.stream = true;
  out.store = false;
  if (session !== null) out.prompt_cache_key = session;
  return out;
}

/** Responses usage as Anthropic's: cached and cache-written tokens are counted apart from the input. */
export function responsesUsage(usage: unknown): AnthropicUsage {
  const read = rec(usage);
  const details = rec(read.input_tokens_details);
  const cached = num(details.cached_tokens);
  const written = num(details.cache_write_tokens) || num(details.cache_creation_tokens);
  return {
    input_tokens: Math.max(0, num(read.input_tokens) - cached - written),
    output_tokens: num(read.output_tokens),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: written,
  };
}

/** A Responses stop reason as Anthropic's; any call made ends the turn as `tool_use`. */
function stopReason(response: Json, called: boolean): string {
  if (called) return 'tool_use';
  const reason = str(response.stop_reason) || str(rec(response.incomplete_details).reason);
  if (reason === 'max_tokens' || reason === 'max_output_tokens') return 'max_tokens';
  if (reason === 'content_filter') return 'refusal';
  if (reason === 'refusal' || reason === 'stop_sequence' || reason === 'pause_turn') return reason;
  return 'end_turn';
}

type Call = { id: string; name: string; args: string; block: number | null };

/**
 * Translates a streamed Responses answer into Anthropic's streamed Messages events, as the events arrive. Reasoning
 * summaries become thinking, output text becomes text, each function call a tool use whose arguments go out whole when
 * the call is done.
 */
export class ResponsesToAnthropic {
  private readonly names = new Map<string, string>();
  private model: string;
  private id = '';
  private started = false;
  private stopped = false;
  private next = 0;
  private text: number | null = null;
  private thinking: number | null = null;
  private thought = false;
  private streamedText = false;
  private called = false;
  private readonly calls = new Map<string, Call>();

  /** `request` is Claude Code's, for the tool names it declared; `model` names the answer until the provider does. */
  constructor(request: Json, model: string) {
    this.model = model;
    for (const [name, short] of shortNames(request)) this.names.set(short, name);
    for (const tool of arr(request.tools)) {
      const name = str(rec(tool).name);
      if (name !== '' && !this.names.has(canonical(name))) this.names.set(canonical(name), name);
    }
  }

  /** One event's `data:`; returns the Anthropic events to send now. */
  push(data: string): AnthropicEvent[] {
    const event = parseJson(data);
    if (!isRecord(event)) return [];
    const out: AnthropicEvent[] = [];
    const type = str(event.type);
    if (type === 'error' || type === 'response.failed') {
      const error = rec(event.error ?? rec(event.response).error);
      out.push({
        event: 'error',
        data: {
          type: 'error',
          error: { type: str(error.type) || 'api_error', message: str(error.message) || 'xAI failed the request' },
        },
      });
      this.stopped = true;
      return out;
    }
    if (type === 'response.created' || type === 'response.in_progress') {
      const response = rec(event.response);
      this.id ||= str(response.id);
      if (str(response.model) !== '') this.model = str(response.model);
      this.start(out);
      return out;
    }
    this.start(out);
    const item = rec(event.item);
    switch (type) {
      case 'response.output_item.added':
        if (item.type === 'message') {
          this.closeThinking(out);
          this.closeText(out);
          this.streamedText = false;
        } else if (item.type === 'function_call') {
          this.closeThinking(out);
          this.closeText(out);
          this.callOf(event, item);
        } else if (item.type === 'reasoning') {
          this.closeText(out);
          this.closeThinking(out);
          this.thought = false;
        }
        break;
      case 'response.reasoning_summary_part.added':
        this.closeText(out);
        if (this.thinking !== null) this.thinkingDelta('\n\n', out);
        break;
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        this.closeText(out);
        this.thinkingDelta(str(event.delta), out);
        this.thought = true;
        break;
      case 'response.content_part.added':
        this.closeThinking(out);
        break;
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        if (str(event.delta) !== '') this.streamedText = true;
        this.textDelta(str(event.delta), out);
        break;
      case 'response.content_part.done':
        this.closeText(out);
        break;
      case 'response.function_call_arguments.delta': {
        const call = this.callOf(event, {});
        call.args += str(event.delta);
        break;
      }
      case 'response.function_call_arguments.done': {
        const call = this.callOf(event, {});
        if (typeof event.arguments === 'string') call.args = event.arguments;
        break;
      }
      case 'response.output_item.done':
        if (item.type === 'message') {
          if (!this.streamedText) {
            const whole = arr(item.content)
              .map((part) =>
                rec(part).type === 'refusal' ? str(rec(part).refusal) || str(rec(part).text) : str(rec(part).text),
              )
              .join('');
            this.textDelta(whole, out);
          }
          this.closeText(out);
          this.streamedText = false;
        } else if (item.type === 'function_call') {
          const call = this.callOf(event, item);
          if (typeof item.arguments === 'string' && item.arguments !== '') call.args = item.arguments;
          this.endCall(call, out);
        } else if (item.type === 'reasoning') {
          if (!this.thought) {
            const said = [...arr(item.summary), ...arr(item.content)]
              .map((part) => str(rec(part).text))
              .filter((text) => text !== '')
              .join('\n\n');
            this.thinkingDelta(said, out);
          }
          this.closeThinking(out);
          this.thought = false;
        }
        break;
      case 'response.completed':
      case 'response.incomplete':
        this.finish(rec(event.response), out);
        break;
    }
    return out;
  }

  /** The stream ended: whatever is still open closes, and the answer stops. */
  end(): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (!this.started || this.stopped) return out;
    this.finish({}, out);
    return out;
  }

  private start(out: AnthropicEvent[]): void {
    if (this.started) return;
    this.started = true;
    out.push({
      event: 'message_start',
      data: {
        type: 'message_start',
        message: {
          id: this.id || `msg_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model: this.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      },
    });
  }

  private finish(response: Json, out: AnthropicEvent[]): void {
    if (this.stopped) return;
    this.closeThinking(out);
    this.closeText(out);
    for (const call of this.calls.values()) this.endCall(call, out);
    const counted = responsesUsage(response.usage);
    const usage: Json = { input_tokens: counted.input_tokens, output_tokens: counted.output_tokens };
    if (counted.cache_read_input_tokens > 0) usage.cache_read_input_tokens = counted.cache_read_input_tokens;
    if (counted.cache_creation_input_tokens > 0)
      usage.cache_creation_input_tokens = counted.cache_creation_input_tokens;
    out.push(
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: stopReason(response, this.called), stop_sequence: null },
          usage,
        },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    );
    this.stopped = true;
  }

  /** The call an event is about, by its item id or output index, made on first sight. */
  private callOf(event: Json, item: Json): Call {
    const key = str(event.item_id) || str(item.id) || `at:${num(event.output_index)}`;
    let call = this.calls.get(key);
    if (!call) {
      // An item first seen by its id may have been recorded by its output index.
      const byIndex = this.calls.get(`at:${num(event.output_index)}`);
      call = byIndex ?? { id: '', name: '', args: '', block: null };
      if (byIndex) this.calls.delete(`at:${num(event.output_index)}`);
      this.calls.set(key, call);
    }
    if (str(item.call_id) !== '') call.id ||= str(item.call_id);
    const name = str(item.name);
    if (name !== '' && call.name === '') call.name = this.names.get(name) ?? this.names.get(canonical(name)) ?? name;
    return call;
  }

  /** Opens the call's block if it has none, sends its whole arguments and closes it; a closed call is left alone. */
  private endCall(call: Call, out: AnthropicEvent[]): void {
    if (call.block === -1) return;
    if (call.name === '' && call.id === '' && call.args === '') return;
    const block = this.next++;
    out.push(
      blockStart(block, { type: 'tool_use', id: toolId(call.id), name: call.name || `tool_${block}`, input: {} }),
    );
    if (call.args !== '') out.push(blockDelta(block, { type: 'input_json_delta', partial_json: call.args }));
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index: block } });
    call.block = -1;
    this.called = true;
  }

  private thinkingDelta(text: string, out: AnthropicEvent[]): void {
    if (text === '') return;
    // Anthropic refuses a thinking block of whitespace: whitespace only extends an open one.
    if (this.thinking === null && text.trim() === '') return;
    this.closeText(out);
    if (this.thinking === null) {
      this.thinking = this.next++;
      out.push(blockStart(this.thinking, { type: 'thinking', thinking: '' }));
    }
    out.push(blockDelta(this.thinking, { type: 'thinking_delta', thinking: text }));
  }

  private textDelta(text: string, out: AnthropicEvent[]): void {
    if (text === '') return;
    if (this.text === null) {
      this.closeThinking(out);
      this.text = this.next++;
      out.push(blockStart(this.text, { type: 'text', text: '' }));
    }
    out.push(blockDelta(this.text, { type: 'text_delta', text }));
  }

  private closeThinking(out: AnthropicEvent[]): void {
    if (this.thinking === null) return;
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index: this.thinking } });
    this.thinking = null;
  }

  private closeText(out: AnthropicEvent[]): void {
    if (this.text === null) return;
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index: this.text } });
    this.text = null;
  }
}
