import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readScripts } from '../src/processes/scripts';
import { cpuTime, removeDir, tempDir } from './helpers';

let folder = '';
beforeEach(async () => {
  folder = await tempDir();
});
afterEach(() => removeDir(folder));

const read = async () => (await readScripts(folder)).scripts.map(({ id, command }) => [id, command]);

describe('readScripts', () => {
  it('reads the rules of a Makefile and a justfile with the first line of each', async () => {
    await writeFile(
      path.join(folder, 'Makefile'),
      'CC := gcc\n.PHONY: build\nbuild test : deps\n\t  go build ./...  \nurl = http://example.com\nlint:\r\n  biome\r\n%.o: %.c\n',
    );
    await writeFile(path.join(folder, 'justfile'), 'dev port="1":\n  vite\nmode := "x"\nclean:\n');
    expect(await read()).toEqual([
      ['Makefile:build', 'go build ./...'],
      ['Makefile:test', 'go build ./...'],
      ['Makefile:lint', 'biome'],
      ['justfile:dev', 'vite'],
      ['justfile:clean', ''],
    ]);
  });

  it('reads a file with long runs of spaces in a moment', async () => {
    const run = ' '.repeat(100_000);
    await writeFile(path.join(folder, 'Makefile'), `build:\n  ${run}\r\ntest${run}x\n`);
    await writeFile(path.join(folder, 'justfile'), `dev${run}x\n`);
    let found: unknown;
    expect(
      await cpuTime(async () => {
        found = await read();
      }),
    ).toBeLessThan(1000);
    expect(found).toEqual([['Makefile:build', '']]);
  });
});
