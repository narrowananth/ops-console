import { z } from 'zod';

/**
 * How an editor's command takes a file at a line: `goto` is VS Code's `-g file:line:col`, `path` puts `file:line:col`
 * after the folder (Zed, Sublime Text), `flags` is the JetBrains `--line L --column C file`.
 */
export type EditorLaunch = 'goto' | 'path' | 'flags';

export type EditorDefinition = {
  id: string;
  label: string;
  /** Commands on the PATH that start it, first found wins. */
  commands: readonly string[];
  /** The macOS app bundle's name in `/Applications`, and the command inside it, for an editor with no command on the PATH. */
  mac?: { app: string; bin?: string };
  launch: EditorLaunch;
  /**
   * The URL scheme that opens a file on another machine over SSH, for a page on a Paired device (`vscode://vscode-remote/
   * ssh-remote+host/path`); absent when the editor has none.
   */
  remote?: 'vscode' | 'vscode-insiders' | 'cursor' | 'windsurf' | 'zed';
};

/** The editors the console knows, in the order the picker lists them. */
export const EDITORS = [
  {
    id: 'vscode',
    label: 'VS Code',
    commands: ['code'],
    mac: { app: 'Visual Studio Code', bin: 'Contents/Resources/app/bin/code' },
    launch: 'goto',
    remote: 'vscode',
  },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    commands: ['code-insiders'],
    mac: { app: 'Visual Studio Code - Insiders', bin: 'Contents/Resources/app/bin/code-insiders' },
    launch: 'goto',
    remote: 'vscode-insiders',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    commands: ['cursor'],
    mac: { app: 'Cursor', bin: 'Contents/Resources/app/bin/cursor' },
    launch: 'goto',
    remote: 'cursor',
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    commands: ['windsurf'],
    mac: { app: 'Windsurf', bin: 'Contents/Resources/app/bin/windsurf' },
    launch: 'goto',
    remote: 'windsurf',
  },
  {
    id: 'vscodium',
    label: 'VSCodium',
    commands: ['codium'],
    mac: { app: 'VSCodium', bin: 'Contents/Resources/app/bin/codium' },
    launch: 'goto',
  },
  {
    id: 'zed',
    label: 'Zed',
    commands: ['zed', 'zeditor'],
    mac: { app: 'Zed', bin: 'Contents/MacOS/cli' },
    launch: 'path',
    remote: 'zed',
  },
  {
    id: 'sublime',
    label: 'Sublime Text',
    commands: ['subl'],
    mac: { app: 'Sublime Text', bin: 'Contents/SharedSupport/bin/subl' },
    launch: 'path',
  },
  {
    id: 'idea',
    label: 'IntelliJ IDEA',
    commands: ['idea'],
    mac: { app: 'IntelliJ IDEA', bin: 'Contents/MacOS/idea' },
    launch: 'flags',
  },
  {
    id: 'webstorm',
    label: 'WebStorm',
    commands: ['webstorm'],
    mac: { app: 'WebStorm', bin: 'Contents/MacOS/webstorm' },
    launch: 'flags',
  },
  {
    id: 'pycharm',
    label: 'PyCharm',
    commands: ['pycharm'],
    mac: { app: 'PyCharm', bin: 'Contents/MacOS/pycharm' },
    launch: 'flags',
  },
  {
    id: 'goland',
    label: 'GoLand',
    commands: ['goland'],
    mac: { app: 'GoLand', bin: 'Contents/MacOS/goland' },
    launch: 'flags',
  },
  {
    id: 'rubymine',
    label: 'RubyMine',
    commands: ['rubymine'],
    mac: { app: 'RubyMine', bin: 'Contents/MacOS/rubymine' },
    launch: 'flags',
  },
  {
    id: 'phpstorm',
    label: 'PhpStorm',
    commands: ['phpstorm'],
    mac: { app: 'PhpStorm', bin: 'Contents/MacOS/phpstorm' },
    launch: 'flags',
  },
  {
    id: 'rider',
    label: 'Rider',
    commands: ['rider'],
    mac: { app: 'Rider', bin: 'Contents/MacOS/rider' },
    launch: 'flags',
  },
  {
    id: 'clion',
    label: 'CLion',
    commands: ['clion'],
    mac: { app: 'CLion', bin: 'Contents/MacOS/clion' },
    launch: 'flags',
  },
  {
    id: 'rustrover',
    label: 'RustRover',
    commands: ['rustrover'],
    mac: { app: 'RustRover', bin: 'Contents/MacOS/rustrover' },
    launch: 'flags',
  },
  {
    id: 'android-studio',
    label: 'Android Studio',
    commands: ['studio'],
    mac: { app: 'Android Studio', bin: 'Contents/MacOS/studio' },
    launch: 'flags',
  },
] as const satisfies readonly EditorDefinition[];

export type EditorId = (typeof EDITORS)[number]['id'];

export const editorIdSchema = z.enum(EDITORS.map((editor) => editor.id) as [EditorId, ...EditorId[]]);

export function editorById(id: string): EditorDefinition | undefined {
  return (EDITORS as readonly EditorDefinition[]).find((editor) => editor.id === id);
}

/** `GET /editors`: the editors found on the daemon's machine, in `EDITORS` order. */
export const editorsSchema = z.object({
  editors: z.array(z.object({ id: editorIdSchema, label: z.string() })),
  /** What the file manager is called there: Finder on macOS, File Explorer on Windows, Files on Linux. */
  file_manager: z.string(),
});
export type Editors = z.infer<typeof editorsSchema>;

/**
 * The address that opens `path` on the console's machine in `editor` on this device, over SSH to `host`; null for an
 * editor with no such address. `path` is absolute on the console's machine.
 */
export function remoteEditorUrl(
  id: string,
  host: string,
  path: string,
  position: { line?: number; column?: number } = {},
): string | null {
  const scheme = editorById(id)?.remote;
  if (!scheme || host.trim() === '') return null;
  const at = position.line ? `:${position.line}${position.column ? `:${position.column}` : ''}` : '';
  const file = encodeURI(path.startsWith('/') ? path : `/${path}`);
  if (scheme === 'zed') return `zed://ssh/${encodeURIComponent(host.trim())}${file}${at}`;
  return `${scheme}://vscode-remote/ssh-remote+${encodeURIComponent(host.trim())}${file}${at}`;
}

/** A file named in an agent's reply: its path as written, with the line and column a `:12:3` or `#L12` gave. */
export type FileRef = { path: string; line?: number; column?: number };

/** `:12`, `:12:3`, or a range's start `:12-20`, at the end of a path. */
const POSITION = /:(\d+)(?::(\d+))?(?:-\d+)?$/;
const HASH_POSITION = /#L(\d+)(?:C(\d+))?(?:-L?\d+)?$/;
/** A name with an extension, or one of the files that have none. */
const FILE_NAME =
  /^(?:\.?[\w@+-][\w@+.-]*\.[A-Za-z0-9]{1,10}|\.[\w-]+|Dockerfile|Makefile|Procfile|Gemfile|Rakefile|LICENSE|README|Brewfile|Justfile)$/;
/** Top-level hostnames a bare `example.com/x` starts with: read as an address, not a folder. */
const HOSTLIKE = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|app|ai|co|gov|edu|sh|so|me|us|uk|de)$/i;

/**
 * The file `text` names, when it reads as a path: `src/a.ts`, `./a.ts:12`, `/abs/b.py:4:2`, `a.ts#L5`. A bare name with
 * no folder counts only with a line (`a.ts:12`). Addresses, globs, commands and version numbers are not paths.
 */
export function parseFileRef(text: string): FileRef | null {
  let rest = text.trim();
  if (rest === '' || rest.length > 400 || /[\s`<>"'|*?{}$;&,]/.test(rest)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest) || rest.startsWith('mailto:')) return null;
  rest = rest.replace(/^file:\/\//, '');
  let line: number | undefined;
  let column: number | undefined;
  const position = POSITION.exec(rest) ?? HASH_POSITION.exec(rest);
  if (position) {
    line = Number(position[1]);
    column = position[2] === undefined ? undefined : Number(position[2]);
    rest = rest.slice(0, position.index);
  }
  if (rest.includes(':') && !/^[A-Za-z]:[\\/]/.test(rest)) return null;
  const path = rest.replaceAll('\\', '/');
  if (path.endsWith('/') || path.includes('//') || /(^|\/)\.\.\.(\/|$)/.test(path)) return null;
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  const name = segments.at(-1);
  if (name === undefined || !FILE_NAME.test(name)) return null;
  if (/^v?\d+(\.\d+)+$/.test(name)) return null;
  const explicit = /^(\.{1,2}\/|\/|~\/|[A-Za-z]:\/)/.test(path);
  if (!explicit) {
    if (segments.length === 1 && line === undefined) return null;
    if (HOSTLIKE.test(segments[0] ?? '')) return null;
    if (segments.length === 1 && HOSTLIKE.test(name)) return null;
  }
  return {
    path,
    ...(line !== undefined && line > 0 ? { line } : {}),
    ...(column !== undefined && column > 0 ? { column } : {}),
  };
}

/**
 * The path of `ref` inside `folder`, `/`-separated with no leading `./`; null when it points outside, as an absolute
 * path elsewhere or one that climbs out with `..`.
 */
export function pathInFolder(path: string, folder: string | null): string | null {
  const root = folder?.replace(/\/+$/, '') ?? null;
  let relative = path;
  if (path.startsWith('/')) {
    if (root === null || (path !== root && !path.startsWith(`${root}/`))) return null;
    relative = path.slice(root.length + 1);
  } else if (/^[A-Za-z]:\//.test(path) || path.startsWith('~/')) {
    return null;
  }
  const out: string[] = [];
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(segment);
  }
  return out.length === 0 ? null : out.join('/');
}
