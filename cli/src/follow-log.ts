import { open, stat } from 'node:fs/promises';

const POLL_MS = 500;
/** The first read: enough for the last lines without reading a large log whole. */
const FIRST_READ_BYTES = 256 * 1024;

/**
 * `tail -n <lines> -F` for Windows, which has no tail: prints the last lines, then what is appended, and starts over
 * when the file is cut short. Runs until the operator presses Ctrl-C.
 */
export async function followLog(
  file: string,
  lines: number,
  write: (text: string) => void = (text) => process.stdout.write(text),
  signal?: AbortSignal,
): Promise<number> {
  let offset = 0;
  let first = true;
  while (!signal?.aborted) {
    const size = (await stat(file).catch(() => null))?.size ?? 0;
    if (size < offset) offset = 0;
    if (first) offset = Math.max(0, size - FIRST_READ_BYTES);
    if (size > offset) {
      const handle = await open(file, 'r');
      const buffer = Buffer.alloc(size - offset);
      await handle.read(buffer, 0, buffer.length, offset);
      await handle.close();
      offset = size;
      let text = buffer.toString('utf8');
      if (first) text = lastLines(text, lines);
      write(text);
    }
    first = false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return 0;
}

function lastLines(text: string, lines: number): string {
  const all = text.split('\n');
  const trailing = all.at(-1) === '' ? 1 : 0;
  return all.slice(-(lines + trailing)).join('\n');
}
