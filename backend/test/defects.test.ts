import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { heapSnapshotSchema } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { takeHeapSnapshot, watchDefects } from '../src/common/defects';
import { rotateLog } from '../src/common/log-rotation';
import { startTestDaemon, type TestDaemon, tempDir } from './helpers';

const stops: (() => void)[] = [];
const running: TestDaemon[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe('watchDefects', () => {
  it('logs an unhandled rejection once by its text and keeps the process running', async () => {
    const logged: string[] = [];
    stops.push(watchDefects((message) => logged.push(message)));
    const stray = () => Promise.reject(new Error('stray promise'));
    for (let n = 0; n < 2; n++) stray();
    Promise.reject('plain text');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(logged.filter((line) => line.includes('stray promise'))).toHaveLength(1);
    expect(logged.some((line) => line.startsWith('unhandled rejection: plain text'))).toBe(true);
  });

  it('logs an uncaught exception before Node stops the process', () => {
    const logged: string[] = [];
    stops.push(watchDefects((message) => logged.push(message)));
    (process.emit as (event: string, ...args: unknown[]) => boolean)(
      'uncaughtExceptionMonitor',
      new Error('thrown'),
      'uncaughtException',
    );
    expect(logged[0]).toMatch(/^uncaught exception, stopping: Error: thrown/);
  });
});

describe('takeHeapSnapshot', () => {
  it('writes a .heapsnapshot file into the folder', async () => {
    const dir = path.join(await tempDir(), 'logs');
    const file = await takeHeapSnapshot(dir, new Date('2026-12-22T10:00:00Z'));
    expect(path.dirname(file)).toBe(dir);
    expect(path.basename(file)).toMatch(/^ops-console-2026-12-22T10-00-00-000Z-\d+\.heapsnapshot$/);
    expect((await stat(file)).size).toBeGreaterThan(0);
  }, 60_000);
});

describe('POST /api/diagnostics/heap-snapshots', () => {
  it('writes a snapshot to the logs folder and says where', async () => {
    const dataDir = await tempDir();
    const daemon = await startTestDaemon({ dataDir });
    running.push(daemon);
    const res = await request(daemon.url)
      .post('/api/diagnostics/heap-snapshots')
      .set('Authorization', `Bearer ${daemon.token}`);
    expect(res.status).toBe(201);
    const snapshot = heapSnapshotSchema.parse(res.body.data);
    expect(path.dirname(snapshot.path)).toBe(path.join(dataDir, 'logs'));
    expect(snapshot.bytes).toBeGreaterThan(0);
    expect(await readdir(path.join(dataDir, 'logs'))).toContain(path.basename(snapshot.path));
  }, 60_000);
});

describe('rotateLog', () => {
  it('leaves a small log alone', async () => {
    const file = path.join(await tempDir(), 'daemon.log');
    await writeFile(file, 'short\n');
    expect(await rotateLog(file, 100, 3)).toBe(false);
    expect(await readdir(path.dirname(file))).toEqual(['daemon.log']);
  });

  it('copies a large log to .1, cuts it to nothing, shifts older copies and drops the oldest', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'daemon.log');
    await writeFile(`${file}.1`, 'one');
    await writeFile(`${file}.2`, 'two');
    await writeFile(`${file}.3`, 'three');
    await writeFile(file, 'x'.repeat(200));
    expect(await rotateLog(file, 100, 3)).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('');
    expect(await readFile(`${file}.1`, 'utf8')).toBe('x'.repeat(200));
    expect(await readFile(`${file}.2`, 'utf8')).toBe('one');
    expect(await readFile(`${file}.3`, 'utf8')).toBe('two');
    expect((await readdir(dir)).sort()).toEqual(['daemon.log', 'daemon.log.1', 'daemon.log.2', 'daemon.log.3']);
  });

  it('treats a missing log as small', async () => {
    expect(await rotateLog(path.join(await tempDir(), 'none.log'), 100, 3)).toBe(false);
  });
});
