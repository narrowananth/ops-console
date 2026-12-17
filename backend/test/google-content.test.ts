import { describe, expect, it } from 'vitest';
import { collectMessage } from '../src/accounts/harness/anthropic';
import { classifyGoogle, goDuration, googleReset } from '../src/accounts/harness/cloud-code';
import {
  BYPASS_SIGNATURE,
  GoogleContentToAnthropic,
  type GoogleModel,
  toGoogleContent,
} from '../src/accounts/harness/google-content';

const LEVELS: GoogleModel = { levels: ['low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 };
const BUDGET: GoogleModel = { levels: [], maxBudget: 24_576, maxOutput: 8_192 };

describe('Anthropic Messages to Google generateContent', () => {
  it('carries the system prompt, images, tool calls and results with media, reminders and a forced tool', () => {
    const long = `mcp__${'server'.repeat(12)}__read_page`;
    const out = toGoogleContent(
      {
        max_tokens: 128_000,
        thinking: { type: 'enabled', budget_tokens: 30_000 },
        system: [
          { type: 'text', text: 'x-anthropic-billing-header: cc_version=1' },
          { type: 'text', text: 'Be brief.' },
        ],
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
              { type: 'text', text: 'what is this?' },
            ],
          },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hmm', signature: 'sig' },
              { type: 'text', text: 'Reading.' },
              { type: 'tool_use', id: 'toolu_1', name: long, input: { url: 'https://example.com' } },
            ],
          },
          { role: 'system', content: 'Mind the budget.' },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                is_error: true,
                content: [
                  { type: 'text', text: 'no page' },
                  { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
                ],
              },
            ],
          },
        ],
        tools: [
          {
            name: long,
            description: 'Reads a page',
            input_schema: { $schema: 'x', type: 'object', properties: { tags: { type: 'array' } } },
          },
          { type: 'web_search_20250305', name: 'web_search' },
        ],
        tool_choice: { type: 'tool', name: long },
      },
      LEVELS,
    );
    expect(out.systemInstruction).toEqual({ role: 'user', parts: [{ text: 'Be brief.' }] });
    expect(out.contents).toEqual([
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }, { text: 'what is this?' }],
      },
      {
        role: 'model',
        parts: [
          { text: 'Reading.' },
          {
            thoughtSignature: BYPASS_SIGNATURE,
            functionCall: { name: 'mcp__read_page', args: { url: 'https://example.com' }, id: 'toolu_1' },
          },
        ],
      },
      // The reminder and the tool result are one user turn, the function response first.
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'toolu_1',
              name: 'mcp__read_page',
              response: { error: 'no page' },
              parts: [{ inlineData: { mimeType: 'image/jpeg', data: 'BBBB' } }],
            },
          },
          { text: '<system-reminder>\nMind the budget.\n</system-reminder>' },
        ],
      },
    ]);
    // Only the function goes: web search is Anthropic's to run. Its schema loses the keywords Google refuses.
    expect(out.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'mcp__read_page',
            description: 'Reads a page',
            parametersJsonSchema: { type: 'object', properties: { tags: { type: 'array', items: {} } } },
          },
        ],
      },
    ]);
    expect(out.toolConfig).toEqual({
      functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['mcp__read_page'] },
    });
    expect(out.generationConfig).toEqual({
      maxOutputTokens: 65_536,
      thinkingConfig: { thinkingLevel: 'high', includeThoughts: true },
    });
    expect(out.safetySettings).toBeDefined();
  });

  it("gives a budget model a thinking budget within its ceilings, and leaves out a turn's unanswered calls", () => {
    const out = toGoogleContent(
      {
        max_tokens: 32_000,
        output_config: { effort: 'high' },
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
        ],
      },
      BUDGET,
    );
    expect(out.contents).toEqual([{ role: 'user', parts: [{ text: 'go' }] }]);
    // High is 24,576, and the answer needs room within the model's 8,192 output.
    expect(out.generationConfig).toEqual({
      maxOutputTokens: 8_192,
      thinkingConfig: { thinkingBudget: 8_191, includeThoughts: true },
    });
    expect(toGoogleContent({ thinking: { type: 'disabled' }, messages: [] }, LEVELS)).not.toHaveProperty(
      'generationConfig',
    );
  });

  it('renames a tool the provider claims on the way out', () => {
    const naming = {
      out: (name: string) => `external_${name}`,
      back: (name: string) => name.replace(/^external_/, ''),
    };
    const out = toGoogleContent(
      { messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'read_file', input_schema: { type: 'object' } }] },
      LEVELS,
      naming,
    );
    expect(out.tools).toMatchObject([{ functionDeclarations: [{ name: 'external_read_file' }] }]);
  });
});

describe('Google generateContent stream to Anthropic Messages', () => {
  it('reads thoughts with their signature, text, a call under the declared name, and usage', () => {
    const long = `mcp__${'server'.repeat(12)}__read_page`;
    const translator = new GoogleContentToAnthropic({ tools: [{ name: long, input_schema: {} }] }, 'gemini-3-pro');
    const chunks = [
      { responseId: 'r1', candidates: [{ content: { parts: [{ text: 'Thinking.', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ thought: true, text: '', thoughtSignature: 'sig-1' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'Reading.' }] } }] },
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'mcp__read_page', args: { url: 'https://example.com' } } }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 50,
          cachedContentTokenCount: 10,
          candidatesTokenCount: 7,
          thoughtsTokenCount: 3,
        },
      },
    ];
    const events = chunks.flatMap((one) => translator.push(one));
    const message = collectMessage([...events, ...translator.end()]);
    expect(message).toMatchObject({
      id: 'r1',
      model: 'gemini-3-pro',
      content: [
        { type: 'thinking', thinking: 'Thinking.', signature: 'sig-1' },
        { type: 'text', text: 'Reading.' },
        { type: 'tool_use', name: long, input: { url: 'https://example.com' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 40, output_tokens: 10, cache_read_input_tokens: 10 },
    });
  });

  it('ends a cut answer as max_tokens, an empty one as an empty text, and an error chunk as an error', () => {
    const cut = new GoogleContentToAnthropic({}, 'gemini-2.5-pro');
    const cutEvents = [
      ...cut.push({ candidates: [{ content: { parts: [{ text: 'Half' }] }, finishReason: 'MAX_TOKENS' }] }),
      ...cut.end(),
    ];
    expect(collectMessage(cutEvents)).toMatchObject({
      content: [{ type: 'text', text: 'Half' }],
      stop_reason: 'max_tokens',
    });

    const empty = new GoogleContentToAnthropic({}, 'gemini-2.5-pro');
    expect(collectMessage(empty.end())).toMatchObject({
      content: [{ type: 'text', text: '' }],
      stop_reason: 'end_turn',
    });

    const failed = new GoogleContentToAnthropic({}, 'gemini-2.5-pro');
    const failedEvents = failed.push({ error: { message: 'boom' } });
    expect(failedEvents.at(-1)).toEqual({
      event: 'error',
      data: { type: 'error', error: { type: 'api_error', message: 'boom' } },
    });
    expect(failed.end()).toEqual([]);
  });

  it("brings a renamed call back under Claude Code's name", () => {
    const naming = {
      out: (name: string) => `external_${name}`,
      back: (name: string) => name.replace(/^external_/, ''),
    };
    const translator = new GoogleContentToAnthropic(
      { tools: [{ name: 'read_file', input_schema: {} }] },
      'antigravity-gemini-3-flash',
      naming,
    );
    const events = [
      ...translator.push({
        candidates: [{ content: { parts: [{ functionCall: { name: 'external_read_file', args: {} } }] } }],
      }),
      ...translator.end(),
    ];
    expect(collectMessage(events)).toMatchObject({ content: [{ type: 'tool_use', name: 'read_file' }] });
  });
});

describe("Cloud Code's failures", () => {
  it('reads the longest wait Google names, and a minute when it names none', () => {
    const now = 1_000_000;
    const body = {
      error: {
        message: 'Your quota will reset after 2m30s.',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '10s' },
          { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', metadata: { quotaResetDelay: '1m' } },
        ],
      },
    };
    expect(googleReset(new Headers(), body, now)).toBe(now + 150_000);
    expect(googleReset(new Headers({ 'retry-after': '600' }), body, now)).toBe(now + 600_000);
    expect(googleReset(new Headers(), {}, now)).toBe(now + 60_000);
    expect(goDuration('1h2m3.5s')).toBe(3_723_500);
    expect(goDuration('soon')).toBeNull();
  });

  it('reads a 429 or RESOURCE_EXHAUSTED as a limit, a 401 as a token to refresh, a 403 as refused', () => {
    const exhausted = JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'out' } });
    expect(classifyGoogle('Gemini', 429, new Headers(), '{}')).toMatchObject({ kind: 'limited' });
    expect(classifyGoogle('Gemini', 400, new Headers(), exhausted)).toMatchObject({ kind: 'limited' });
    expect(classifyGoogle('Gemini', 401, new Headers(), '{}')).toMatchObject({ kind: 'refused', stale: true });
    const forbidden = classifyGoogle('Gemini', 403, new Headers(), '{}');
    expect(forbidden).toMatchObject({ kind: 'refused' });
    expect(forbidden).not.toHaveProperty('stale');
    expect(classifyGoogle('Gemini', 500, new Headers(), '{"error":{"message":"down"}}')).toEqual({
      kind: 'other',
      status: 500,
      reason: 'Gemini answered 500: down',
    });
  });
});
