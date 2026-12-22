import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Transcripts } from '../src/agent/transcripts';
import { removeDir, tempDir } from './helpers';

const SESSION = '5b0e2a8c-1d3f-4c6e-9a7b-2c4d6e8f0a12';
const AGENT = 'a1b2c3d4';

let configDir: string;

const line = (type: 'user' | 'assistant', uuid: string, parent: string | null, content: unknown) =>
  JSON.stringify({
    parentUuid: parent,
    isSidechain: true,
    agentId: AGENT,
    type,
    message: { role: type, content },
    uuid,
    timestamp: new Date(Date.UTC(2026, 11, 22, 9, 0, 0)).toISOString(),
    sessionId: SESSION,
  });

beforeAll(async () => {
  configDir = await tempDir('ops-console-subagent-');
  const folder = path.join(configDir, 'projects', '-work-app');
  await mkdir(path.join(folder, SESSION, 'subagents'), { recursive: true });
  await writeFile(
    path.join(folder, `${SESSION}.jsonl`),
    `${line('user', 'u0', null, [{ type: 'text', text: 'look around' }]).replace('"isSidechain":true', '"isSidechain":false')}\n`,
  );
  await writeFile(
    path.join(folder, SESSION, 'subagents', `agent-${AGENT}.jsonl`),
    [
      line('user', 's1', null, [{ type: 'text', text: 'Find the failing route' }]),
      line('assistant', 's2', 's1', [{ type: 'text', text: 'The route is /orders' }]),
      'not json',
      JSON.stringify({ type: 'summary', summary: 'skipped' }),
    ].join('\n'),
  );
});

afterAll(async () => {
  await removeDir(configDir);
});

describe("a subagent's transcript", () => {
  it('reads the task and the reply from the file beside the conversation', async () => {
    const said = await new Transcripts().subagentMessages(SESSION, configDir, AGENT, null);
    const text = JSON.stringify(said);
    expect(said?.map((message) => message.role)).toEqual(['user', 'agent']);
    expect(text).toContain('Find the failing route');
    expect(text).toContain('The route is /orders');
  });

  it('is null for a subagent that left no file, or an id that could leave the folder', async () => {
    const transcripts = new Transcripts();
    expect(await transcripts.subagentMessages(SESSION, configDir, 'nope', null)).toBeNull();
    expect(await transcripts.subagentMessages(SESSION, configDir, '../x', null)).toBeNull();
  });
});
