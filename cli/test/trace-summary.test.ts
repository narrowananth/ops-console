import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { INVALID_DURATION } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { traceSummary } from '../src/trace';
import { tempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const line = (name: string, durationMs: number, endMs: number, extra: object = {}) =>
  JSON.stringify({ name, durationMs, endTimeUnixNano: `${BigInt(endMs) * 1_000_000n}`, ...extra });

async function dataDir(files: Record<string, string[]>): Promise<string> {
  const dir = await tempDir('trace-');
  dirs.push(dir);
  await mkdir(path.join(dir, 'traces'));
  for (const [name, lines] of Object.entries(files)) {
    await writeFile(path.join(dir, 'traces', name), `${lines.join('\n')}\n`);
  }
  return dir;
}

async function summary(args: string[], dir: string, env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await traceSummary(
    ['summary', ...args],
    env,
    dir,
    (text) => out.push(text),
    (text) => err.push(text),
    NOW,
  );
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('ops-console trace summary', () => {
  it('reads the rotated files and the active one, busiest span first, with p50, p90 and the outcomes', async () => {
    const dir = await dataDir({
      'daemon.trace.ndjson.1': [line('GET /api/sessions', 10, NOW - 120_000), line('run', 5000, NOW - 110_000)],
      'daemon.trace.ndjson': [
        line('GET /api/sessions', 30, NOW - 60_000),
        line('GET /api/sessions', 2500, NOW - 1000, { status: { code: '2', message: 'internal' } }),
        line('run', 90_000, NOW - 500, { exit: { _tag: 'Interrupted' } }),
        'not json',
      ],
    });
    const { code, out } = await summary([], dir);
    expect(code).toBe(0);
    expect(out).toMatch(/^5 spans ended from .* \(2\.0 min\)\.$/m);
    expect(out).toMatch(/^span +count +\/min +p50 +p90 +max +interrupted +failed$/m);
    expect(out).toMatch(/^GET \/api\/sessions +3 +1\.5 +30ms +2\.5s +2\.5s +0 +1$/m);
    expect(out).toMatch(/^run +2 +1\.1 +5\.0s +90\.0s +90\.0s +1 +0$/m);
    expect(out).toContain('1 lines could not be read.');
    expect(out.indexOf('GET /api/sessions')).toBeLessThan(out.indexOf('\nrun'));
  });

  it('keeps spans that ended in the --since window, and cuts to --limit', async () => {
    const dir = await dataDir({
      'daemon.trace.ndjson': [
        line('old', 1, NOW - 3 * 3_600_000),
        line('a', 1, NOW - 60_000),
        line('b', 1, NOW - 1000),
      ],
    });
    const recent = await summary(['--since', '30m', '--limit', '1'], dir);
    expect(recent.out).toMatch(/^2 spans ended/m);
    expect(recent.out).not.toMatch(/^old /m);
    expect(recent.out).toContain('1 more span names. Use --limit to show more.');
    const words = await summary(['--since', '15 minutes'], dir);
    expect(words.code).toBe(0);
  });

  it('prints a control character in a span name as its code', async () => {
    const dir = await dataDir({
      'daemon.trace.ndjson': [line('GET /a\u001b]0;pwned\u0007\u009b2J\nb', 1, NOW - 1000)],
    });
    expect((await summary([], dir)).out).toMatch(/^GET \/a\\u001b\]0;pwned\\u0007\\u009b2J b +1 /m);
  });

  it('refuses a duration it cannot read and a bad limit, and says when there are no trace files', async () => {
    const dir = await dataDir({});
    expect(await summary(['--since', 'soon'], dir)).toMatchObject({ code: 2, err: INVALID_DURATION });
    expect((await summary(['--limit', '0'], dir)).code).toBe(2);
    expect((await summary(['--bogus', '1'], dir)).code).toBe(2);
    expect(await summary([], dir)).toMatchObject({ code: 0, out: `No trace files in ${path.join(dir, 'traces')}.` });
  });

  it('reads another data folder with --base-dir', async () => {
    const other = await dataDir({ 'daemon.trace.ndjson': [line('x', 1, NOW - 1000)] });
    const empty = await dataDir({});
    expect((await summary(['--base-dir', other], empty)).out).toMatch(/^1 spans ended/m);
  });
});
