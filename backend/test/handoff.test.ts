import { Agent, type Message } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { withoutUnsignedThinking } from '../src/accounts/console-relay';
import { type AnthropicEvent, HARNESS_SIGNATURE, markedThinking } from '../src/accounts/harness/anthropic';
import { handoffText, inTimeOrder, unseenTurns, withoutHandoff } from '../src/agent/handoff';

const turn = (role: 'user' | 'agent', text: string, at: string, step?: string): Message => ({
  id: `${role}-${at}`,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }, ...(step ? [{ kind: 'step' as const, text: step }] : [])],
  created_at: at,
});

describe('a handoff between agents', () => {
  it('writes the unseen turns by role, with each step on its line, and nothing for no turns', () => {
    const text = handoffText(Agent.Codex, Agent.Claude, [
      turn('user', 'fix the build', '2026-12-17T10:00:00.000Z'),
      turn('agent', 'Fixed it.', '2026-12-17T10:00:05.000Z', 'Ran pnpm build'),
    ]);
    expect(text).toBe(
      [
        'This Session moved from Codex to Claude Code, and you carry it on. What happened on Codex, which you have not seen, follows.',
        '<earlier-turns>',
        'Operator:\nfix the build\n\nCodex:\nFixed it.\n- Ran pnpm build',
        '</earlier-turns>',
      ].join('\n'),
    );
    expect(handoffText(Agent.Codex, Agent.Claude, [])).toBeNull();
  });

  it('carries a proposed plan as its own lines (plan-mode)', () => {
    const planned: Message = {
      ...turn('agent', 'Here is the plan.', '2026-12-17T10:00:05.000Z'),
      parts: [
        { kind: 'text', text: 'Here is the plan.' },
        { kind: 'plan', text: '# Ship it\n\n1. Build.' },
      ],
    };
    expect(handoffText(Agent.Claude, Agent.Codex, [planned])).toContain(
      'Claude Code:\nHere is the plan.\nProposed plan:\n# Ship it\n\n1. Build.',
    );
  });

  it('keeps the newest turns past the limit and says the oldest are left out', () => {
    const turns = ['one', 'two', 'three'].map((word, at) =>
      turn('user', word.repeat(10), `2026-12-17T10:00:0${at}.000Z`),
    );
    const text = handoffText(Agent.Claude, Agent.Codex, turns, 70) ?? '';
    expect(text).toContain('Its oldest turns are left out here.');
    expect(text).toContain('three'.repeat(10));
    expect(text).not.toContain('one'.repeat(10));
  });

  it('shows the operator only what they sent of a turn a handoff opened', () => {
    const prompt = `${handoffText(Agent.Codex, Agent.Grok, [turn('user', 'old', '2026-12-17T10:00:00.000Z')])}\n\nnew words`;
    expect(withoutHandoff(turn('user', prompt, '2026-12-17T10:01:00.000Z')).parts).toEqual([
      { kind: 'text', text: 'new words' },
    ]);
    const agentTurn = turn('agent', prompt, '2026-12-17T10:01:00.000Z');
    expect(withoutHandoff(agentTurn)).toBe(agentTurn);
  });

  it("orders both stores' turns by the second, the current agent's last within one", () => {
    const claude = [turn('user', 'a', '2026-12-17T10:00:00.700Z'), turn('agent', 'b', '2026-12-17T10:00:00.900Z')];
    // Codex keeps a turn's start to the second.
    const codex = [turn('user', 'c', '2026-12-17T10:00:00.000Z'), turn('agent', 'd', '2026-12-17T10:00:00.000Z')];
    const texts = (messages: Message[]) => messages.map((one) => (one.parts[0] as { text: string }).text);
    expect(texts(inTimeOrder(codex, claude))).toEqual(['a', 'b', 'c', 'd']);
    expect(texts(inTimeOrder(claude, codex))).toEqual(['c', 'd', 'a', 'b']);
    expect(texts(unseenTurns(codex, claude))).toEqual(['a', 'b']);
    expect(texts(unseenTurns([], claude))).toEqual(['a', 'b']);
  });
});

describe('a request to Anthropic after a harness agent', () => {
  it('drops the thinking Anthropic did not sign, keeps what it signed, and leaves other bodies as they came', () => {
    const body = Buffer.from(
      JSON.stringify({
        model: 'claude-sonnet-5-5',
        messages: [
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'grok thought' },
              { type: 'text', text: 'Hi.' },
            ],
          },
          { role: 'assistant', content: [{ type: 'thinking', thinking: 'only thought', signature: '' }] },
          { role: 'assistant', content: [{ type: 'thinking', thinking: 'claude thought', signature: 'sig' }] },
        ],
      }),
    );
    expect(JSON.parse(withoutUnsignedThinking(body).toString()).messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }] },
      { role: 'assistant', content: [{ type: 'text', text: '(thinking)' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'claude thought', signature: 'sig' }] },
    ]);
    const signed = Buffer.from(
      JSON.stringify({
        messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: 's' }] }],
      }),
    );
    expect(withoutUnsignedThinking(signed)).toBe(signed);
    const plain = Buffer.from('{"messages":[]}');
    expect(withoutUnsignedThinking(plain)).toBe(plain);
  });

  it("marks every harness agent's thinking, Google's signature kept after the mark, and drops it on the way to Anthropic", async () => {
    async function* events(): AsyncGenerator<AnthropicEvent> {
      const at = (index: number, type: string, extra: object) => ({ event: type, data: { type, index, ...extra } });
      yield at(0, 'content_block_start', { content_block: { type: 'thinking', thinking: '' } });
      yield at(0, 'content_block_delta', { delta: { type: 'signature_delta', signature: 'google-sig' } });
      yield at(0, 'content_block_delta', { delta: { type: 'signature_delta', signature: '-more' } });
      yield at(0, 'content_block_stop', {});
      yield at(1, 'content_block_start', { content_block: { type: 'thinking', thinking: '' } });
      yield at(1, 'content_block_stop', {});
      yield at(2, 'content_block_start', { content_block: { type: 'text', text: '' } });
      yield at(2, 'content_block_stop', {});
    }
    const out: AnthropicEvent[] = [];
    for await (const event of markedThinking(events())) out.push(event);
    const signatures = out.flatMap((one) =>
      (one.data.delta as { signature?: string } | undefined)?.signature === undefined
        ? []
        : [[one.data.index, (one.data.delta as { signature: string }).signature]],
    );
    expect(signatures).toEqual([
      [0, `${HARNESS_SIGNATURE}google-sig`],
      [0, '-more'],
      [1, HARNESS_SIGNATURE],
    ]);
    const body = Buffer.from(
      JSON.stringify({
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'thinking', thinking: 'gemini', signature: `${HARNESS_SIGNATURE}g` }],
          },
        ],
      }),
    );
    expect(JSON.parse(withoutUnsignedThinking(body).toString()).messages[0].content).toEqual([
      { type: 'text', text: '(thinking)' },
    ]);
  });
});
