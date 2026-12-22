import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { editorById } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { editorArgs, findEditors } from '../src/workspace/editors';
import { tempDir } from './helpers';

async function program(dir: string, name: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, '#!/bin/sh\n');
  await chmod(file, 0o755);
  return file;
}

describe('editors', () => {
  it('opens a file at its line the way each editor takes it', () => {
    const style = (id: string) => editorById(id) ?? { launch: 'goto' as const };
    expect(editorArgs(style('vscode'), '/w', '/w/a.ts', 12, 3)).toEqual(['/w', '-g', '/w/a.ts:12:3']);
    expect(editorArgs(style('cursor'), '/w', '/w/a.ts')).toEqual(['/w', '-g', '/w/a.ts']);
    expect(editorArgs(style('zed'), '/w', '/w/a.ts', 12)).toEqual(['/w', '/w/a.ts:12']);
    expect(editorArgs(style('sublime'), '/w', '/w/a.ts', 4, 2)).toEqual(['/w', '/w/a.ts:4:2']);
    expect(editorArgs(style('idea'), '/w', '/w/a.ts', 12, 3)).toEqual([
      '/w',
      '--line',
      '12',
      '--column',
      '3',
      '/w/a.ts',
    ]);
    expect(editorArgs(style('webstorm'), '/w', '/w/a.ts')).toEqual(['/w', '/w/a.ts']);
    expect(editorArgs(style('zed'), '/w')).toEqual(['/w']);
  });

  // A Linux or macOS PATH splits on `:`, which a Windows temp folder (`C:\…`) holds: these lookups need a POSIX host.
  it.skipIf(process.platform === 'win32')(
    'finds editors on the PATH in catalog order, and on macOS in an Applications folder',
    async () => {
      const bin = await tempDir('ops-console-editors-');
      const zed = await program(bin, 'zed');
      const code = await program(bin, 'code');
      const found = findEditors('linux', { PATH: bin }, () => false, []);
      expect(found.map(({ id, bin: at }) => [id, at])).toEqual([
        ['vscode', code],
        ['zed', zed],
      ]);

      const apps = await tempDir('ops-console-apps-');
      await mkdir(path.join(apps, 'Cursor.app', 'Contents', 'Resources', 'app', 'bin'), { recursive: true });
      const cursor = await program(path.join(apps, 'Cursor.app', 'Contents', 'Resources', 'app', 'bin'), 'cursor');
      await mkdir(path.join(apps, 'WebStorm.app'), { recursive: true });
      const mac = findEditors('darwin', { PATH: '' }, existsSync, [apps]);
      expect(mac.map(({ id, bin: at }) => [id, at])).toEqual([
        ['cursor', cursor],
        ['webstorm', null],
      ]);
    },
  );
});
