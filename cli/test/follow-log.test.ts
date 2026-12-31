import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { followLog } from '../src/follow-log';
import { tempDir } from './helpers';

const until = async (check: () => boolean) => {
  const deadline = Date.now() + 30_000;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
};

describe('following the log where there is no tail', () => {
  it('prints the last lines, then each line appended, and starts over when the log is cut short', async () => {
    const file = path.join(await tempDir(), 'daemon.log');
    await writeFile(file, `${Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join('\n')}\n`);
    let output = '';
    const stop = new AbortController();
    const following = followLog(file, 100, (text) => (output += text), stop.signal);

    await until(() => output.includes('line 150'));
    expect(output.split('\n').filter(Boolean)).toHaveLength(100);
    expect(output.startsWith('line 51\n')).toBe(true);

    await appendFile(file, 'started 1.0.0\n');
    await until(() => output.includes('started'));
    expect(output.endsWith('line 150\nstarted 1.0.0\n')).toBe(true);

    await writeFile(file, 'fresh\n');
    await until(() => output.includes('fresh'));
    expect(output.endsWith('fresh\n')).toBe(true);

    stop.abort();
    expect(await following).toBe(0);
  });
});
