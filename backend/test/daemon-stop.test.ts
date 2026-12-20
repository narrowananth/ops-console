import { existsSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonStop, STOP_REQUESTED_FILE } from '../src/common/daemon-stop';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe('the daemon stopping itself when asked', () => {
  it('answers 202, leaves stop-requested in the data folder, logs it and then runs its graceful stop', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    let stops = 0;
    daemon.app.get(DaemonStop).onStop(() => {
      stops += 1;
    });

    expect((await request(daemon.url).post('/api/daemon/stop')).status).toBe(401);
    expect(stops).toBe(0);

    const answer = await api(daemon).post('/daemon/stop');
    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ data: { stopping: true } });
    expect(existsSync(path.join(daemon.dataDir, STOP_REQUESTED_FILE))).toBe(true);
    await until(
      () => stops,
      (count) => count === 1,
      'the stop',
    );
    const log = (await api(daemon).get('/action-log')).body.data as { command: string; outcome: string }[];
    expect(log).toEqual([expect.objectContaining({ command: 'stop the Ops Console daemon', outcome: 'ok' })]);
  });
});
