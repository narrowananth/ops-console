import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { type EditorId, FolderTarget } from '@ops-console/shared';
import { launch, openExternal } from '../common/platform';
import { editorArgs, installedEditors, vsCode } from './editors';

const exec = promisify(execFile);

export const FOLDER_OPENER = Symbol('FOLDER_OPENER');

/** Which editor, and where in the file its cursor goes, 1-based. */
export type OpenAt = { editor?: EditorId; line?: number; column?: number };

/**
 * Opens a folder of this machine in the operator's editor or file manager. With `file`, a file inside `dir`, the editor
 * opens that file in the folder, at `at`'s line and column, and the file manager shows it in its folder.
 */
export type FolderOpener = (dir: string, target: FolderTarget, file?: string, at?: OpenAt) => Promise<void>;

/**
 * The daemon runs on the operator's machine and takes no address from outside (ADR 0003), so it opens a folder it
 * chose itself: the Session's worktree, or a file the caller checked is inside it. Fixed programs, the folder and file
 * as the only arguments, no shell. The editor is the one named when it is installed, else the first one found; with
 * none found, VS Code as before, else the folder opens in the file manager.
 */
export const openFolder: FolderOpener = async (dir, target, file, at = {}) => {
  const editor = target === FolderTarget.Editor;
  if (editor) {
    const found = installedEditors();
    const picked = found.find((one) => one.id === at.editor) ?? found[0];
    if (picked?.bin) return launch(picked.bin, editorArgs(picked.definition, dir, file, at.line, at.column));
    if (picked?.definition.mac && process.platform === 'darwin') {
      await exec('open', ['-a', picked.definition.mac.app, dir, ...(file ? [file] : [])], { timeout: 10_000 });
      return;
    }
  }
  if (process.platform === 'darwin') {
    const args = editor ? ['-a', 'Visual Studio Code', dir, ...(file ? [file] : [])] : file ? ['-R', file] : [dir];
    await exec('open', args, { timeout: 10_000 });
    return;
  }
  const code = editor ? vsCode() : null;
  if (code === null) await openExternal(file && !editor ? path.dirname(file) : dir);
  else await launch(code, file ? [dir, '-g', file] : [dir]);
};

/** A place in a file: its line and column, from 1. */
export type FilePlace = { line: number; column?: number };
