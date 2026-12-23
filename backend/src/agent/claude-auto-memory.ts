import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** How to undo the memory writes of rewound turns in one file. */
export type AutoMemoryRestore = {
  filePath: string;
  /** What the newest rewound write left; anything else on disk means another Session wrote since. */
  expected: string;
  /** The text before the oldest rewound write; null when that write made the file. */
  restore: string | null;
};

type FileWrite = { filePath: string; before: string | null; after: string };

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** A Write or Edit result the transcript records, as the file before and after it; undefined for anything else. */
function fileWrite(result: unknown): FileWrite | undefined {
  const filePath = text(field(result, 'filePath'));
  if (filePath === undefined) return undefined;
  const original = field(result, 'originalFile');
  const before = original === null ? null : text(original);
  const written = text(field(result, 'content'));
  if (written !== undefined && before !== undefined) return { filePath, before, after: written };
  const oldString = text(field(result, 'oldString'));
  const newString = text(field(result, 'newString'));
  if (typeof before !== 'string' || oldString === undefined || newString === undefined) return undefined;
  const after =
    field(result, 'replaceAll') === true
      ? before.replaceAll(oldString, () => newString)
      : before.replace(oldString, () => newString);
  return { filePath, before, after };
}

/** Claude Code stamps a note's frontmatter `modified:` line on each write, after what the transcript records. */
function withoutModifiedStamp(content: string): string {
  if (!content.startsWith('---\n')) return content;
  const end = content.indexOf('\n---', 3);
  if (end === -1) return content;
  return content.slice(0, end).replace(/^[ \t]*modified:[^\n]*$/gm, '') + content.slice(end);
}

/** Whether the file still holds what the newest rewound write left, its `modified:` stamp aside. */
export function unchangedSinceRewoundWrite(current: string | undefined, restore: AutoMemoryRestore): boolean {
  return current !== undefined && withoutModifiedStamp(current) === withoutModifiedStamp(restore.expected);
}

/** A file under `<projects>/<project>/memory/`: Claude Code's auto-memory. */
export function isAutoMemoryPath(projectsDir: string, filePath: string): boolean {
  const relative = path.relative(projectsDir, path.resolve(filePath));
  const [project, folder, ...rest] = relative.split(path.sep);
  return !path.isAbsolute(relative) && project !== '..' && folder === 'memory' && rest.length > 0;
}

/**
 * The memory writes of the turns a rewind to just before `promptUuid` takes away, as t3code's
 * `claudeAutoMemoryRollback`: walks the active branch from the transcript's newest entry back to the prompt's parent.
 * Empty when the walk never reaches it, since it then cannot tell rewound turns from kept ones.
 */
export function autoMemoryRestores(
  lines: readonly string[],
  promptUuid: string,
  isMemoryPath: (filePath: string) => boolean,
): AutoMemoryRestore[] {
  const entries = new Map<string, { parent: string | undefined; write: FileWrite | undefined }>();
  let head: string | undefined;
  for (const line of lines) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const uuid = text(field(entry, 'uuid'));
    if (uuid === undefined || field(entry, 'isSidechain') === true) continue;
    const result = field(entry, 'toolUseResult');
    const filePath = text(field(result, 'filePath'));
    entries.set(uuid, {
      parent: text(field(entry, 'parentUuid')) ?? text(field(entry, 'logicalParentUuid')),
      write: filePath !== undefined && isMemoryPath(filePath) ? fileWrite(result) : undefined,
    });
    head = uuid;
  }
  const prompt = entries.get(promptUuid);
  if (!prompt) return [];
  const cursor = prompt.parent ?? null;
  const removed: FileWrite[] = [];
  const visited = new Set<string>();
  let uuid = head;
  while (uuid !== undefined && uuid !== cursor && !visited.has(uuid)) {
    visited.add(uuid);
    const entry = entries.get(uuid);
    if (entry === undefined) break;
    if (entry.write !== undefined) removed.push(entry.write);
    uuid = entry.parent;
  }
  if (cursor !== null ? uuid !== cursor : !visited.has(promptUuid)) return [];
  // Newest first: each older write of a file moves its restore back, unless another Session wrote in between.
  const restores = new Map<string, AutoMemoryRestore>();
  const interleaved = new Set<string>();
  for (const write of removed) {
    if (interleaved.has(write.filePath)) continue;
    const newer = restores.get(write.filePath);
    if (
      newer !== undefined &&
      (newer.restore === null || withoutModifiedStamp(newer.restore) !== withoutModifiedStamp(write.after))
    ) {
      interleaved.add(write.filePath);
      continue;
    }
    restores.set(write.filePath, {
      filePath: write.filePath,
      expected: newer?.expected ?? write.after,
      restore: write.before,
    });
  }
  return [...restores.values()];
}

/** Puts each memory file back as it was before the rewound turns, unless something changed it since. */
export async function undoAutoMemoryWrites(restores: readonly AutoMemoryRestore[]): Promise<string[]> {
  const undone: string[] = [];
  for (const restore of restores) {
    const current = await readFile(restore.filePath, 'utf8').catch(() => undefined);
    if (!unchangedSinceRewoundWrite(current, restore)) continue;
    if (restore.restore === null) await rm(restore.filePath, { force: true });
    else await writeFile(restore.filePath, restore.restore);
    undone.push(restore.filePath);
  }
  return undone;
}
