import { describe, expect, it } from 'vitest';
import type { AnthropicEvent } from '../src/accounts/harness/anthropic';
import { backendWindows, classifyBackend, forBackend } from '../src/accounts/harness/chatgpt-route';
import { MessagesToResponses, responsesToMessages } from '../src/accounts/harness/responses-messages';

const APPLY_PATCH = {
  type: 'custom',
  name: 'apply_patch',
  description: 'Edits files',
  format: { type: 'grammar', definition: 'start: patch' },
};
const SHELL = {
  type: 'function',
  name: 'shell',
  description: 'Runs a command',
  parameters: { type: 'object', properties: { command: { type: 'array', items: { type: 'string' } } } },
};

describe("a Codex request on another provider's account", () => {
  it('becomes a Messages request: instructions and developer text as the system prompt, calls and outputs as tool blocks', () => {
    const { request, shapes } = responsesToMessages(
      {
        model: 'claude-opus-5-5',
        instructions: 'You are Codex.',
        input: [
          { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Work in /repo.' }] },
          {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: 'look' },
              { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
            ],
          },
          { type: 'reasoning', summary: [], encrypted_content: 'secret' },
          { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":["ls"]}' },
          { type: 'function_call_output', call_id: 'c1', output: 'a.txt' },
          { type: 'custom_tool_call', call_id: 'c2', name: 'apply_patch', input: '*** Begin Patch' },
          { type: 'custom_tool_call_output', call_id: 'c2', output: 'Done' },
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Patched.' }] },
        ],
        tools: [SHELL, APPLY_PATCH, { type: 'web_search' }],
        tool_choice: 'auto',
        parallel_tool_calls: false,
        reasoning: { effort: 'high' },
        stream: true,
      },
      'claude-opus-5-5',
    );
    expect(request.system).toBe('You are Codex.\n\nWork in /repo.');
    expect(request.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        ],
      },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'shell', input: { command: ['ls'] } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'a.txt' }] },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'c2', name: 'apply_patch', input: { input: '*** Begin Patch' } }],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c2', content: 'Done' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Patched.' }] },
    ]);
    expect((request.tools as { name: string }[]).map((one) => one.name)).toEqual(['shell', 'apply_patch']);
    expect(request.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(request.thinking).toEqual({ type: 'enabled', budget_tokens: 24_000 });
    expect(Number(request.max_tokens)).toBeGreaterThan(24_000);
    expect(shapes.get('apply_patch')).toBe('custom');
  });

  it("comes back as Responses events: text, thinking as a summary, a custom tool's call in its own shape, then the usage", () => {
    const translator = new MessagesToResponses('claude-opus-5-5', new Map([['apply_patch', 'custom']]));
    const events: AnthropicEvent[] = [
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 90 } },
        },
      },
      {
        event: 'content_block_start',
        data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      },
      {
        event: 'content_block_delta',
        data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan.' } },
      },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      {
        event: 'content_block_start',
        data: { type: 'content_block_start', index: 1, content_block: { type: 'text' } },
      },
      {
        event: 'content_block_delta',
        data: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Fixing.' } },
      },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 2,
          content_block: { type: 'tool_use', id: 'tu1', name: 'apply_patch' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'input_json_delta', partial_json: '{"input":"*** Begin' },
        },
      },
      {
        event: 'content_block_delta',
        data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: ' Patch"}' } },
      },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 2 } },
      {
        event: 'message_delta',
        data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
      },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ];
    const out = events.flatMap((event) => translator.push(event));
    const types = out.map((one) => one.type);
    expect(types[0]).toBe('response.created');
    expect(types.at(-1)).toBe('response.completed');
    expect(out.find((one) => one.type === 'response.reasoning_summary_text.delta')).toMatchObject({ delta: 'Plan.' });
    expect(out.find((one) => one.type === 'response.output_text.delta')).toMatchObject({ delta: 'Fixing.' });
    const done = out.filter((one) => one.type === 'response.output_item.done').map((one) => one.item);
    expect(done.at(-1)).toMatchObject({
      type: 'custom_tool_call',
      call_id: 'tu1',
      name: 'apply_patch',
      input: '*** Begin Patch',
    });
    const completed = out.at(-1)?.response as { usage: Record<string, unknown>; output: unknown[] };
    expect(completed.usage).toMatchObject({
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 90 },
      output_tokens: 7,
    });
    expect(completed.output).toHaveLength(3);
    expect(translator.end()).toEqual([]);
  });

  it('fails an answer that ends early, so Codex retries it', () => {
    const translator = new MessagesToResponses('m', new Map());
    translator.push({ event: 'message_start', data: { type: 'message_start', message: {} } });
    expect(translator.end().map((one) => one.type)).toEqual(['response.failed']);
  });
});

describe("ChatGPT's Codex backend", () => {
  it('takes only the fields it knows, streamed, unstored, with encrypted reasoning', () => {
    expect(
      forBackend({
        model: 'gpt-6.3-astra',
        input: [],
        max_output_tokens: 10,
        previous_response_id: 'r',
        store: true,
        include: ['x'],
      }),
    ).toEqual({
      model: 'gpt-6.3-astra',
      input: [],
      instructions: '',
      stream: true,
      store: false,
      include: ['x', 'reasoning.encrypted_content'],
    });
  });

  it('reads the windows from its headers and a usage limit from its 429', () => {
    const headers = new Headers({
      'x-codex-primary-used-percent': '75',
      'x-codex-primary-reset-at': '1800000000',
      'x-codex-secondary-used-percent': '5',
    });
    expect(backendWindows(headers)).toEqual({
      fiveHour: { pct: 75, resetsAt: new Date(1_800_000_000_000).toISOString() },
      weekly: { pct: 5, resetsAt: null },
    });
    expect(backendWindows(new Headers())).toBeNull();
    const limited = classifyBackend(
      429,
      new Headers(),
      JSON.stringify({ error: { type: 'usage_limit_reached', resets_at: 1_800_000_000 } }),
    );
    expect(limited).toMatchObject({ kind: 'limited', until: 1_800_000_000_000 });
    expect(classifyBackend(401, new Headers(), '')).toMatchObject({ kind: 'refused', stale: true });
    expect(classifyBackend(403, new Headers(), '')).toMatchObject({ kind: 'refused' });
    expect(classifyBackend(500, new Headers(), '')).toMatchObject({ kind: 'other', status: 500 });
  });
});
