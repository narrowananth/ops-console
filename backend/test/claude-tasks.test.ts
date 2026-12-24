import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Part, TodoStatus, ToolCallKind, ToolCallStatus } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeTasks, withBackgroundOutput } from '../src/agent/claude-tasks';
import { todosOfPlan } from '../src/agent/drivers/codex-items';
import { toMessages } from '../src/agent/parts';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';

const entry = (type: 'user' | 'assistant', uuid: string, content: unknown) => ({
  type,
  uuid,
  parent_tool_use_id: null,
  timestamp: '2026-12-22T10:00:00.000Z',
  message: { content },
});

const backgroundResult = (taskId: string, file: string) =>
  `Command running in background with ID: ${taskId}. Output is being written to: ${file}. You will be notified when it completes.`;

const folders: string[] = [];
async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), 'claude-tasks-'));
  folders.push(made);
  return made;
}
afterEach(async () => {
  forgetSecrets();
  await Promise.all(folders.splice(0).map((one) => rm(one, { recursive: true, force: true })));
});

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

describe('a background shell in the transcript', () => {
  it('shows as a background part that a task notification ends', () => {
    const messages = toMessages([
      entry('user', 'u1', 'start the server'),
      entry('assistant', 'a1', [
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm dev', run_in_background: true } },
      ]),
      entry('user', 'u2', [
        { type: 'tool_result', tool_use_id: 't1', content: backgroundResult('b1', '/tmp/x/b1.output') },
      ]),
      entry('assistant', 'a2', [{ type: 'text', text: 'It is starting.' }]),
      entry(
        'user',
        'u3',
        '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>t1</tool-use-id>\n<output-file>/tmp/x/b1.output</output-file>\n<status>failed</status>\n<summary>Background command "pnpm dev" failed (exit code 1)</summary>\n</task-notification>',
      ),
      entry('assistant', 'a3', [{ type: 'text', text: 'It stopped.' }]),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user', 'agent']);
    expect(messages[1]?.parts).toEqual([
      { kind: 'background', task_id: 'b1', command: 'pnpm dev', output: '', status: 'failed' },
      { kind: 'text', text: 'It is starting.' },
      { kind: 'text', text: 'It stopped.' },
    ]);
  });

  it('reads what the shell printed from its output file', async () => {
    const root = await folder();
    const tasks = path.join(root, '-work', 'sdk-1', 'tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'b1.output'), 'listening on 4555\n');
    const [message] = await withBackgroundOutput(
      [
        {
          id: 'a1',
          role: 'agent',
          status: 'done',
          created_at: '2026-12-22T10:00:00.000Z',
          parts: [{ kind: 'background', task_id: 'b1', command: 'pnpm dev', output: '', status: 'running' }],
        },
      ],
      'sdk-1',
      root,
    );
    expect(message?.parts[0]).toMatchObject({ kind: 'background', output: 'listening on 4555\n' });
  });
});

describe('a todo list', () => {
  it("is Claude Code's TodoWrite", () => {
    const messages = toMessages([
      entry('user', 'u1', 'plan it'),
      entry('assistant', 'a1', [
        {
          type: 'tool_use',
          id: 't1',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: 'Read the code', status: 'completed', activeForm: 'Reading' },
              { content: 'Write the fix', status: 'in_progress', activeForm: 'Writing' },
            ],
          },
        },
      ]),
    ]);
    expect(messages[1]?.parts).toEqual([
      {
        kind: 'todos',
        items: [
          { text: 'Read the code', status: TodoStatus.Completed },
          { text: 'Write the fix', status: TodoStatus.InProgress },
        ],
      },
    ]);
  });

  it("is Codex's plan update", () => {
    expect(
      todosOfPlan({
        threadId: 'th',
        turnId: 'tu',
        plan: [
          { step: 'Find the bug', status: 'completed' },
          { step: 'Fix it', status: 'inProgress' },
          { step: 'Test it', status: 'pending' },
        ],
      }),
    ).toEqual({
      kind: 'todos',
      items: [
        { text: 'Find the bug', status: TodoStatus.Completed },
        { text: 'Fix it', status: TodoStatus.InProgress },
        { text: 'Test it', status: TodoStatus.Pending },
      ],
    });
  });
});

describe('ClaudeTasks while a run goes', () => {
  const run = (): { parts: Part[] } => ({
    parts: [
      {
        kind: 'step',
        text: '$ pnpm test --watch',
        tool: {
          id: 't1',
          name: 'Bash',
          kind: ToolCallKind.Command,
          command: 'pnpm test --watch',
          status: ToolCallStatus.Completed,
        },
      },
    ],
  });

  it("shows a background shell's output as it prints, and its end", async () => {
    const file = path.join(await folder(), 'b1.output');
    await writeFile(file, '');
    const live = run();
    const changes: number[] = [];
    const tasks = new ClaudeTasks((_run, index) => changes.push(index), 5);
    tasks.toolResult(live, 't1', backgroundResult('b1', file));
    expect(live.parts[0]).toMatchObject({ kind: 'background', command: 'pnpm test --watch', status: 'running' });
    await appendFile(file, 'PASS one\n');
    await until(() => live.parts[0]?.kind === 'background' && live.parts[0].output === 'PASS one\n');
    await appendFile(file, 'FAIL two\n');
    await tasks.ended(live, { task_id: 'b1', status: 'failed' });
    expect(live.parts[0]).toMatchObject({ output: 'PASS one\nFAIL two\n', status: 'failed' });
    expect(changes.length).toBeGreaterThan(2);
    tasks.stop(live);
  });

  it('holds back the first half of a stored secret until the rest prints', async () => {
    rememberSecret('dummy-stored-secret');
    const file = path.join(await folder(), 'b1.output');
    await writeFile(file, 'key: dummy-sto');
    const live = run();
    const tasks = new ClaudeTasks(() => {}, 5);
    const output = () => (live.parts[0]?.kind === 'background' ? live.parts[0].output : '');
    tasks.toolResult(live, 't1', backgroundResult('b1', file));
    await until(() => output() !== '');
    expect(output()).toBe('key: ');
    await appendFile(file, 'red-secret\nnext: dummy-st');
    await until(() => output().includes('next'));
    expect(output()).toBe('key: [redacted]\nnext: ');
    // The task ends on words that only began like the secret.
    await tasks.ended(live, { task_id: 'b1', status: 'completed' });
    expect(output()).toBe('key: [redacted]\nnext: dummy-st');
    tasks.stop(live);
  });

  it('leaves a result that ran in the foreground as its step', () => {
    const live = run();
    new ClaudeTasks(() => {}).toolResult(live, 't1', 'ok');
    expect(live.parts[0]?.kind).toBe('step');
  });

  it("shows a workflow's phases and agents from its progress reports", async () => {
    const live: { parts: Part[] } = { parts: [] };
    const tasks = new ClaudeTasks(() => {});
    tasks.started(live, { task_id: 'w1', task_type: 'local_workflow', workflow_name: 'spec', description: 'Spec it' });
    tasks.progress(live, {
      task_id: 'w1',
      workflow_progress: [
        { type: 'workflow_phase', index: 0, title: 'Research' },
        { type: 'workflow_agent', index: 0, label: 'reader', state: 'start', phaseIndex: 0, startedAt: 1 },
        { type: 'workflow_agent', index: 1, label: 'writer', state: 'start', phaseIndex: 0 },
      ],
    } as { task_id: string });
    tasks.progress(live, {
      task_id: 'w1',
      workflow_progress: [{ type: 'workflow_agent', index: 0, label: 'reader', state: 'done' }],
    } as { task_id: string });
    await tasks.ended(live, { task_id: 'w1', status: 'completed' });
    expect(live.parts).toEqual([
      {
        kind: 'workflow',
        task_id: 'w1',
        name: 'spec',
        status: 'done',
        phases: [{ index: 0, title: 'Research' }],
        agents: [
          { index: 0, label: 'reader', state: 'completed', phase: 0 },
          { index: 1, label: 'writer', state: 'queued', phase: 0 },
        ],
      },
    ]);
  });
});
