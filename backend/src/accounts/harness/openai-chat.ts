// Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff): Copyright (c) 2025 Luis Pater; 2025.9-present
// Router-For.ME. internal/translator/openai/claude and the helpers it uses from internal/translator/common: Anthropic
// Messages requests in, OpenAI-compatible chat completions out, and the streamed chat answer back as Anthropic's.

import { type AnthropicEvent, arr, isRecord, type Json, num, parseJson, rec, str } from './anthropic';

/** How a provider's chat completions differ from OpenAI's own. */
export type ChatOptions = {
  /** Every message's content goes as one string, an image or file as a note: the provider takes text only. */
  textOnly: boolean;
  /** Thinking blocks of earlier turns go back as `reasoning_content`, as a thinking model's provider asks. */
  keepReasoning: boolean;
  /** An assistant turn with tool calls and no thinking carries `reasoning_content: " "`, which thinking models need. */
  reasoningOnToolCalls: boolean;
};

/** Claude Code's billing block in the system prompt: it is for Anthropic only. */
const ATTRIBUTION = 'x-anthropic-billing-header:';
export const isAttribution = (text: string) => text.trimStart().startsWith(ATTRIBUTION);

const IMAGE_PLACEHOLDER = '[Tool returned image content; the images follow in the next user message.]';
const IMAGE_NOTICE = 'Images returned by the preceding tool call(s):';
const DOCUMENT_PLACEHOLDER = '[Tool returned document content; the documents follow in the next user message.]';
const DOCUMENT_NOTICE = 'Documents returned by the preceding tool call(s):';
const MEDIA_PLACEHOLDER = '[Tool returned media content; the attachments follow in the next user message.]';
const MEDIA_NOTICE = 'Media returned by the preceding tool call(s):';
const UNSUPPORTED_DOCUMENT = '[Unsupported document content]';
/** What a text-only provider reads in place of an image or a file. */
const OMITTED = (kind: string) => `[${kind} omitted: this model reads text only]`;

/** Claude's levels for a thinking budget, as CLIProxy maps them (`thinking.ConvertBudgetToLevel`). */
export function levelOfBudget(budget: number): string | null {
  if (budget < -1) return null;
  if (budget === -1) return 'auto';
  if (budget === 0) return 'none';
  if (budget <= 512) return 'minimal';
  if (budget <= 1024) return 'low';
  if (budget <= 8192) return 'medium';
  if (budget <= 24_576) return 'high';
  if (budget <= 32_768) return 'xhigh';
  return 'max';
}

/** The text of a `document` block that carries plain text, if it does. */
export function documentText(part: Json): string | null {
  const source = rec(part.source);
  return source.type === 'text' && typeof source.data === 'string' ? source.data : null;
}

/** One Anthropic content block as OpenAI content parts; none for a block OpenAI has no part for. */
function contentParts(part: Json): Json[] {
  if (part.type === 'document') {
    const text = documentText(part);
    if (text !== null) return [{ type: 'text', text }];
    const source = rec(part.source);
    // A document of content blocks is its blocks, each as its own part.
    if (source.type === 'content') return arr(source.content).flatMap((one) => contentParts(rec(one)));
  }
  const one = contentPart(part);
  return one === null ? [] : [one];
}

function contentPart(part: Json): Json | null {
  switch (part.type) {
    case 'text': {
      const text = str(part.text);
      return text.trim() === '' || isAttribution(text) ? null : { type: 'text', text };
    }
    case 'image': {
      const source = rec(part.source);
      let url = '';
      if (source.type === 'base64' && str(source.data) !== '') {
        url = `data:${str(source.media_type) || 'application/octet-stream'};base64,${str(source.data)}`;
      } else if (source.type === 'url') url = str(source.url);
      url ||= str(part.url);
      return url === '' ? null : { type: 'image_url', image_url: { url } };
    }
    case 'document':
    case 'container_upload': {
      const source = rec(part.source);
      const data = source.type === 'base64' ? str(source.data).trim() : '';
      if (data === '') return null;
      const filename = str(part.filename) || str(part.title);
      const media = str(source.media_type) || 'application/octet-stream';
      return { type: 'file', file: { filename, file_data: `data:${media};base64,${data}` } };
    }
    default:
      return null;
  }
}

/** The tool result as the text of an OpenAI `tool` message, and the media OpenAI cannot put there. */
function toolResultContent(content: unknown): { text: string; media: Json[] } {
  if (content === undefined) return { text: '', media: [] };
  if (typeof content === 'string') return { text: content, media: [] };
  const items = Array.isArray(content) ? content : isRecord(content) ? [content] : null;
  if (items === null) return { text: JSON.stringify(content), media: [] };
  const parts: string[] = [];
  const media: Json[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const block = rec(item);
    if (block.type === 'text') parts.push(str(block.text));
    else if (block.type === 'document') {
      const text = documentText(block);
      const converted = text === null ? contentParts(block) : [];
      if (text !== null) parts.push(text);
      else if (converted.length > 0) media.push(...converted);
      else parts.push(UNSUPPORTED_DOCUMENT);
    } else if (block.type === 'image') {
      const image = contentPart(block);
      if (image) media.push(image);
      else parts.push(JSON.stringify(block));
    } else if (typeof block.text === 'string') parts.push(block.text);
    else parts.push(JSON.stringify(item));
  }
  const text = parts.join('\n\n');
  if (text.trim() === '') {
    if (media.length > 0) return { text: placeholder(media).text, media };
    return { text: JSON.stringify(content), media };
  }
  return { text, media };
}

/** The placeholder a tool message carries for media moved to the next user message, and the notice above them. */
function placeholder(media: readonly Json[]): { text: string; notice: string } {
  const image = media.some((one) => one.type === 'image_url');
  const file = media.some((one) => one.type === 'file');
  if (file && !image) return { text: DOCUMENT_PLACEHOLDER, notice: DOCUMENT_NOTICE };
  if (file && image) return { text: MEDIA_PLACEHOLDER, notice: MEDIA_NOTICE };
  return { text: IMAGE_PLACEHOLDER, notice: IMAGE_NOTICE };
}

/** Orders a user turn's tool results as the assistant's calls were, when each call has exactly one result. */
export function alignToolResults(content: unknown[], ids: readonly string[]): unknown[] {
  const slots: number[] = [];
  const results: Json[] = [];
  content.forEach((part, index) => {
    if (rec(part).type === 'tool_result') {
      slots.push(index);
      results.push(rec(part));
    }
  });
  if (results.length !== ids.length) return content;
  const used = new Set<number>();
  const ordered: Json[] = [];
  for (const id of ids) {
    const found = results.findIndex((one, index) => !used.has(index) && id !== '' && one.tool_use_id === id);
    if (found < 0) return content;
    used.add(found);
    ordered.push(results[found] as Json);
  }
  const out = [...content];
  slots.forEach((slot, index) => {
    out[slot] = ordered[index];
  });
  return out;
}

/** Moves each assistant turn's tool messages right after it, as OpenAI requires, where every call has one. */
function alignToolMessages(messages: Json[]): Json[] {
  const byCall = new Map<string, number[]>();
  messages.forEach((message, index) => {
    if (message.role !== 'tool') return;
    const id = str(message.tool_call_id);
    byCall.set(id, [...(byCall.get(id) ?? []), index]);
  });
  const after = new Map<number, number[]>();
  const moved = new Set<number>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant') return;
    const ids = arr(message.tool_calls).map((call) => str(rec(call).id));
    if (ids.length === 0 || ids.some((id) => id === '')) return;
    const found = ids.map((id) => byCall.get(id) ?? []);
    if (found.some((list) => list.length !== 1 || (list[0] ?? -1) <= index)) return;
    const indices = found.map((list) => list[0] as number).sort((a, b) => a - b);
    if (indices.every((at, offset) => at === index + offset + 1)) return;
    after.set(index, indices);
    for (const at of indices) moved.add(at);
  });
  if (after.size === 0) return messages;
  return messages.flatMap((message, index) =>
    moved.has(index) ? [] : [message, ...(after.get(index) ?? []).map((at) => messages[at] as Json)],
  );
}

const MAP_KEYWORDS = ['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas', 'dependencies'];
const VALUE_KEYWORDS = [
  'items',
  'prefixItems',
  'contains',
  'additionalProperties',
  'propertyNames',
  'unevaluatedProperties',
  'unevaluatedItems',
  'additionalItems',
  'contentSchema',
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
];
/** A Unicode property escape (`\p{L}`), which strict validators refuse in a pattern. */
const UNICODE_PROPERTY = /\\[pP]\{/;

/** A tool's input schema as strict OpenAPI validators take it: every object has `properties`, no `true` subschema. */
export function normalizeSchema(schema: unknown): unknown {
  if (schema === true) return {};
  if (Array.isArray(schema)) return schema.map(normalizeSchema);
  if (!isRecord(schema)) return schema;
  const out: Json = { ...schema };
  if (out.type === 'object' && out.properties === undefined) out.properties = {};
  if (typeof out.pattern === 'string' && UNICODE_PROPERTY.test(out.pattern)) delete out.pattern;
  for (const key of MAP_KEYWORDS) {
    const map = out[key];
    if (!isRecord(map)) continue;
    out[key] = Object.fromEntries(
      Object.entries(map).flatMap(([name, sub]) =>
        key === 'patternProperties' && UNICODE_PROPERTY.test(name) ? [] : [[name, normalizeSchema(sub)]],
      ),
    );
  }
  for (const key of VALUE_KEYWORDS) {
    const value = out[key];
    if (value === undefined) continue;
    // `additionalProperties: true` stays: OpenAI's structured outputs read it.
    if (value === true && key !== 'additionalProperties') out[key] = {};
    else if (typeof value === 'object' && value !== null) out[key] = normalizeSchema(value);
  }
  return out;
}

/** One Anthropic tool as an OpenAI function; none for a server tool (web search and the like) the provider cannot run. */
function functionOf(tool: Json): Json[] {
  if (tool.input_schema === undefined && typeof tool.type === 'string' && tool.type !== 'custom') return [];
  const schema = tool.input_schema;
  return [
    {
      type: 'function',
      function: {
        name: str(tool.name),
        description: str(tool.description),
        parameters:
          schema === undefined || schema === null ? { type: 'object', properties: {} } : normalizeSchema(schema),
      },
    },
  ];
}

/** The text of content parts, a text-only provider's message content. */
function textOf(parts: readonly Json[]): string {
  return parts
    .map((part) => (part.type === 'text' ? str(part.text) : OMITTED(part.type === 'image_url' ? 'An image' : 'A file')))
    .join('\n\n');
}

/** An Anthropic Messages request as an OpenAI chat completions request for `model`, streamed. */
export function toOpenAiChat(request: Json, model: string, options: ChatOptions): Json {
  const out: Json = { model, messages: [] };
  if (request.max_tokens !== undefined) out.max_tokens = num(request.max_tokens);
  if (request.temperature !== undefined) out.temperature = num(request.temperature);
  else if (request.top_p !== undefined) out.top_p = num(request.top_p);
  const stops = arr(request.stop_sequences).map(str);
  if (stops.length > 0) out.stop = stops;
  out.stream = true;
  out.stream_options = { include_usage: true };

  // Thinking: Claude's budget or effort as OpenAI's reasoning effort.
  const effort = str(rec(request.output_config).effort).trim().toLowerCase();
  const thinking = request.thinking;
  if (isRecord(thinking)) {
    if (thinking.type === 'enabled') {
      const level =
        thinking.budget_tokens !== undefined ? levelOfBudget(num(thinking.budget_tokens)) : effort || levelOfBudget(-1);
      if (level) out.reasoning_effort = level;
    } else if (thinking.type === 'adaptive' || thinking.type === 'auto') out.reasoning_effort = effort || 'xhigh';
    else if (thinking.type === 'disabled') out.reasoning_effort = 'none';
  } else if (effort !== '') out.reasoning_effort = effort;

  const content = (parts: Json[]): unknown => (options.textOnly ? textOf(parts) : parts);
  const messages: Json[] = [];
  const system = request.system;
  const systemParts =
    typeof system === 'string'
      ? system === '' || isAttribution(system)
        ? []
        : [{ type: 'text', text: system }]
      : arr(system).flatMap((one) => contentParts(rec(one)));
  if (systemParts.length > 0) messages.push({ role: 'system', content: content(systemParts) });

  let pending: string[] = [];
  let reminders: Json[] = [];
  const toolNames = new Map<string, string>();
  for (const one of arr(request.messages)) {
    const message = rec(one);
    const role = str(message.role);
    let blocks = message.content;
    if (role === 'system') {
      // A system message mid-conversation reads as a reminder from the user, after the tool results it follows.
      const parts =
        typeof blocks === 'string'
          ? [blocks]
          : arr(blocks).flatMap((block) => (rec(block).type === 'text' ? [str(rec(block).text)] : []));
      const text = parts.filter((part) => part !== '' && !isAttribution(part)).join('\n');
      if (text.trim() !== '') {
        const reminder = { role: 'user', content: `<system-reminder>\n${text}\n</system-reminder>` };
        if (pending.length > 0) reminders.push(reminder);
        else messages.push(reminder);
      }
      continue;
    }
    if (typeof blocks === 'string') {
      messages.push({ role, content: blocks });
      continue;
    }
    if (!Array.isArray(blocks)) continue;
    if (role === 'user' && pending.length > 0) blocks = alignToolResults(blocks, pending);
    const followsCalls = pending.length > 0;
    pending = [];
    const items: Json[] = [];
    const reasoning: string[] = [];
    const calls: Json[] = [];
    const results: Json[] = [];
    const relayed: Json[] = [];
    for (const raw of arr(blocks)) {
      const part = rec(raw);
      switch (part.type) {
        case 'thinking':
          // Thinking is taken from the assistant only: a user's would be an injection.
          if (role === 'assistant' && options.keepReasoning && str(part.thinking).trim() !== '') {
            reasoning.push(str(part.thinking));
          }
          break;
        case 'text':
        case 'image':
        case 'document':
        case 'container_upload':
          items.push(...contentParts(part));
          break;
        case 'tool_use': {
          // A tool call is taken from the assistant only.
          if (role !== 'assistant') break;
          const id = str(part.id);
          const name = str(part.name);
          if (id !== '') {
            pending.push(id);
            if (name !== '') toolNames.set(id, name);
          }
          calls.push({
            id,
            type: 'function',
            function: { name, arguments: part.input === undefined ? '{}' : JSON.stringify(part.input) },
          });
          break;
        }
        case 'tool_result': {
          const id = str(part.tool_use_id);
          const result = toolResultContent(part.content);
          const name = toolNames.get(id);
          results.push({ role: 'tool', tool_call_id: id, ...(name ? { name } : {}), content: result.text });
          relayed.push(...result.media);
          break;
        }
      }
    }
    if (followsCalls && results.length === 0 && reminders.length > 0) {
      messages.push(...reminders);
      reminders = [];
    }
    // A tool message must follow the assistant turn that called it: results go before this turn's own content.
    messages.push(...results);
    if (relayed.length > 0) {
      // A tool message carries no image or file: they follow in a user message.
      const relay = [{ type: 'text', text: placeholder(relayed).notice }, ...relayed];
      if (role === 'user' && items.length > 0) items.unshift(...relay);
      else messages.push({ role: 'user', content: content(relay) });
    }
    if (reminders.length > 0) {
      messages.push(...reminders);
      reminders = [];
    }
    if (role === 'assistant') {
      if (items.length === 0 && reasoning.length === 0 && calls.length === 0) continue;
      const turn: Json = { role: 'assistant', content: items.length > 0 ? content(items) : '' };
      if (reasoning.length > 0) turn.reasoning_content = reasoning.join('\n\n');
      else if (calls.length > 0 && options.reasoningOnToolCalls) turn.reasoning_content = ' ';
      if (calls.length > 0) turn.tool_calls = calls;
      messages.push(turn);
    } else if (items.length > 0) messages.push({ role, content: content(items) });
  }
  messages.push(...reminders);
  out.messages = alignToolMessages(messages);

  const tools = arr(request.tools).flatMap((tool) => functionOf(rec(tool)));
  if (tools.length > 0) out.tools = tools;
  const choice = request.tool_choice;
  if (choice !== undefined && choice !== null) {
    const type = typeof choice === 'string' ? choice : str(rec(choice).type);
    const name = str(rec(choice).name);
    out.tool_choice =
      type === 'auto'
        ? 'auto'
        : type === 'any'
          ? 'required'
          : type === 'tool' && name !== ''
            ? { type: 'function', function: { name } }
            : // An unknown choice fails closed: no tool.
              'none';
    if (rec(choice).disable_parallel_tool_use === true) out.parallel_tool_calls = false;
  }
  return out;
}

/** Token usage of one answer, as Anthropic reports it. */
export type AnthropicUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
};

/**
 * OpenAI's usage as Anthropic's: cached and cache-written tokens are counted apart from the input. DeepSeek names its
 * cache hits `prompt_cache_hit_tokens`.
 */
export function usageOf(usage: unknown): AnthropicUsage {
  const read = rec(usage);
  const details = rec(read.prompt_tokens_details);
  const cached = num(details.cached_tokens) || num(read.prompt_cache_hit_tokens);
  const written = num(details.cache_write_tokens) || num(details.cache_creation_tokens);
  return {
    input_tokens: Math.max(0, num(read.prompt_tokens) - cached - written),
    output_tokens: num(read.completion_tokens),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: written,
  };
}

const TOOL_ID = /[^a-zA-Z0-9_-]/g;
let generated = 0;
/** A tool call id as Anthropic takes one. */
export const toolId = (id: string) => id.replace(TOOL_ID, '_') || `toolu_${Date.now()}_${++generated}`;
/** A tool name as Claude Code declared it, whatever case and leading underscores the provider gave back. */
export const canonical = (name: string) => name.trim().replace(/^_+/, '').toLowerCase();

/** Whether a call's arguments are a JSON object; empty arguments are an empty object. */
function validArguments(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return true;
  const parsed = parseJson(trimmed);
  return isRecord(parsed);
}

type Call = { id: string; name: string; args: string; started: boolean };

const FINISH: Record<string, string> = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  content_filter: 'end_turn',
};

/**
 * Translates a streamed chat completions answer into Anthropic's streamed Messages events, as the chunks arrive. A
 * tool call's arguments go out whole when its block closes: Anthropic takes one block at a time, and text or thinking
 * that arrives while a call is open follows it.
 */
export class OpenAiChatToAnthropic {
  private readonly names = new Map<string, string>();
  private id = '';
  private model: string;
  private started = false;
  private stopped = false;
  private deltaSent = false;
  private blocksClosed = false;
  private next = 0;
  private text: number | null = null;
  private thinking: number | null = null;
  private readonly calls = new Map<number, Call>();
  private readonly blockOf = new Map<number, number>();
  private openCall: number | null = null;
  private held: { type: 'text' | 'thinking'; text: string }[] = [];
  private sawCall = false;
  private finish = '';
  private usage: AnthropicUsage = usageOf(null);

  /** `request` is Claude Code's, for the tool names it declared; `model` names the answer until the provider does. */
  constructor(request: Json, model: string) {
    this.model = model;
    for (const tool of arr(request.tools)) {
      const name = str(rec(tool).name);
      if (name !== '') this.names.set(canonical(name), name);
    }
  }

  /** One chunk's `data:`; returns the Anthropic events to send now. */
  push(data: string): AnthropicEvent[] {
    if (data.trim() === '[DONE]') return this.end();
    const chunk = parseJson(data);
    if (!isRecord(chunk)) return [];
    const out: AnthropicEvent[] = [];
    this.id ||= str(chunk.id);
    if (str(chunk.model) !== '') this.model = str(chunk.model);
    const choice = rec(arr(chunk.choices)[0]);
    const delta = choice.delta;
    if (isRecord(delta)) {
      if (!this.started) {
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
        this.started = true;
      }
      for (const text of reasoningTexts(delta)) this.thinkingDelta(text, out);
      const content = delta.content;
      if (typeof content === 'string') this.textDelta(content, out);
      else
        for (const part of arr(content)) {
          if (typeof part === 'string') this.textDelta(part, out);
          else if (rec(part).type === 'thinking' || rec(part).type === 'reasoning')
            this.thinkingDelta(str(rec(part).thinking) || str(rec(part).text), out);
          else this.textDelta(str(rec(part).text), out);
        }
      for (const [position, raw] of arr(delta.tool_calls).entries()) this.callDelta(rec(raw), position, out);
    }
    const reason = str(choice.finish_reason);
    if (reason !== '') {
      if (reason === 'length' || reason === 'content_filter') this.finish = reason;
      else if (this.sawCall) this.finish = this.callsValid() ? 'tool_calls' : 'length';
      else this.finish = reason === 'tool_calls' ? 'stop' : reason;
      this.closeBlocks(out);
    }
    const usage = chunk.usage;
    if (isRecord(usage)) {
      this.usage = usageOf(usage);
      // The trailing usage-only chunk ends the answer; usage that comes with content may not be final.
      if (arr(chunk.choices).length === 0 && this.finish !== '' && !this.deltaSent) {
        this.closeBlocks(out);
        this.messageDelta(out);
        this.messageStop(out);
      }
    }
    return out;
  }

  /** The stream ended (`[DONE]` or its end): whatever is still open closes, and the answer stops. */
  end(): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (!this.started) return out;
    this.closeBlocks(out);
    this.messageDelta(out);
    this.messageStop(out);
    return out;
  }

  private thinkingDelta(text: string, out: AnthropicEvent[]): void {
    if (text === '') return;
    if (this.openCall !== null) {
      const last = this.held.at(-1);
      if (last?.type === 'thinking') last.text += text;
      else if (text.trim() !== '') this.held.push({ type: 'thinking', text });
      return;
    }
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
    if (this.openCall !== null) {
      const last = this.held.at(-1);
      if (last?.type === 'text') last.text += text;
      else this.held.push({ type: 'text', text });
      return;
    }
    if (this.text === null) {
      this.closeThinking(out);
      this.text = this.next++;
      out.push(blockStart(this.text, { type: 'text', text: '' }));
    }
    out.push(blockDelta(this.text, { type: 'text_delta', text }));
  }

  private callDelta(call: Json, position: number, out: AnthropicEvent[]): void {
    const index = typeof call.index === 'number' ? call.index : position;
    let held = this.calls.get(index);
    if (!held) {
      held = { id: '', name: '', args: '', started: false };
      this.calls.set(index, held);
    }
    const id = str(call.id);
    if (id !== '' && !held.started) held.id = id;
    const fn = rec(call.function);
    // A name is taken until its block starts; a later one would not match what was announced.
    if (!held.started && str(fn.name) !== '') held.name = this.names.get(canonical(str(fn.name))) ?? str(fn.name);
    if (typeof fn.arguments === 'string') held.args += fn.arguments;
    if (!held.started && held.name !== '' && held.id !== '' && !this.blocksClosed && this.openCall === null) {
      this.startCall(index, held, out);
    }
  }

  private startCall(index: number, call: Call, out: AnthropicEvent[]): void {
    this.closeThinking(out);
    this.closeText(out);
    const block = this.next++;
    this.blockOf.set(index, block);
    out.push(blockStart(block, { type: 'tool_use', id: toolId(call.id), name: call.name, input: {} }));
    call.started = true;
    this.sawCall = true;
    this.openCall = index;
  }

  /** Sends the call's whole arguments and closes its block; a call that never started starts now, if it has anything. */
  private endCall(index: number, out: AnthropicEvent[]): void {
    const call = this.calls.get(index);
    if (!call) return;
    if (!call.started) {
      if (call.name === '' && call.id === '' && call.args === '') return;
      // Some providers never name the call: a made-up name keeps the call rather than dropping it.
      call.name ||= `tool_${index}`;
      this.startCall(index, call, out);
    }
    const block = this.blockOf.get(index) ?? this.next++;
    if (call.args !== '') out.push(blockDelta(block, { type: 'input_json_delta', partial_json: call.args }));
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index: block } });
    this.blockOf.delete(index);
    this.openCall = null;
  }

  private closeBlocks(out: AnthropicEvent[]): void {
    this.closeThinking(out);
    this.closeText(out);
    if (this.blocksClosed) return;
    if (this.openCall !== null) this.endCall(this.openCall, out);
    for (const index of [...this.calls.keys()].sort((a, b) => a - b)) {
      if (!this.calls.get(index)?.started) this.endCall(index, out);
    }
    this.blocksClosed = true;
    // Text and thinking that came while a call was open follow the calls, each a block of its own.
    for (const one of this.held) {
      const block = this.next++;
      out.push(
        blockStart(block, one.type === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' }),
        blockDelta(
          block,
          one.type === 'text' ? { type: 'text_delta', text: one.text } : { type: 'thinking_delta', thinking: one.text },
        ),
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: block } },
      );
    }
    this.held = [];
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

  private callsValid(): boolean {
    return [...this.calls.values()].every((call) => !call.started || validArguments(call.args));
  }

  private messageDelta(out: AnthropicEvent[]): void {
    if (this.deltaSent) return;
    let reason = this.finish;
    if (reason !== 'length' && reason !== 'content_filter' && this.sawCall)
      reason = this.callsValid() ? 'tool_calls' : 'length';
    const usage: Json = { input_tokens: this.usage.input_tokens, output_tokens: this.usage.output_tokens };
    if (this.usage.cache_read_input_tokens > 0) usage.cache_read_input_tokens = this.usage.cache_read_input_tokens;
    if (this.usage.cache_creation_input_tokens > 0)
      usage.cache_creation_input_tokens = this.usage.cache_creation_input_tokens;
    out.push({
      event: 'message_delta',
      data: {
        type: 'message_delta',
        delta: { stop_reason: FINISH[reason || 'stop'] ?? 'end_turn', stop_sequence: null },
        usage,
      },
    });
    this.deltaSent = true;
  }

  private messageStop(out: AnthropicEvent[]): void {
    if (this.stopped) return;
    out.push({ event: 'message_stop', data: { type: 'message_stop' } });
    this.stopped = true;
  }
}

/** The reasoning a chunk's delta carries, under any of the names providers give it. */
function reasoningTexts(delta: Json): string[] {
  for (const key of ['reasoning_content', 'reasoning', 'reasoning_details']) {
    const value = delta[key];
    const texts = (Array.isArray(value) ? value : [value]).flatMap((one) =>
      typeof one === 'string' ? [one] : isRecord(one) && typeof one.text === 'string' ? [one.text] : [],
    );
    if (texts.some((text) => text !== '')) return texts;
  }
  return [];
}

export const blockStart = (index: number, block: Json): AnthropicEvent => ({
  event: 'content_block_start',
  data: { type: 'content_block_start', index, content_block: block },
});

export const blockDelta = (index: number, delta: Json): AnthropicEvent => ({
  event: 'content_block_delta',
  data: { type: 'content_block_delta', index, delta },
});
