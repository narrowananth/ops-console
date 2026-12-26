import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Message } from '@ops-console/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Transcripts } from '../src/agent/transcripts';
import { removeDir, tempDir } from './helpers';

const SESSION = '7b0c5a52-6d0e-4a55-8a53-0c8f5f2f9a11';

let configDir: string;
let file: string;
let parent: string | null;
let written: number;

beforeEach(async () => {
  configDir = await tempDir('ops-console-compaction-');
  const folder = path.join(configDir, 'projects', '-work-app');
  await mkdir(folder, { recursive: true });
  file = path.join(folder, `${SESSION}.jsonl`);
  await writeFile(file, '');
  parent = null;
  written = 0;
});

afterEach(async () => {
  await removeDir(configDir);
});

/** One entry after the last, as Claude Code writes it; gives its uuid. */
async function write(fields: Record<string, unknown>): Promise<string> {
  const uuid = crypto.randomUUID();
  const timestamp = new Date(Date.UTC(2026, 9, 30, 10, 0, written++)).toISOString();
  const entry = { parentUuid: parent, isSidechain: false, uuid, timestamp, sessionId: SESSION, ...fields };
  await appendFile(file, `${JSON.stringify(entry)}\n`);
  parent = uuid;
  return uuid;
}

const say = (type: 'user' | 'assistant', text: string) =>
  write({ type, message: { role: type, content: [{ type: 'text', text }] } });

async function turn(name: string): Promise<string> {
  await say('user', `question ${name}`);
  return say('assistant', `answer ${name}`);
}

/** The operator steers the run: the message joins it, and the queue says the agent took it. */
async function steer(prompt: string): Promise<void> {
  const id = crypto.randomUUID();
  await write({ type: 'attachment', attachment: { type: 'queued_command', prompt, source_uuid: id, delivery_id: id } });
  const taken = { type: 'queue-operation', operation: 'remove', reason: 'absorbed_mid_turn', deliveryId: id };
  await appendFile(file, `${JSON.stringify({ ...taken, commandUuid: id, sessionId: SESSION })}\n`);
}

/** Claude Code compacts: a boundary with no parent, then the summary it goes on from. */
async function compact(preserved: string[] = []): Promise<void> {
  await write({
    type: 'system',
    subtype: 'compact_boundary',
    content: 'Conversation compacted',
    logicalParentUuid: parent,
    parentUuid: null,
    compactMetadata: { trigger: 'auto', preTokens: 1000, preservedMessages: { uuids: preserved } },
  });
  await write({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'Summary of the work.' } });
}

const read = (transcripts: Transcripts) => transcripts.messages(SESSION, '/work/app', configDir, undefined, null);
const said = (messages: Message[]) =>
  messages.flatMap((message) => message.parts.flatMap((part) => ('text' in part ? [part.text] : [])));

const COMPACTED = 'Compacted the conversation';

describe('a compacted conversation', () => {
  it('keeps every message from before each compaction, with a step where it happened', async () => {
    await turn('one');
    await compact();
    await turn('two');
    await compact();
    await turn('three');

    expect(said(await read(new Transcripts()))).toEqual([
      'question one',
      'answer one',
      COMPACTED,
      'question two',
      'answer two',
      COMPACTED,
      'question three',
      'answer three',
    ]);
  });

  it('shows a message the compaction kept once, where it was said', async () => {
    await turn('one');
    const kept = await turn('two');
    await compact([kept]);
    await turn('three');

    expect(said(await read(new Transcripts()))).toEqual([
      'question one',
      'answer one',
      'question two',
      'answer two',
      COMPACTED,
      'question three',
      'answer three',
    ]);
  });

  it('keeps them as the file grows, across a compaction between two reads', async () => {
    const transcripts = new Transcripts();
    await turn('one');
    expect(said(await read(transcripts))).toEqual(['question one', 'answer one']);
    await compact();
    await turn('two');
    const before = ['question one', 'answer one', COMPACTED, 'question two', 'answer two'];
    expect(said(await read(transcripts))).toEqual(before);
    await turn('three');
    expect(said(await read(transcripts))).toEqual([...before, 'question three', 'answer three']);
    await compact();
    await turn('four');
    expect(said(await read(transcripts))).toEqual([
      ...before,
      'question three',
      'answer three',
      COMPACTED,
      'question four',
      'answer four',
    ]);
  });

  it('keeps them when the last thing before a compaction was a Steer', async () => {
    await turn('one');
    await compact();
    await turn('two');
    await steer('steer two');
    await compact();
    await turn('three');

    expect(said(await read(new Transcripts()))).toEqual([
      'question one',
      'answer one',
      COMPACTED,
      'question two',
      'answer two',
      'steer two',
      COMPACTED,
      'question three',
      'answer three',
    ]);
  });

  it('follows a conversation that went on from a message before the compaction', async () => {
    const first = await turn('one');
    await turn('two');
    await compact();
    await turn('three');
    parent = first;
    await turn('four');

    expect(said(await read(new Transcripts()))).toEqual(['question one', 'answer one', 'question four', 'answer four']);
  });

  it('forks from a reply before the compaction', async () => {
    const transcripts = new Transcripts();
    await turn('one');
    await turn('two');
    await compact();
    await turn('three');
    const first = (await read(transcripts)).find((message) => message.role === 'agent');
    const forked = await transcripts.fork(SESSION, '/work/app', configDir, first?.id ?? '', null);
    const copy = await transcripts.messages(forked ?? '', '/work/app', configDir, undefined, null);
    expect(said(copy)).toEqual(['question one', 'answer one']);
  });
});
