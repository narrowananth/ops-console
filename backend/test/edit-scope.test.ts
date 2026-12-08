import { mkdir, realpath, symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realPath } from '../src/agent/edit-scope';
import { tempDir } from './helpers';

describe('realPath', () => {
  it('follows a link in a folder out of it, and keeps the part that does not exist yet', async () => {
    const base = await tempDir('ops-console-scope-');
    const work = path.join(base, 'work');
    const outside = path.join(base, 'outside');
    await mkdir(work);
    await mkdir(outside);
    await symlink(outside, path.join(work, 'link'));
    expect(realPath(path.join(work, 'link', 'x.sh'))).toBe(path.join(await realpath(outside), 'x.sh'));
  });
});
