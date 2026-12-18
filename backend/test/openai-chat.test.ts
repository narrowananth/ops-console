import { describe, expect, it } from 'vitest';
import { type AnthropicEvent, collectMessage, estimateTokens } from '../src/accounts/harness/anthropic';
import { DEFAULT_LIMIT_MS, retryAfter } from '../src/accounts/harness/harness-route';
import { type ChatOptions, OpenAiChatToAnthropic, toOpenAiChat, usageOf } from '../src/accounts/harness/openai-chat';
import { SseParser } from '../src/accounts/harness/sse';

const PLAIN: ChatOptions = { textOnly: false, keepReasoning: false, reasoningOnToolCalls: false };
const DEEPSEEK: ChatOptions = { textOnly: true, keepReasoning: true, reasoningOnToolCalls: true };

const chunk = (delta: object, finish: string | null = null) =>
  JSON.stringify({ id: 'chatcmpl-9', model: 'deepseek-chat', choices: [{ index: 0, delta, finish_reason: finish }] });

/** Every event a stream of chunks becomes, `[DONE]` included. */
function translate(chunks: string[], tools: string[] = []): AnthropicEvent[] {
  const translator = new OpenAiChatToAnthropic({ tools: tools.map((name) => ({ name })) }, 'deepseek-chat');
  return [...chunks.flatMap((one) => translator.push(one)), ...translator.push('[DONE]'), ...translator.end()];
}

describe('Anthropic Messages to OpenAI chat completions', () => {
  it('turns system, text, tool calls, tool results and tools into chat messages and functions', () => {
    const out = toOpenAiChat(
      {
        model: 'deepseek-chat',
        max_tokens: 32_000,
        temperature: 0.5,
        stop_sequences: ['END'],
        system: [
          { type: 'text', text: 'x-anthropic-billing-header: cc_version=1' },
          { type: 'text', text: 'You are Claude Code.' },
        ],
        messages: [
          { role: 'user', content: 'list the files' },
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Looking.' },
              { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } },
            ],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'a.ts' }] }],
          },
        ],
        tools: [
          { name: 'Bash', description: 'Runs a command', input_schema: { type: 'object' } },
          { type: 'web_search_20250305', name: 'web_search' },
        ],
        tool_choice: { type: 'any', disable_parallel_tool_use: true },
      },
      'deepseek-chat',
      PLAIN,
    );
    expect(out).toEqual({
      model: 'deepseek-chat',
      max_tokens: 32_000,
      temperature: 0.5,
      stop: ['END'],
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'You are Claude Code.' }] },
        { role: 'user', content: 'list the files' },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Looking.' }],
          tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } }],
        },
        { role: 'tool', tool_call_id: 'toolu_1', name: 'Bash', content: 'a.ts' },
      ],
      // A server tool the provider cannot run is left out; an object schema gains its `properties`.
      tools: [
        {
          type: 'function',
          function: { name: 'Bash', description: 'Runs a command', parameters: { type: 'object', properties: {} } },
        },
      ],
      tool_choice: 'required',
      parallel_tool_calls: false,
    });
  });

  it('sends text only to a text-only provider, an image as a note, and earlier reasoning back', () => {
    const out = toOpenAiChat(
      {
        system: 'Be brief.',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is this?' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } },
            ],
          },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'It looks like a chart.', signature: 'sig' },
              { type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/a' } },
            ],
          },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'contents' }] },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_3', name: 'Read', input: {} }] },
        ],
        thinking: { type: 'enabled', budget_tokens: 4000 },
      },
      'deepseek-reasoner',
      DEEPSEEK,
    );
    const messages = out.messages as Record<string, unknown>[];
    expect(out.reasoning_effort).toBe('medium');
    expect(messages[0]).toEqual({ role: 'system', content: 'Be brief.' });
    expect(messages[1]).toEqual({
      role: 'user',
      content: 'What is this?\n\n[An image omitted: this model reads text only]',
    });
    expect(messages[2]).toMatchObject({ role: 'assistant', content: '', reasoning_content: 'It looks like a chart.' });
    // A turn of tool calls with no reasoning still carries some, as thinking models need.
    expect(messages[4]).toMatchObject({ role: 'assistant', reasoning_content: ' ' });
  });

  it('reads a mid-conversation system message as a reminder after the tool results', () => {
    const out = toOpenAiChat(
      {
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
          { role: 'system', content: 'Mind the time.' },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
        ],
      },
      'deepseek-chat',
      PLAIN,
    );
    expect((out.messages as { role: string; content: unknown }[]).map((one) => one.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect((out.messages as { content: unknown }[])[3]?.content).toBe(
      '<system-reminder>\nMind the time.\n</system-reminder>',
    );
  });
});

describe('OpenAI chat completions streamed back as Anthropic Messages', () => {
  it('streams text as one text block and ends with the usage and end_turn', () => {
    const events = translate([
      chunk({ role: 'assistant', content: 'Hel' }),
      chunk({ content: 'lo' }),
      chunk({}, 'stop'),
      JSON.stringify({
        id: 'chatcmpl-9',
        choices: [],
        usage: { prompt_tokens: 50, completion_tokens: 7, prompt_cache_hit_tokens: 10 },
      }),
    ]);
    expect(events.map((one) => one.event)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
    expect(collectMessage(events)).toMatchObject({
      id: 'chatcmpl-9',
      model: 'deepseek-chat',
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 40, output_tokens: 7, cache_read_input_tokens: 10 },
    });
  });

  it('streams a tool call as a tool_use block with its whole arguments, under the name Claude Code declared', () => {
    const events = translate(
      [
        chunk({ reasoning_content: 'Need to list.' }),
        chunk({
          tool_calls: [{ index: 0, id: 'call:1', type: 'function', function: { name: 'bash', arguments: '{"comm' } }],
        }),
        chunk({ content: 'late text' }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: 'and":"ls"}' } }] }),
        chunk({}, 'tool_calls'),
      ],
      ['Bash'],
    );
    expect(collectMessage(events)).toMatchObject({
      content: [
        { type: 'thinking', thinking: 'Need to list.' },
        { type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls' } },
        // Text that came while the call was open follows it.
        { type: 'text', text: 'late text' },
      ],
      stop_reason: 'tool_use',
    });
  });

  it('ends a tool call with broken arguments as max_tokens, and a cut answer as max_tokens too', () => {
    const broken = translate([
      chunk({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'Bash', arguments: '{"command":' } }] }),
      chunk({}, 'tool_calls'),
    ]);
    expect(collectMessage(broken).stop_reason).toBe('max_tokens');
    const cut = translate([chunk({ content: 'abc' }), chunk({}, 'length')]);
    expect(collectMessage(cut).stop_reason).toBe('max_tokens');
  });

  it('reads cache hits and cache writes apart from the input', () => {
    expect(usageOf({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 30 } })).toEqual(
      {
        input_tokens: 70,
        output_tokens: 5,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 0,
      },
    );
  });
});

describe('the harness helpers', () => {
  it('parses server-sent events split across chunks, with CRLF and comments', () => {
    const parser = new SseParser();
    expect(parser.push(': ping\r\nevent: a\r\ndata: one\r')).toEqual([]);
    expect(parser.push('\ndata: two\r\n\r\ndata: tail')).toEqual([{ event: 'a', data: 'one\ntwo' }]);
    expect(parser.end()).toEqual([{ event: null, data: 'tail' }]);
  });

  it('reads Retry-After as seconds or a date, and waits a minute without one', () => {
    const now = Date.parse('2026-12-17T10:00:00Z');
    expect(retryAfter('30', now)).toBe(now + 30_000);
    expect(retryAfter('Thu, 17 Dec 2026 10:05:00 GMT', now)).toBe(now + 300_000);
    expect(retryAfter(null, now)).toBe(now + DEFAULT_LIMIT_MS);
  });

  it('estimates tokens at four characters each, an image at a fixed size', () => {
    expect(estimateTokens({ system: 'abcd', messages: [{ role: 'user', content: 'efgh' }] })).toBe(3);
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x'.repeat(100_000) } };
    // `user` and `image` are 9 characters beside the image's 1600 tokens.
    expect(estimateTokens({ messages: [{ role: 'user', content: [image] }] })).toBe(Math.ceil((9 + 1600 * 4) / 4));
  });
});
