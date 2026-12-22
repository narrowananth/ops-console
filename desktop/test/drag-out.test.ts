import { describe, expect, it } from 'vitest';
import { dragOutFile } from '../src/drag-out';

const files = new Set(['/work/repo/README.md']);
const isRegularFile = (file: string) => files.has(file);

describe('a file dragged out of the app', () => {
  it('drags an existing regular file the page names by its absolute path', () => {
    expect(dragOutFile('/work/repo/README.md', isRegularFile)).toBe('/work/repo/README.md');
    expect(dragOutFile('/work/repo/./docs/../README.md', isRegularFile)).toBe('/work/repo/README.md');
  });

  it('drags nothing for a folder, a gone path, a relative path or anything but a path', () => {
    expect(dragOutFile('/work/repo', isRegularFile)).toBeNull();
    expect(dragOutFile('/work/repo/gone.txt', isRegularFile)).toBeNull();
    expect(dragOutFile('README.md', isRegularFile)).toBeNull();
    expect(dragOutFile('/work/repo/README.md\0', isRegularFile)).toBeNull();
    expect(dragOutFile(42, isRegularFile)).toBeNull();
    expect(dragOutFile('', isRegularFile)).toBeNull();
  });
});
