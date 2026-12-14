import { afterEach, describe, expect, it } from 'vitest';
import { watchLoopLag } from '../src/common/loop-lag';
import { until } from './agent-fixtures';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** Holds the daemon's thread, as synchronous work does; to the delay monitor a Mac asleep looks the same. */
function hold(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy
  }
}

describe('the stall warning', () => {
  it('warns of a stall while the Mac was awake', async () => {
    const warned: string[] = [];
    stops.push(watchLoopLag((message) => warned.push(message), { everyMs: 1_000, lastSleep: async () => null }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    hold(400);
    await until(
      () => warned,
      (list) => list.length > 0,
      'the warning',
    );
    expect(warned[0]).toMatch(/^the daemon stalled for \d+ ms/);
  });

  it('says nothing when the Mac slept in that window', async () => {
    const warned: string[] = [];
    let checked = 0;
    stops.push(
      watchLoopLag((message) => warned.push(message), {
        everyMs: 1_000,
        lastSleep: async () => {
          checked += 1;
          return Date.now() - 500;
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    hold(400);
    await until(
      () => checked,
      (count) => count > 0,
      'the sleep read',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(warned).toEqual([]);
  });
});
