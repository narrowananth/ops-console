import path from 'node:path';

/** Whether `file` is a regular file on disk; false for a folder, a path that is gone, or one that cannot be read. */
export type IsRegularFile = (file: string) => boolean;

/**
 * The file a page asks to drag out of the app, checked: an absolute path to an existing regular file. Null for
 * anything else, and no drag starts.
 */
export function dragOutFile(value: unknown, isRegularFile: IsRegularFile): string | null {
  if (typeof value !== 'string' || value === '' || value.length > 4096 || value.includes('\0')) return null;
  if (!path.isAbsolute(value)) return null;
  const file = path.normalize(value);
  return isRegularFile(file) ? file : null;
}
