/** A JSON object as the relay reads one from Claude Code or a provider. */
export type Json = Record<string, unknown>;

/** One event of Anthropic's streamed Messages answer: its name and its data. */
export type AnthropicEvent = { event: string; data: Json };

export const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const rec = (value: unknown): Json => (isRecord(value) ? value : {});
export const str = (value: unknown): string => (typeof value === 'string' ? value : '');
export const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
export const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One Anthropic SSE frame. */
export const frame = ({ event, data }: AnthropicEvent): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * The whole answer as one Anthropic Messages response, built from its streamed events, for a request that asked for no
 * stream.
 */
export function collectMessage(events: readonly AnthropicEvent[]): Json {
  let message: Json = {
    id: '',
    type: 'message',
    role: 'assistant',
    model: '',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  const blocks: Json[] = [];
  const partial = new Map<number, string>();
  for (const { data } of events) {
    const index = num(data.index);
    switch (data.type) {
      case 'message_start':
        message = { ...message, ...rec(data.message) };
        break;
      case 'content_block_start':
        blocks[index] = { ...rec(data.content_block) };
        break;
      case 'content_block_delta': {
        const block = blocks[index];
        const delta = rec(data.delta);
        if (!block) break;
        if (delta.type === 'text_delta') block.text = str(block.text) + str(delta.text);
        else if (delta.type === 'thinking_delta') block.thinking = str(block.thinking) + str(delta.thinking);
        else if (delta.type === 'signature_delta') block.signature = str(block.signature) + str(delta.signature);
        else if (delta.type === 'input_json_delta')
          partial.set(index, (partial.get(index) ?? '') + str(delta.partial_json));
        break;
      }
      case 'content_block_stop': {
        const block = blocks[index];
        const json = partial.get(index);
        if (block?.type === 'tool_use' && json !== undefined) block.input = rec(parseJson(json));
        break;
      }
      case 'message_delta':
        message.stop_reason = rec(data.delta).stop_reason ?? null;
        message.usage = { ...rec(message.usage), ...rec(data.usage) };
        break;
    }
  }
  return { ...message, content: blocks.filter(Boolean) };
}

/** Characters per token for an estimate. */
const CHARS_PER_TOKEN = 4;
/** An inline image or PDF counts as this many characters, not its base64 length: about what one image costs. */
const ATTACHMENT_CHARS = 1600 * CHARS_PER_TOKEN;

/** `count_tokens` for a provider that has none: characters / 4 over system, messages and tools, rounded up. */
export function estimateTokens(request: Json): number {
  const chars = characters(request.system) + characters(request.messages) + characters(request.tools);
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function characters(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + characters(item), 0);
  if (!isRecord(value)) return 0;
  if (value.type === 'base64' && typeof value.data === 'string') return ATTACHMENT_CHARS;
  return Object.values(value).reduce((sum: number, item) => sum + characters(item), 0);
}

/**
 * What opens the signature of each thinking block a harness agent writes. Anthropic signs its own thinking and refuses
 * any other, so the Console relay drops thinking that carries this mark, or no signature, before a request reaches
 * Anthropic (docs/specs/composer-and-conversation.md).
 */
export const HARNESS_SIGNATURE = 'ops-console-harness:';

/** The provider's events with every thinking block's signature opened by `HARNESS_SIGNATURE`, one with none given it. */
export async function* markedThinking(events: AsyncIterable<AnthropicEvent>): AsyncGenerator<AnthropicEvent> {
  // Each open thinking block, and whether its signature has begun.
  const open = new Map<number, boolean>();
  for await (const event of events) {
    const data = event.data;
    const index = typeof data.index === 'number' ? data.index : -1;
    if (event.event === 'content_block_start' && rec(data.content_block).type === 'thinking') open.set(index, false);
    const delta = rec(data.delta);
    if (event.event === 'content_block_delta' && delta.type === 'signature_delta' && open.get(index) === false) {
      open.set(index, true);
      yield {
        ...event,
        data: { ...data, delta: { ...delta, signature: `${HARNESS_SIGNATURE}${str(delta.signature)}` } },
      };
      continue;
    }
    if (event.event === 'content_block_stop' && open.has(index)) {
      if (open.get(index) === false) {
        yield {
          event: 'content_block_delta',
          data: {
            type: 'content_block_delta',
            index,
            delta: { type: 'signature_delta', signature: HARNESS_SIGNATURE },
          },
        };
      }
      open.delete(index);
    }
    yield event;
  }
}
