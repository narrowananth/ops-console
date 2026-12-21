import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { FolderTarget } from '@ops-console/shared';
import { findOnPath, launch, openExternal } from '../common/platform';

const exec = promisify(execFile);

export const FOLDER_OPENER = Symbol('FOLDER_OPENER');

/**
 * Opens a folder of this machine in the operator's editor or file manager. With `file`, a file inside `dir`, the editor
 * opens that file in the folder and the file manager shows it in its folder.
 */
export type FolderOpener = (dir: string, target: FolderTarget, file?: string) => Promise<void>;

/**
 * VS Code's own program off macOS. On Windows `code` is `bin\code.cmd`, which only a shell runs, so the editor is the
 * `Code.exe` beside that folder. Null when VS Code is not on the PATH.
 */
export function vsCode(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  const found = findOnPath('code', platform, env);
  if (found === null || platform !== 'win32' || !/\.(cmd|bat)$/i.test(found)) return found;
  const app = path.join(path.dirname(path.dirname(found)), 'Code.exe');
  return existsSync(app) ? app : null;
}

/**
 * The daemon runs on the operator's machine and takes no address from outside (ADR 0003), so it opens a folder it
 * chose itself: the Session's worktree, or a file the caller checked is inside it. Fixed programs, the folder and file
 * as the only arguments, no shell. Off macOS the editor is VS Code when it is on the PATH, else the folder opens in the
 * file manager.
 */
export const openFolder: FolderOpener = async (dir, target, file) => {
  const editor = target === FolderTarget.Editor;
  if (process.platform === 'darwin') {
    const args = editor ? ['-a', 'Visual Studio Code', dir, ...(file ? [file] : [])] : file ? ['-R', file] : [dir];
    await exec('open', args, { timeout: 10_000 });
    return;
  }
  const code = editor ? vsCode() : null;
  if (code === null) await openExternal(file && !editor ? path.dirname(file) : dir);
  else await launch(code, file ? [dir, '-g', file] : [dir]);
};
