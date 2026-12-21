import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EDITORS, type EditorDefinition, type EditorId, type Editors } from '@ops-console/shared';
import { findOnPath } from '../common/platform';

type Env = Record<string, string | undefined>;

/**
 * VS Code's own program off macOS. On Windows `code` is `bin\code.cmd`, which only a shell runs, so the editor is the
 * `Code.exe` beside that folder. Null when VS Code is not on the PATH.
 */
export function vsCode(platform: string = process.platform, env: Env = process.env): string | null {
  const found = findOnPath('code', platform, env);
  if (found === null || platform !== 'win32' || !/\.(cmd|bat)$/i.test(found)) return found;
  const app = path.join(path.dirname(path.dirname(found)), 'Code.exe');
  return existsSync(app) ? app : null;
}

/** An editor found on this machine: the program that opens files at a line, or null when only `open -a` starts it. */
export type FoundEditor = { id: EditorId; label: string; definition: EditorDefinition; bin: string | null };

/** The folders a macOS app bundle may sit in. */
export function macAppFolders(home: string = os.homedir()): string[] {
  return ['/Applications', path.join(home, 'Applications')];
}

/**
 * The editors of `EDITORS` on this machine, in that order: a command on the PATH, or on macOS the app bundle in an
 * Applications folder (its own command inside it when the bundle has one). On Windows a `.cmd` shim needs a shell, so
 * only VS Code's own `Code.exe` counts there.
 */
export function findEditors(
  platform: string = process.platform,
  env: Env = process.env,
  exists: (file: string) => boolean = existsSync,
  appFolders: string[] = macAppFolders(),
): FoundEditor[] {
  const found: FoundEditor[] = [];
  for (const definition of EDITORS as readonly EditorDefinition[]) {
    const bin = commandOf(definition, platform, env, exists, appFolders);
    if (bin === undefined) continue;
    found.push({ id: definition.id as EditorId, label: definition.label, definition, bin });
  }
  return found;
}

/** The editor's program; null for a macOS bundle with no command inside; undefined when it is not here. */
function commandOf(
  definition: EditorDefinition,
  platform: string,
  env: Env,
  exists: (file: string) => boolean,
  appFolders: string[],
): string | null | undefined {
  if (platform === 'win32' && definition.id === 'vscode') return vsCode(platform, env) ?? undefined;
  for (const command of definition.commands) {
    const onPath = findOnPath(command, platform, env);
    if (onPath === null) continue;
    if (platform === 'win32' && /\.(cmd|bat)$/i.test(onPath)) continue;
    return onPath;
  }
  if (platform !== 'darwin' || !definition.mac) return undefined;
  for (const folder of appFolders) {
    const bundle = path.join(folder, `${definition.mac.app}.app`);
    if (!exists(bundle)) continue;
    const inside = definition.mac.bin ? path.join(bundle, definition.mac.bin) : null;
    return inside !== null && exists(inside) ? inside : null;
  }
  return undefined;
}

/** `file:line:col`, as far as the position goes. */
const at = (file: string, line?: number, column?: number) =>
  line ? `${file}:${line}${column ? `:${column}` : ''}` : file;

/** The arguments that open `dir` in the editor, and `file` in it at `line` and `column` when given. */
export function editorArgs(
  definition: Pick<EditorDefinition, 'launch'>,
  dir: string,
  file?: string,
  line?: number,
  column?: number,
): string[] {
  if (file === undefined) return [dir];
  switch (definition.launch) {
    case 'goto':
      return [dir, '-g', at(file, line, column)];
    case 'path':
      return [dir, at(file, line, column)];
    case 'flags':
      return [
        dir,
        ...(line ? ['--line', String(line)] : []),
        ...(line && column ? ['--column', String(column)] : []),
        file,
      ];
  }
}

/** What the file manager is called on `platform`. */
export function fileManagerName(platform: string = process.platform): string {
  if (platform === 'darwin') return 'Finder';
  if (platform === 'win32') return 'File Explorer';
  return 'Files';
}

/** Editors rarely come and go; a read within this long reuses the last look at the disk. */
const KEEP_MS = 30_000;
let kept: { at: number; editors: FoundEditor[] } | null = null;

/** The editors on this machine, looked up at most once every 30 seconds. */
export function installedEditors(): FoundEditor[] {
  const now = Date.now();
  if (kept === null || now - kept.at > KEEP_MS) kept = { at: now, editors: findEditors() };
  return kept.editors;
}

/** `GET /editors`. */
export function editorsAnswer(): Editors {
  return {
    editors: installedEditors().map(({ id, label }) => ({ id, label })),
    file_manager: fileManagerName(),
  };
}
