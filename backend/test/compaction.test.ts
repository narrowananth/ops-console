import { AGENT_RUNTIME_DEFAULTS, Agent, IdleCompaction } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { Compaction, IDLE_LEAD_MS, PROMPT_CACHE_MS } from '../src/agent/compaction';
import { SessionsService } from '../src/agent/sessions.service';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
async function start(change: Partial<typeof AGENT_RUNTIME_DEFAULTS>) {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  await api(daemon).patch('/settings', { agent_runtime: { ...AGENT_RUNTIME_DEFAULTS, ...change } });
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const idle = (daemon: AgentDaemon, id: string) =>
  until(
    () => daemon.app.get(SessionsService).get(id),
    (row) => row.state === 'idle',
    'the run to end',
  );

describe('idle compaction', () => {
  it('sends /compact to an idle conversation over 200,000 tokens two minutes before its cache expires, once', async () => {
    const daemon = await start({ idle_compaction: IdleCompaction.BeforeCacheExpires });
    const id = daemon.createSession();
    await converse(daemon, id, 'read the whole repo');
    const sessions = daemon.app.get(SessionsService);
    sessions.noteContext(id, Agent.Claude, 250_000);
    const finished = Date.parse(sessions.get(id).runFinishedAt ?? '');
    const compaction = daemon.app.get(Compaction);

    expect(await compaction.tick(finished + 60_000)).toEqual([]);
    expect(await compaction.tick(finished + PROMPT_CACHE_MS - IDLE_LEAD_MS + 1000)).toEqual([id]);
    await idle(daemon, id);
    expect(daemon.sdk.calls.at(-1)?.prompt).toBe('/compact');
    expect(daemon.sdk.calls).toHaveLength(2);
  });

  it('leaves a small conversation, an expired cache and a setting that is off alone', async () => {
    const daemon = await start({ idle_compaction: IdleCompaction.BeforeCacheExpires });
    const id = daemon.createSession();
    await converse(daemon, id, 'hi');
    const sessions = daemon.app.get(SessionsService);
    const finished = Date.parse(sessions.get(id).runFinishedAt ?? '');
    const compaction = daemon.app.get(Compaction);
    sessions.noteContext(id, Agent.Claude, 50_000);
    expect(await compaction.tick(finished + PROMPT_CACHE_MS - 60_000)).toEqual([]);
    sessions.noteContext(id, Agent.Claude, 250_000);
    expect(await compaction.tick(finished + PROMPT_CACHE_MS + 1000)).toEqual([]);
    await api(daemon).patch('/settings', { agent_runtime: AGENT_RUNTIME_DEFAULTS });
    expect(await compaction.tick(finished + PROMPT_CACHE_MS - 60_000)).toEqual([]);
  });
});

describe('background compaction', () => {
  it('prepares a compacted copy at 65% and starts the next run on it once the conversation nears the point', async () => {
    const daemon = await start({ background_compaction: true, auto_compact_window: 200_000 });
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    const sessions = daemon.app.get(SessionsService);
    const source = sessions.get(id).sdkSessionId;
    // 65% of 167,000 is 108,550.
    sessions.noteContext(id, Agent.Claude, 100_000);
    expect(await daemon.app.get(Compaction).prepare(id)).toBe(false);
    sessions.noteContext(id, Agent.Claude, 150_000);
    expect(await daemon.app.get(Compaction).prepare(id)).toBe(true);
    const compacting = daemon.sdk.calls.at(-1);
    expect(compacting?.prompt).toBe('/compact');
    const copy = sessions.get(id).preparedCopy;
    expect(copy).not.toBeNull();
    expect(compacting?.options.resume).toBe(copy);
    expect(sessions.get(id).sdkSessionId).toBe(source);

    await converse(daemon, id, 'second');
    // The run finishing may prepare the next copy at once, so its own call is the one to read.
    expect(daemon.sdk.calls.find((call) => call.prompt === 'second')?.options.resume).toBe(copy);
    expect(sessions.get(id).sdkSessionId).toBe(copy);
    expect(sessions.get(id).preparedCopy).not.toBe(copy);
  });

  it('drops a copy once the conversation moved on after it was made', async () => {
    const daemon = await start({ background_compaction: true, auto_compact_window: 200_000 });
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    const sessions = daemon.app.get(SessionsService);
    sessions.noteContext(id, Agent.Claude, 120_000);
    expect(await daemon.app.get(Compaction).prepare(id)).toBe(true);
    // No new copy after the next runs.
    await api(daemon).patch('/settings', {
      agent_runtime: { ...AGENT_RUNTIME_DEFAULTS, auto_compact_window: 200_000 },
    });
    // Under 85%: the run goes on the source, which then holds a newer turn than the copy.
    await converse(daemon, id, 'second');
    const source = sessions.get(id).sdkSessionId;
    expect(daemon.sdk.calls.at(-1)?.options.resume).toBe(source);
    sessions.noteContext(id, Agent.Claude, 160_000);
    await converse(daemon, id, 'third');
    expect(daemon.sdk.calls.at(-1)?.options.resume).toBe(source);
    expect(sessions.get(id).preparedCopy).toBeNull();
  });
});
