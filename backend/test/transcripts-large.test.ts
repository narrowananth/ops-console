import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Transcripts } from '../src/agent/transcripts';
import { removeDir, tempDir } from './helpers';

const SESSION = '3f6c1f60-0a52-4a0f-9a68-1f1d0e0b1c11';
/** A long Session's transcript, about 10 MB: 2,000 turns, each a prompt and a reply with a tool result. */
const TURNS = 2000;

let configDir: string;
let folder: string;

function transcriptText(): string {
  const lines: string[] = [];
  let parent: string | null = null;
  const entry = (type: 'user' | 'assistant', content: unknown) => {
    const uuid = crypto.randomUUID();
    lines.push(
      JSON.stringify({
        parentUuid: parent,
        isSidechain: false,
        type,
        message: { role: type, content },
        uuid,
        timestamp: new Date(Date.UTC(2026, 9, 30, 10, 0, lines.length)).toISOString(),
        sessionId: SESSION,
      }),
    );
    parent = uuid;
  };
  for (let turn = 0; turn < TURNS; turn++) {
    entry('user', [{ type: 'text', text: `question ${turn}` }]);
    entry('assistant', [
      { type: 'text', text: `answer ${turn} ${'x'.repeat(600)}` },
      { type: 'tool_use', id: `tool_${turn}`, name: 'Read', input: { file_path: `/src/file-${turn}.ts` } },
    ]);
    entry('user', [{ type: 'tool_result', tool_use_id: `tool_${turn}`, content: 'line of output\n'.repeat(250) }]);
  }
  return `${lines.join('\n')}\n`;
}

beforeAll(async () => {
  configDir = await tempDir('ops-console-transcript-');
  folder = path.join(configDir, 'projects', '-work-app');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, `${SESSION}.jsonl`), transcriptText());
});

afterAll(async () => {
  await removeDir(configDir);
});

/** The thread's own CPU time, in milliseconds, which other programs on a busy machine do not add to. */
const threadMs = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/** What `work` used of the thread, and the most it used before anything else got a turn. */
async function turnsOf(work: Promise<unknown>): Promise<{ total: number; longest: number }> {
  const started = threadMs();
  let longest = 0;
  let going = true;
  let turn = threadMs();
  const tick = () => {
    const now = threadMs();
    longest = Math.max(longest, now - turn);
    turn = now;
    if (going) setImmediate(tick);
  };
  setImmediate(tick);
  await work;
  going = false;
  return { total: threadMs() - started, longest };
}

describe('a long transcript', () => {
  it('leaves the daemon turns for other requests while it is read', async () => {
    // Most of a long transcript is parsed and shows in no message, such as a tool's result a second time.
    const id = crypto.randomUUID();
    const result = JSON.stringify('line of output\n'.repeat(1000));
    const text = transcriptText().replaceAll('"isSidechain":false', `"isSidechain":false,"toolUseResult":${result}`);
    await writeFile(path.join(folder, `${id}.jsonl`), text);

    const { total, longest } = await turnsOf(new Transcripts().messages(id, '/work/app', configDir, undefined, null));
    expect(longest).toBeLessThan(total / 2);
  });

  it('is parsed once for reads that come together, each with what was written before it', async () => {
    const id = crypto.randomUUID();
    const file = path.join(folder, `${id}.jsonl`);
    await writeFile(file, transcriptText());
    let transcripts = new Transcripts();
    const read = () => transcripts.messages(id, '/work/app', configDir, undefined, null);

    const [first, second, third] = await Promise.all([read(), read(), read()]);
    expect(first).toHaveLength(TURNS * 2);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(await read()).toBe(first);

    const last = JSON.parse((await readFile(file, 'utf8')).trimEnd().split('\n').at(-1) ?? '');
    const late = {
      ...last,
      parentUuid: last.uuid,
      uuid: crypto.randomUUID(),
      message: { role: 'user', content: 'late' },
    };
    transcripts = new Transcripts();
    const early = read();
    await appendFile(file, `${JSON.stringify(late)}\n`);
    expect(await read()).toHaveLength(TURNS * 2 + 1);
    await early;
  });

  it('is not read again after other Sessions were, however large its file', async () => {
    const transcripts = new Transcripts();
    // Most of a long transcript's bytes are copies of the requests, which no message shows.
    const request = `${JSON.stringify({ type: 'api-request', body: 'x'.repeat(60 * 1024 * 1024) })}\n`;
    const others = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of others) await writeFile(path.join(folder, `${id}.jsonl`), request + transcriptText());
    const read = (id: string) => transcripts.messages(id, '/work/app', configDir, undefined, null);

    const first = await read(others[0] as string);
    await read(others[1] as string);
    expect(await read(others[0] as string)).toBe(first);
  });
});
