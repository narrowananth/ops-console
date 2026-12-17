// Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff): Copyright (c) 2025 Luis Pater; 2025.9-present
// Router-For.ME. internal/translator/gemini/claude and internal/translator/antigravity/claude, with the helpers of
// internal/translator/common they use: Anthropic Messages requests in, Google's generateContent requests out (the body
// Cloud Code wraps for Gemini and Antigravity), and the streamed generateContent answer back as Anthropic's.

import { randomUUID } from 'node:crypto';
import { type AnthropicEvent, arr, isRecord, type Json, num, rec, str } from './anthropic';
import {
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
import { effortFor } from './openai-responses';

/** What one model takes beyond the request: its thinking levels (none: a budget), budget ceiling and output ceiling. */
export type GoogleModel = { levels: readonly string[]; maxBudget: number; maxOutput: number };

/**
 * How a route's tool names differ from the ones Claude Code declared: Antigravity renames the few that clash with its
 * own agent's tools on the way out and back.
 */
export type ToolNaming = { out(name: string): string; back(name: string): string };
const SAME: ToolNaming = { out: (name) => name, back: (name) => name };

/**
 * The thought signature CLIProxy sends with a replayed call when it holds none: Google's validator accepts it, and a
 * Gemini 3 model refuses a replayed call that carries no signature.
 */
export const BYPASS_SIGNATURE = 'skip_thought_signature_validator';
/** Google's longest function name, and the characters it takes. */
const NAME_LIMIT = 64;
const NOT_NAME = /[^a-zA-Z0-9_.:-]/g;
/** A Claude thinking budget per effort, for a model that takes a budget rather than a level. */
const BUDGETS: Record<string, number> = {
  minimal: 512,
  low: 1024,
  medium: 8192,
  high: 24_576,
  xhigh: 32_768,
  max: 65_536,
  auto: 8192,
};
/** CLIProxy's default safety settings: Claude Code's own prompts trip none of Google's filters. */
const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'BLOCK_NONE' },
];
/** JSON Schema keywords Google's function declarations refuse. */
const DROPPED_KEYWORDS = ['$schema', '$id', '$comment', 'examples', 'deprecated', 'readOnly', 'writeOnly'];

/** A function name as Google takes one: its characters, a letter or underscore first, within the limit. */
function sanitized(name: string): string {
  let out = name.replace(NOT_NAME, '_');
  if (out === '') return '_';
  if (!/^[a-zA-Z_]/.test(out)) out = `_${out.slice(0, NAME_LIMIT - 1)}`;
  if (out.length <= NAME_LIMIT) return out;
  // A long MCP tool keeps `mcp__` and its own name, as the Responses route shortens one.
  const at = out.lastIndexOf('__');
  if (out.startsWith('mcp__') && at > 3) return `mcp__${out.slice(at + 2)}`.slice(0, NAME_LIMIT);
  return out.slice(0, NAME_LIMIT);
}

/** Each declared tool's name as Google gets it, unique within the request. */
export function googleNames(request: Json, naming: ToolNaming = SAME): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const tool of arr(request.tools)) {
    const name = str(rec(tool).name);
    if (name === '' || map.has(name)) continue;
    const base = sanitized(naming.out(name));
    let short = base;
    for (let n = 1; used.has(short); n++) {
      const suffix = `_${n}`;
      short = base.slice(0, NAME_LIMIT - suffix.length) + suffix;
    }
    used.add(short);
    map.set(name, short);
  }
  return map;
}

/** A tool's input schema as Google's `parametersJsonSchema` takes it. */
export function googleSchema(schema: unknown): unknown {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!isRecord(value)) return value;
    const out: Json = {};
    for (const [key, sub] of Object.entries(value)) {
      if (DROPPED_KEYWORDS.includes(key)) continue;
      out[key] = walk(sub);
    }
    if (out.type === 'array' && out.items === undefined) out.items = {};
    return out;
  };
  return walk(normalizeSchema(schema ?? { type: 'object', properties: {} }));
}

/** An Anthropic base64 source as an `inlineData` part, if it has bytes. */
function inline(source: Json): Json | null {
  if (source.type !== 'base64') return null;
  const mimeType = str(source.media_type);
  const data = str(source.data);
  return mimeType === '' || data === '' ? null : { inlineData: { mimeType, data } };
}

/** A `document` block as Google parts: its text, its own blocks, or the inline file. */
function documentParts(part: Json): Json[] {
  const plain = documentText(part);
  if (plain !== null) return plain === '' ? [] : [{ text: plain }];
  const source = rec(part.source);
  if (source.type === 'content') {
    return arr(source.content).flatMap((one) => {
      const block = rec(one);
      if (block.type === 'text' && str(block.text) !== '') return [{ text: str(block.text) }];
      if (block.type === 'image') return [inline(rec(block.source))].filter((it): it is Json => it !== null);
      return [];
    });
  }
  const file = inline(source);
  return file ? [file] : [];
}

/** A tool result's content as a function response's result, with the images it carries apart. */
function toolResult(content: unknown): { result: unknown; images: Json[] } {
  if (content === undefined || content === null) return { result: '', images: [] };
  if (typeof content === 'string') return { result: content, images: [] };
  const items = Array.isArray(content) ? content : isRecord(content) ? [content] : null;
  if (items === null) return { result: JSON.stringify(content), images: [] };
  const texts: string[] = [];
  const images: Json[] = [];
  for (const item of items) {
    const block = rec(item);
    if (block.type === 'text') texts.push(str(block.text));
    else if (block.type === 'image') {
      const image = inline(rec(block.source));
      if (image) images.push(image);
    } else if (block.type === 'document') {
      for (const part of documentParts(block)) {
        if (typeof part.text === 'string') texts.push(part.text);
        else images.push(part);
      }
    }
  }
  return { result: texts.join('\n'), images };
}

/** A system message mid-conversation as the user's reminder, as CLIProxy reads one; `null` when it says nothing. */
function reminder(content: unknown): string | null {
  const texts =
    typeof content === 'string'
      ? [content]
      : arr(content).flatMap((block) => (rec(block).type === 'text' ? [str(rec(block).text)] : []));
  const text = texts.filter((part) => part !== '' && !isAttribution(part)).join('\n');
  return text.trim() === '' ? null : `<system-reminder>\n${text}\n</system-reminder>`;
}

/** A user turn's parts with its function responses first, as Google wants them after the calls. */
const responsesFirst = (parts: Json[]): Json[] => [
  ...parts.filter((part) => part.functionResponse !== undefined),
  ...parts.filter((part) => part.functionResponse === undefined),
];

/** The name a tool call id carries when the call's own turn is gone: `name-123` names `name`. */
function nameFromId(id: string): string {
  const at = id.lastIndexOf('-');
  return at > 0 ? id.slice(0, at) : '';
}

/** Claude's thinking (a budget, adaptive with an effort, or the effort alone) as Google's thinking config. */
function thinkingConfig(request: Json, spec: GoogleModel, maxOutput: number | null): Json | null {
  const effort = str(rec(request.output_config).effort).trim().toLowerCase();
  const thinking = request.thinking;
  let wanted: string | null = null;
  let budget: number | null = null;
  if (isRecord(thinking)) {
    if (thinking.type === 'enabled' && typeof thinking.budget_tokens === 'number') {
      budget = num(thinking.budget_tokens);
      wanted = levelOfBudget(budget);
    } else if (thinking.type === 'adaptive' || thinking.type === 'auto') wanted = effort || 'high';
    else if (thinking.type === 'disabled') return null;
  } else if (effort !== '') wanted = effort;
  if (wanted === null || wanted === 'none') return null;
  if (spec.levels.length > 0) {
    const level = effortFor(wanted, spec.levels);
    return level === null ? null : { thinkingLevel: level, includeThoughts: true };
  }
  if (spec.maxBudget <= 0) return null;
  let thinkingBudget = Math.min(budget ?? BUDGETS[wanted] ?? BUDGETS.medium ?? 8192, spec.maxBudget);
  // A budget must leave the answer room within the output ceiling.
  if (maxOutput !== null) thinkingBudget = Math.min(thinkingBudget, maxOutput - 1);
  return thinkingBudget > 0 ? { thinkingBudget, includeThoughts: true } : null;
}

/**
 * An Anthropic Messages request as Google's generateContent request for a model of `spec`, as CLIProxy's Gemini
 * translator builds one: the system prompt as the system instruction, tool calls and results as function calls and
 * responses (each replayed call with the signature Google's validator accepts), tools as function declarations, and
 * Claude's thinking as the model's thinking level or budget. Earlier turns' thinking stays behind.
 */
export function toGoogleContent(request: Json, spec: GoogleModel, naming: ToolNaming = SAME): Json {
  const names = googleNames(request, naming);
  const nameOf = (name: string) => names.get(name) ?? sanitized(naming.out(name));
  const out: Json = {};

  const systemTexts =
    typeof request.system === 'string'
      ? [request.system]
      : arr(request.system).flatMap((one) => (rec(one).type === 'text' ? [str(rec(one).text)] : []));
  const system = systemTexts.filter((text) => text !== '' && !isAttribution(text));
  if (system.length > 0) out.systemInstruction = { role: 'user', parts: system.map((text) => ({ text })) };

  const contents: Json[] = [];
  const callNames = new Map<string, string>();
  let pending: string[] = [];
  for (const one of arr(request.messages)) {
    const message = rec(one);
    const role = str(message.role);
    if (role === 'system' || role === 'developer') {
      const text = reminder(message.content);
      if (text !== null) contents.push({ role: 'user', parts: [{ text }] });
      continue;
    }
    const preceding = pending;
    pending = [];
    const googleRole = role === 'assistant' ? 'model' : 'user';
    let blocks = message.content;
    if (typeof blocks === 'string') {
      if (blocks !== '') contents.push({ role: googleRole, parts: [{ text: blocks }] });
      continue;
    }
    if (role === 'user' && Array.isArray(blocks)) blocks = alignToolResults(blocks, preceding);
    const parts: Json[] = [];
    for (const raw of arr(blocks)) {
      const part = rec(raw);
      switch (part.type) {
        case 'text':
          if (str(part.text) !== '') parts.push({ text: str(part.text) });
          break;
        case 'tool_use': {
          const id = str(part.id);
          const name = str(part.name);
          if (id !== '' && name !== '') callNames.set(id, name);
          const call: Json = { name: nameOf(name), args: isRecord(part.input) ? part.input : {} };
          if (id !== '') call.id = id;
          parts.push({ thoughtSignature: BYPASS_SIGNATURE, functionCall: call });
          if (role === 'assistant') pending.push(id);
          break;
        }
        case 'tool_result': {
          const id = str(part.tool_use_id);
          if (id === '') break;
          const name = callNames.get(id) || nameFromId(id) || id;
          const { result, images } = toolResult(part.content);
          const response: Json = {
            id,
            name: nameOf(name),
            response: part.is_error === true ? { error: result } : { result },
          };
          if (images.length > 0) response.parts = images;
          parts.push({ functionResponse: response });
          break;
        }
        case 'image':
        case 'container_upload': {
          const image = inline(rec(part.source));
          if (image) parts.push(image);
          break;
        }
        case 'document':
          parts.push(...documentParts(part));
          break;
      }
    }
    if (parts.length > 0)
      contents.push({ role: googleRole, parts: googleRole === 'user' ? responsesFirst(parts) : parts });
  }
  // A trailing model turn whose calls have no answer yet is left out.
  const last = contents.at(-1);
  if (last?.role === 'model' && arr(last.parts).some((part) => rec(part).functionCall !== undefined)) contents.pop();
  // Adjacent user turns merge, the function responses first.
  const merged: Json[] = [];
  for (const content of contents) {
    const previous = merged.at(-1);
    if (previous?.role === 'user' && content.role === 'user') {
      previous.parts = responsesFirst([...(previous.parts as Json[]), ...(content.parts as Json[])]);
    } else merged.push({ ...content, parts: [...(content.parts as Json[])] });
  }
  out.contents = merged;

  // Server tools (web search and the like) are Anthropic's to run: only the functions go.
  let strict = false;
  const declarations = arr(request.tools).flatMap((raw) => {
    const tool = rec(raw);
    if (!isRecord(tool.input_schema)) return [];
    if (tool.strict === true) strict = true;
    const description = str(tool.description);
    return [
      {
        name: nameOf(str(tool.name)),
        ...(description ? { description } : {}),
        parametersJsonSchema: googleSchema(tool.input_schema),
      },
    ];
  });
  if (declarations.length > 0) out.tools = [{ functionDeclarations: declarations }];

  const choice = request.tool_choice;
  const type = typeof choice === 'string' ? choice : str(rec(choice).type);
  const forced = str(rec(choice).name);
  if (type === 'auto') out.toolConfig = { functionCallingConfig: { mode: strict ? 'VALIDATED' : 'AUTO' } };
  else if (type === 'none') out.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
  else if (type === 'any') out.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
  else if (type === 'tool') {
    out.toolConfig = {
      functionCallingConfig: { mode: 'ANY', ...(forced ? { allowedFunctionNames: [nameOf(forced)] } : {}) },
    };
  } else if (strict && declarations.length > 0) out.toolConfig = { functionCallingConfig: { mode: 'VALIDATED' } };

  const generation: Json = {};
  if (typeof request.temperature === 'number') generation.temperature = request.temperature;
  if (typeof request.top_p === 'number') generation.topP = request.top_p;
  if (typeof request.top_k === 'number') generation.topK = request.top_k;
  const maxOutput = typeof request.max_tokens === 'number' ? Math.min(num(request.max_tokens), spec.maxOutput) : null;
  if (maxOutput !== null) generation.maxOutputTokens = maxOutput;
  const stops = arr(request.stop_sequences).filter((one): one is string => typeof one === 'string' && one !== '');
  if (stops.length > 0) generation.stopSequences = stops;
  const thinking = thinkingConfig(request, spec, maxOutput);
  if (thinking !== null) generation.thinkingConfig = thinking;
  if (Object.keys(generation).length > 0) out.generationConfig = generation;
  out.safetySettings = SAFETY_SETTINGS;
  return out;
}

/** Google's usage as Anthropic's: cached tokens apart from the input, thoughts counted as output. */
export function googleUsage(usage: unknown): Json {
  const read = rec(usage);
  const cached = num(read.cachedContentTokenCount);
  const out: Json = {
    input_tokens: Math.max(0, num(read.promptTokenCount) - cached),
    output_tokens: num(read.candidatesTokenCount) + num(read.thoughtsTokenCount),
  };
  if (cached > 0) out.cache_read_input_tokens = cached;
  return out;
}

/** Google's finish reason as Anthropic's stop reason; any call made ends the turn as `tool_use`. */
function stopReason(finish: string, called: boolean): string {
  if (called) return 'tool_use';
  if (finish === 'MAX_TOKENS') return 'max_tokens';
  if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'SPII', 'BLOCKLIST', 'IMAGE_SAFETY'].includes(finish))
    return 'refusal';
  return 'end_turn';
}

/**
 * Translates a streamed generateContent answer into Anthropic's streamed Messages events, chunk by chunk. Thought parts
 * become thinking (their signature its signature), text becomes text, and each function call a tool use whose
 * arguments go out whole, under the name Claude Code declared. The answer names the run's model, whatever version
 * Google says served it, so its usage is counted on the Session's model.
 */
export class GoogleContentToAnthropic {
  private readonly names = new Map<string, string>();
  private readonly usedIds = new Set<string>();
  private id = '';
  private started = false;
  private stopped = false;
  private next = 0;
  private open: { kind: 'text' | 'thinking'; index: number } | null = null;
  private called = false;
  private visible = false;
  private finish = '';
  private usage: Json = {};

  constructor(
    request: Json,
    private readonly model: string,
    private readonly naming: ToolNaming = SAME,
  ) {
    for (const [name, short] of googleNames(request, naming)) this.names.set(short, name);
    for (const tool of arr(request.tools)) {
      const name = str(rec(tool).name);
      if (name !== '' && !this.names.has(canonical(name))) this.names.set(canonical(name), name);
    }
  }

  /** One chunk of the answer, Cloud Code's `response` unwrapped; returns the Anthropic events to send now. */
  push(chunk: Json): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (this.stopped) return out;
    if (isRecord(chunk.error)) {
      this.start(out);
      this.fail(str(chunk.error.message) || 'Google failed the request', out);
      return out;
    }
    this.id ||= str(chunk.responseId);
    this.start(out);
    if (isRecord(chunk.usageMetadata)) this.usage = chunk.usageMetadata;
    const candidate = rec(arr(chunk.candidates)[0]);
    for (const raw of arr(rec(candidate.content).parts)) {
      const part = rec(raw);
      const signature = str(part.thoughtSignature) || str(part.thought_signature);
      if (isRecord(part.functionCall)) {
        this.call(part.functionCall, out);
      } else if (part.thought === true) {
        if (str(part.text) !== '') this.delta('thinking', str(part.text), out);
        if (signature !== '' && this.open?.kind === 'thinking') {
          out.push(blockDelta(this.open.index, { type: 'signature_delta', signature }));
        }
      } else if (str(part.text) !== '') {
        this.delta('text', str(part.text), out);
      } else if (signature !== '' && this.open?.kind === 'thinking') {
        out.push(blockDelta(this.open.index, { type: 'signature_delta', signature }));
      }
    }
    if (str(candidate.finishReason) !== '') this.finish = str(candidate.finishReason);
    return out;
  }

  /** The stream ended: whatever is still open closes, and the answer stops. */
  end(): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (this.stopped) return out;
    this.start(out);
    this.close(out);
    if (this.finish === 'MALFORMED_FUNCTION_CALL' && !this.visible) {
      this.fail('Gemini response finished with MALFORMED_FUNCTION_CALL', out);
      return out;
    }
    if (this.next === 0) {
      // Anthropic's answer always has a block: an empty answer is an empty text.
      out.push(blockStart(0, { type: 'text', text: '' }), {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      });
      this.next = 1;
    }
    out.push(
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: stopReason(this.finish, this.called), stop_sequence: null },
          usage: googleUsage(this.usage),
        },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    );
    this.stopped = true;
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
          id: this.id || `msg_${randomUUID().replaceAll('-', '')}`,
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

  private fail(message: string, out: AnthropicEvent[]): void {
    this.close(out);
    out.push({ event: 'error', data: { type: 'error', error: { type: 'api_error', message } } });
    this.stopped = true;
  }

  private call(call: Json, out: AnthropicEvent[]): void {
    this.close(out);
    const raw = str(call.name).trim();
    const back = this.naming.back(raw);
    const name = this.names.get(raw) ?? this.names.get(back) ?? this.names.get(canonical(back)) ?? back;
    let id = toolId(str(call.id).trim());
    while (this.usedIds.has(id)) id = toolId('');
    this.usedIds.add(id);
    const index = this.next++;
    out.push(blockStart(index, { type: 'tool_use', id, name: name || `tool_${index}`, input: {} }));
    out.push(blockDelta(index, { type: 'input_json_delta', partial_json: JSON.stringify(rec(call.args)) }));
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    this.called = true;
    this.visible = true;
  }

  private delta(kind: 'text' | 'thinking', text: string, out: AnthropicEvent[]): void {
    // Anthropic refuses a thinking block of whitespace: whitespace only extends an open one.
    if (kind === 'thinking' && this.open?.kind !== 'thinking' && text.trim() === '') return;
    if (this.open?.kind !== kind) {
      this.close(out);
      this.open = { kind, index: this.next++ };
      out.push(
        blockStart(this.open.index, kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' }),
      );
    }
    out.push(
      blockDelta(
        this.open.index,
        kind === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text },
      ),
    );
    if (kind === 'text') this.visible = true;
  }

  private close(out: AnthropicEvent[]): void {
    if (this.open === null) return;
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index: this.open.index } });
    this.open = null;
  }
}
