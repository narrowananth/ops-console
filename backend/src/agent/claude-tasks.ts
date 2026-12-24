import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Message, type Part, TOOL_OUTPUT_LIMIT } from '@ops-console/shared';
import { z } from 'zod';
import { maskSecrets, SecretStream } from '../secrets/secret-values';

type BackgroundPart = Extract<Part, { kind: 'background' }>;
type WorkflowPart = Extract<Part, { kind: 'workflow' }>;
type TaskStatus = BackgroundPart['status'];

/** How often a running task's output file is read again. */
const POLL_MS = 250;
/** Bytes read from the end of an output file; the part keeps only its tail anyway. */
const READ_BYTES = 256 * 1024;
/** Claude Code's task type for a workflow run. */
const WORKFLOW_TASK = 'local_workflow';

const BACKGROUND_RESULT =
  /^Command running in background with ID: (\S+?)\. Output is being written to: (.+?\.output)\./;

/** The task a Bash call's result says it left running in the background; null for any other result. */
export function backgroundStartOf(result: string): { taskId: string; outputFile: string } | null {
  const found = BACKGROUND_RESULT.exec(result.trim());
  return found ? { taskId: found[1] ?? '', outputFile: found[2] ?? '' } : null;
}

const NOTIFICATION_STATUS: Record<string, TaskStatus> = {
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
  killed: 'stopped',
};

/** The end of a background task, from the `<task-notification>` Claude Code writes as a user entry. */
export function taskNotificationOf(
  text: string,
): { taskId: string; toolUseId: string | null; outputFile: string | null; status: TaskStatus } | null {
  if (!/^\s*<task-notification>/.test(text)) return null;
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? null;
  const taskId = tag('task-id');
  const status = tag('status');
  if (taskId === null || status === null) return null;
  return {
    taskId,
    toolUseId: tag('tool-use-id'),
    outputFile: tag('output-file'),
    status: NOTIFICATION_STATUS[status] ?? 'stopped',
  };
}

/**
 * The last `TOOL_OUTPUT_LIMIT` characters of `masked`, where a command's latest lines and its errors are. Its secrets
 * are masked already, as a mask misses one that was cut short.
 */
export const outputTail = (masked: string) => masked.slice(-TOOL_OUTPUT_LIMIT);

const AGENT_STATES: Record<string, WorkflowPart['agents'][number]['state']> = {
  queued: 'queued',
  start: 'running',
  done: 'completed',
  error: 'failed',
};

const count = z.number().int().nonnegative();
const progressEntrySchema = z.union([
  z.object({ type: z.literal('workflow_phase'), index: count, title: z.string() }),
  z.object({
    type: z.literal('workflow_agent'),
    index: count,
    label: z.string(),
    state: z.string().optional(),
    phaseIndex: count.optional(),
    startedAt: z.number().optional(),
  }),
  z.object({ type: z.string() }),
]);
const progressSchema = z.object({ workflow_progress: z.array(z.unknown()) });

/**
 * A workflow part with a progress report merged in: phases and agents by index, the report's state winning. Claude
 * marks an agent `start` when it is scheduled; it runs only once it has a start time. Null when the message carries no
 * report.
 */
export function mergeWorkflowProgress(part: WorkflowPart, message: unknown): WorkflowPart | null {
  const report = progressSchema.safeParse(message);
  if (!report.success || report.data.workflow_progress.length === 0) return null;
  const phases = new Map(part.phases.map((phase) => [phase.index, phase]));
  const agents = new Map(part.agents.map((agent) => [agent.index, agent]));
  for (const raw of report.data.workflow_progress) {
    const entry = progressEntrySchema.safeParse(raw).data;
    if (entry?.type === 'workflow_phase' && 'title' in entry)
      phases.set(entry.index, { index: entry.index, title: entry.title });
    if (entry?.type === 'workflow_agent' && 'label' in entry) {
      const said = entry.state ?? '';
      const state = said === 'start' && entry.startedAt === undefined ? 'queued' : (AGENT_STATES[said] ?? 'running');
      agents.set(entry.index, {
        index: entry.index,
        label: entry.label,
        state,
        phase: entry.phaseIndex ?? agents.get(entry.index)?.phase ?? null,
      });
    }
  }
  const byIndex = <T extends { index: number }>(items: Iterable<T>) => [...items].sort((a, b) => a.index - b.index);
  return { ...part, phases: byIndex(phases.values()), agents: byIndex(agents.values()) };
}

/**
 * Claude Code's per-user folder for task output files: `/tmp` on macOS, whatever its build ignores; the temp folder
 * elsewhere. Null on Windows, where the folder has no user id.
 */
export function claudeTaskRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  const base = env.CLAUDE_CODE_TMPDIR?.trim() || (process.platform === 'darwin' ? '/tmp' : os.tmpdir());
  return path.join(base, `claude-${uid}`);
}

/** The end of an output file from `from` on, and the size it was read to; null when the file cannot be read. */
async function readFrom(file: string, from: number): Promise<{ text: string; size: number; reset: boolean } | null> {
  const info = await stat(file).catch(() => null);
  if (info === null) return null;
  const reset = info.size < from;
  const offset = reset ? 0 : from;
  if (info.size === offset) return { text: '', size: offset, reset };
  const start = Math.max(offset, info.size - READ_BYTES);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return {
      text: buffer.subarray(0, bytesRead).toString('utf8'),
      size: start + bytesRead,
      reset: reset || start > offset,
    };
  } finally {
    await handle.close();
  }
}

/** Fills in the output of each background part from its task's output file, where Claude Code left one. */
export async function withBackgroundOutput(
  messages: Message[],
  sdkSessionId: string,
  root: string | null = claudeTaskRoot(),
): Promise<Message[]> {
  if (root === null || !messages.some((message) => message.parts.some((part) => part.kind === 'background')))
    return messages;
  const projects = await readdir(root).catch(() => [] as string[]);
  const fileOf = async (taskId: string) => {
    for (const project of projects) {
      const file = path.join(root, project, sdkSessionId, 'tasks', `${taskId}.output`);
      if (
        await stat(file).then(
          () => true,
          () => false,
        )
      )
        return file;
    }
    return null;
  };
  return Promise.all(
    messages.map(async (message) => {
      if (!message.parts.some((part) => part.kind === 'background')) return message;
      const parts = await Promise.all(
        message.parts.map(async (part) => {
          if (part.kind !== 'background') return part;
          const file = await fileOf(part.task_id);
          const read = file === null ? null : await readFrom(file, 0);
          if (read === null) return part;
          // A running task may have printed only the first half of a secret so far.
          const masked = part.status === 'running' ? new SecretStream().push(read.text) : maskSecrets(read.text);
          return { ...part, output: outputTail(masked) };
        }),
      );
      return { ...message, parts };
    }),
  );
}

/** What the tracker needs of a run: its parts, and a way to say one changed. */
type TaskRun = { parts: Part[] };

type Tail = {
  file: string;
  offset: number;
  timer: NodeJS.Timeout | null;
  reading: Promise<void>;
  output: SecretStream;
};

/**
 * The live side of Claude Code's background work in a run: a shell the agent left running shows what it prints as it
 * prints it, and a workflow shows its phases and agents as its progress reports arrive. Claude Code sends a shell's
 * output only when it ends, so the tracker reads the task's output file.
 */
export class ClaudeTasks<R extends TaskRun = TaskRun> {
  private readonly tails = new WeakMap<R, Map<string, Tail>>();

  constructor(
    private readonly changed: (run: R, index: number) => void,
    private readonly pollMs = POLL_MS,
  ) {}

  /**
   * A Bash call's result: when it says the command went to the background, its step becomes a background part and its
   * output file is read until the task ends or the run does.
   */
  toolResult(run: R, callId: string, result: string): void {
    const started = backgroundStartOf(result);
    if (started === null) return;
    const index = run.parts.findIndex((part) => part.kind === 'step' && part.tool?.id === callId);
    const step = run.parts[index];
    if (step?.kind !== 'step') return;
    run.parts[index] = {
      kind: 'background',
      task_id: started.taskId,
      command: step.tool?.command ?? step.text.replace(/^\$ /, ''),
      output: '',
      status: 'running',
    };
    this.changed(run, index);
    this.follow(run, started.taskId, started.outputFile);
  }

  /** A task started: a workflow gets its part. */
  started(run: R, message: { task_id: string; task_type?: string; workflow_name?: string; description: string }): void {
    if (message.task_type !== WORKFLOW_TASK || this.indexOf(run, message.task_id) >= 0) return;
    const index =
      run.parts.push({
        kind: 'workflow',
        task_id: message.task_id,
        name: message.workflow_name ?? message.description,
        status: 'running',
        phases: [],
        agents: [],
      }) - 1;
    this.changed(run, index);
  }

  /** A task's progress: a workflow's report updates its phases and agents. */
  progress(run: R, message: { task_id: string }): void {
    const index = this.indexOf(run, message.task_id);
    const part = run.parts[index];
    if (part?.kind !== 'workflow') return;
    const merged = mergeWorkflowProgress(part, message);
    if (merged === null) return;
    run.parts[index] = merged;
    this.changed(run, index);
  }

  /** A task ended: its part takes the end state, and a shell's output gets its last read. */
  async ended(
    run: R,
    message: { task_id: string; status: 'completed' | 'failed' | 'stopped'; output_file?: string },
  ): Promise<void> {
    const index = this.indexOf(run, message.task_id);
    const part = run.parts[index];
    if (part?.kind !== 'background' && part?.kind !== 'workflow') return;
    const status: TaskStatus =
      message.status === 'completed' ? 'done' : message.status === 'failed' ? 'failed' : 'stopped';
    const tail = this.tails.get(run)?.get(message.task_id);
    if (tail) {
      if (tail.timer !== null) clearTimeout(tail.timer);
      tail.timer = null;
      await tail.reading;
      await this.read(run, message.task_id, tail);
      this.tails.get(run)?.delete(message.task_id);
    }
    const now = run.parts[index];
    if (now?.kind !== 'background' && now?.kind !== 'workflow') return;
    run.parts[index] =
      now.kind === 'background' && tail
        ? { ...now, status, output: outputTail(now.output + tail.output.end()) }
        : { ...now, status };
    this.changed(run, index);
  }

  /** The run ended: its output files are no longer read. Parts keep the state they had. */
  stop(run: R): void {
    for (const tail of this.tails.get(run)?.values() ?? []) {
      if (tail.timer !== null) clearTimeout(tail.timer);
      tail.timer = null;
    }
    this.tails.delete(run);
  }

  private indexOf(run: R, taskId: string): number {
    return run.parts.findIndex(
      (part) => (part.kind === 'background' || part.kind === 'workflow') && part.task_id === taskId,
    );
  }

  private follow(run: R, taskId: string, file: string): void {
    let tails = this.tails.get(run);
    if (!tails) {
      tails = new Map();
      this.tails.set(run, tails);
    }
    const tail: Tail = { file, offset: 0, timer: null, reading: Promise.resolve(), output: new SecretStream() };
    tails.set(taskId, tail);
    const tick = () => {
      tail.reading = this.read(run, taskId, tail).finally(() => {
        if (tail.timer !== null) tail.timer = setTimeout(tick, this.pollMs).unref();
      });
    };
    tail.timer = setTimeout(tick, 0).unref();
  }

  private async read(run: R, taskId: string, tail: Tail): Promise<void> {
    const read = await readFrom(tail.file, tail.offset).catch(() => null);
    if (read === null || (read.text === '' && !read.reset)) return;
    tail.offset = read.size;
    const index = this.indexOf(run, taskId);
    const part = run.parts[index];
    if (part?.kind !== 'background') return;
    if (read.reset) tail.output = new SecretStream();
    const masked = tail.output.push(read.text);
    run.parts[index] = { ...part, output: outputTail(read.reset ? masked : part.output + masked) };
    this.changed(run, index);
  }
}
