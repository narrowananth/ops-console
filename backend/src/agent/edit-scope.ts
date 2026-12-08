import { realpathSync } from 'node:fs';
import path from 'node:path';

/** The path with symlinks resolved as far as it exists, so a link inside a root cannot lead out of it. */
export function realPath(file: string): string {
  const tail: string[] = [];
  let head = path.resolve(file);
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return path.join(head, ...tail);
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}
