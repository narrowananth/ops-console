import { TOOL_OUTPUT_LIMIT, ToolCallKind, ToolCallStatus } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { threadMessages } from '../src/agent/drivers/codex-items';
import { toMessages } from '../src/agent/parts';

const entry = (type: 'user' | 'assistant', uuid: string, content: unknown, timestamp: string) => ({
  type,
  uuid,
  parent_tool_use_id: null,
  timestamp,
  message: { content },
});

const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: unknown, is_error = false) => ({
  type: 'tool_result',
  tool_use_id: id,
  content,
  is_error,
});

describe('toMessages for the work log', () => {
  it("keeps a tool result's images through `keep`, by the name it answers", () => {
    const kept: string[] = [];
    const keep = (data: string) => {
      kept.push(data);
      return data === 'bad' ? null : `${kept.length}.png`;
    };
    const image = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
    const messages = toMessages(
      [
        entry('user', 'u1', 'look', '2026-12-01T10:00:00.000Z'),
        entry('assistant', 'a1', [use('t1', 'mcp__browser__screenshot', {})], '2026-12-01T10:00:01.000Z'),
        entry(
          'user',
          'r1',
          [result('t1', [{ type: 'text', text: 'Took it' }, image('abc='), image('bad')])],
          '2026-12-01T10:00:02.000Z',
        ),
      ],
      undefined,
      undefined,
      keep,
    );
    const step = messages[1]?.parts.find((part) => part.kind === 'step' && part.tool);
    const tool = step?.kind === 'step' ? step.tool : undefined;
    expect(tool?.images).toEqual(['1.png']);
    expect(tool?.output).toBe('Took it\n[image]\n[image]');
  });

  it('puts each tool result on the step of its call, and ends the turn at its last entry', () => {
    const messages = toMessages([
      entry('user', 'u1', 'look', '2026-12-01T10:00:00.000Z'),
      entry(
        'assistant',
        'a1',
        [
          use('t1', 'Read', { file_path: '/repo/src/app.ts', offset: 10 }),
          use('t2', 'Bash', { command: 'pnpm test', description: 'Run the tests' }),
          use('t3', 'Grep', { pattern: 'TODO', path: '/repo/src' }),
        ],
        '2026-12-01T10:00:02.000Z',
      ),
      entry(
        'user',
        'r1',
        [
          result('t1', '    10→const a = 1;\n<system-reminder>be careful</system-reminder>'),
          result('t2', 'Exit code 1\nFAIL app.test.ts', true),
          result('t3', [{ type: 'text', text: '/repo/src/app.ts:12:// TODO' }]),
        ],
        '2026-12-01T10:00:09.000Z',
      ),
      entry('assistant', 'a2', [{ type: 'text', text: 'One test fails.' }], '2026-12-01T10:00:30.000Z'),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user', 'agent']);
    const agent = messages[1];
    expect(agent?.ended_at).toBe('2026-12-01T10:00:30.000Z');
    expect(agent?.stopped).toBeUndefined();
    const tools = agent?.parts.flatMap((part) => (part.kind === 'step' && part.tool ? [part.tool] : []));
    expect(tools).toEqual([
      {
        id: 't1',
        name: 'Read',
        kind: ToolCallKind.Read,
        path: '/repo/src/app.ts',
        start_line: 10,
        status: ToolCallStatus.Completed,
        output: '    10→const a = 1;',
      },
      {
        id: 't2',
        name: 'Bash',
        kind: ToolCallKind.Command,
        command: 'pnpm test',
        description: 'Run the tests',
        status: ToolCallStatus.Failed,
        output: 'FAIL app.test.ts',
        exit_code: 1,
      },
      {
        id: 't3',
        name: 'Grep',
        kind: ToolCallKind.Search,
        pattern: 'TODO',
        path: '/repo/src',
        status: ToolCallStatus.Completed,
        output: '/repo/src/app.ts:12:// TODO',
      },
    ]);
  });

  it('keeps the end of a long command output and the start of a long read', () => {
    const long = `${'a'.repeat(TOOL_OUTPUT_LIMIT)}END`;
    const messages = toMessages([
      entry('user', 'u1', 'go', '2026-12-01T10:00:00.000Z'),
      entry(
        'assistant',
        'a1',
        [use('c', 'Bash', { command: 'make' }), use('r', 'Read', { file_path: '/f' })],
        '2026-12-01T10:00:01.000Z',
      ),
      entry('user', 'r1', [result('c', long), result('r', long)], '2026-12-01T10:00:02.000Z'),
    ]);
    const [command, read] = (messages[1]?.parts ?? []).flatMap((part) =>
      part.kind === 'step' && part.tool ? [part.tool] : [],
    );
    expect(command?.truncated).toBe(true);
    expect(command?.output?.endsWith('END')).toBe(true);
    expect(command?.exit_code).toBe(0);
    expect(read?.truncated).toBe(true);
    expect(read?.output?.endsWith('END')).toBe(false);
    expect(read?.output).toHaveLength(TOOL_OUTPUT_LIMIT);
  });

  it('reads a stop as the end of the turn, not as something the operator said', () => {
    const messages = toMessages([
      entry('user', 'u1', 'go', '2026-12-01T10:00:00.000Z'),
      entry('assistant', 'a1', [use('c', 'Bash', { command: 'sleep 100' })], '2026-12-01T10:00:01.000Z'),
      entry(
        'user',
        'x',
        [{ type: 'text', text: '[Request interrupted by user for tool use]' }],
        '2026-12-01T10:00:07.000Z',
      ),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user', 'agent']);
    expect(messages[1]).toMatchObject({ stopped: true, ended_at: '2026-12-01T10:00:07.000Z' });
  });
});

describe('Codex turns for the work log', () => {
  it('gives a command step its output and exit code, and a stopped turn its end', () => {
    const messages = threadMessages(
      [
        {
          id: 'turn1',
          status: 'interrupted',
          startedAt: 1_000,
          completedAt: 1_042,
          items: [
            { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'build it' }] },
            {
              type: 'commandExecution',
              id: 'cmd',
              command: 'make',
              cwd: '/repo',
              status: 'failed',
              aggregatedOutput: 'error: no rule',
              exitCode: 2,
            },
          ],
        },
      ],
      false,
    );
    const agent = messages[1];
    expect(agent).toMatchObject({ stopped: true, ended_at: new Date(1_042_000).toISOString() });
    const step = agent?.parts[0];
    expect(step?.kind === 'step' ? step.tool : null).toMatchObject({
      kind: ToolCallKind.Command,
      command: 'make',
      status: ToolCallStatus.Failed,
      output: 'error: no rule',
      exit_code: 2,
    });
  });
});
