import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isServerInternal } from '../src/common/server-internal';
import { tempDir } from './helpers';

describe('Server-internal files', () => {
  it.skipIf(process.platform === 'win32')(
    'knows its own files by every name macOS has for them, and leaves the files beside them',
    async () => {
      const dataDir = realpathSync(await tempDir());
      const own = path.join(dataDir, 'runtime.json');
      for (const name of [
        own,
        own.toUpperCase(),
        `/System/Volumes/Data${own}`,
        `/system/volumes/data${own}`,
        `/System/Volumes/Data${path.join(dataDir, 'open-pages', 'a.html')}`,
        '/.vol/16777234/12345',
        `/.nofollow${own}`,
        `/.resolve/1${own}`,
        '/dev/fd/21',
      ])
        expect([name, isServerInternal(name, dataDir)]).toEqual([name, true]);
      for (const name of [
        path.join(dataDir, 'notes.txt'),
        `/System/Volumes/Data${path.join(dataDir, 'notes.txt')}`,
        path.join(dataDir, 'repo', 'runtime.json'),
        '/.volume/a',
      ])
        expect([name, isServerInternal(name, dataDir)]).toEqual([name, false]);
    },
  );
});
