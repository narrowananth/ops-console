import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listLocalDir, readLocalFile } from '../src/setup-tools/local-sources';

const keep = () => 1;
const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'local-sources-')));
const home = path.join(base, 'home');
const outside = path.join(base, 'outside');
let savedHome: { HOME?: string; USERPROFILE?: string } = {};

beforeAll(() => {
  savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  mkdirSync(path.join(home, 'Library', 'Keychains'), { recursive: true });
  mkdirSync(path.join(home, '.ops-console', 'secrets'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(home, 'Library', 'Keychains', 'login.keychain-db'), 'keychain');
  writeFileSync(path.join(home, '.ops-console', 'runtime.json'), 'token');
  writeFileSync(path.join(home, 'notes.txt'), 'plain notes');
  writeFileSync(path.join(outside, 'target.txt'), 'elsewhere');
  symlinkSync(path.join(home, '.ops-console'), path.join(outside, 'to-app'));
  symlinkSync(path.join(home, 'Library', 'Keychains'), path.join(home, 'keys'));
  symlinkSync(path.join(outside, 'target.txt'), path.join(home, 'link.txt'));
  // The home folder is HOME on macOS and Linux and USERPROFILE on Windows.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedHome)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('the setup read tools', () => {
  it('reads the installed app folder and lists the Keychain folder, as any other folder', async () => {
    expect((await readLocalFile('~/.ops-console/runtime.json', keep)).path).toBe(
      path.join(home, '.ops-console', 'runtime.json'),
    );
    expect((await readLocalFile(path.join(outside, 'to-app', 'runtime.json'), keep)).size).toBe(5);
    expect((await listLocalDir('~/keys')).entries.map((entry) => entry.name)).toEqual(['login.keychain-db']);
    expect((await listLocalDir('~/.ops-console')).entries.map((entry) => entry.name)).toContain('secrets');
  });

  // chmod takes no read access away on Windows, where only an ACL refuses a read.
  it.skipIf(process.platform === 'win32')(
    'a refused read tells the operator to turn on Full Disk Access on macOS, and names the permission elsewhere',
    async () => {
      const shut = path.join(home, 'shut');
      mkdirSync(shut);
      writeFileSync(path.join(shut, 'inside.txt'), 'x');
      chmodSync(shut, 0o000);
      try {
        const words =
          process.platform === 'darwin'
            ? 'Full Disk Access under Settings › Accounts'
            : "the operator's account cannot read it";
        const refusal = { message: expect.stringContaining(words) };
        await expect(listLocalDir(shut)).rejects.toMatchObject(refusal);
        await expect(readLocalFile(path.join(shut, 'inside.txt'), keep)).rejects.toMatchObject(refusal);
      } finally {
        chmodSync(shut, 0o700);
      }
    },
  );

  it('still reads and lists everything else, a link to it included', async () => {
    expect((await readLocalFile('~/notes.txt', keep)).text).toBe('plain notes');
    expect((await readLocalFile('~/link.txt', keep)).text).toBe('elsewhere');
    expect((await listLocalDir('~/')).entries.map((entry) => entry.name)).toContain('notes.txt');
  });
});
