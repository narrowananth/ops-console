import { copyFile, rename, rm, stat, truncate } from 'node:fs/promises';

/** The service log past this size is rotated. */
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
/** Rotated copies kept: `daemon.log.1` is the newest. */
export const LOG_KEEP = 3;
const CHECK_EVERY_MS = 10 * 60_000;

/**
 * Rotates `file` when it has grown past `maxBytes`: `.1` moves to `.2` and so on, the oldest drops off, and the file's
 * text is copied to `.1` and the file cut to nothing. The service manager holds the file open for appending, so it is
 * copied and cut rather than moved; its next line lands at the start of the empty file. Returns whether it rotated.
 */
export async function rotateLog(file: string, maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP): Promise<boolean> {
  const size = await stat(file).then(
    (info) => info.size,
    () => 0,
  );
  if (size <= maxBytes) return false;
  await rm(`${file}.${keep}`, { force: true });
  for (let n = keep - 1; n >= 1; n--) await rename(`${file}.${n}`, `${file}.${n + 1}`).catch(() => {});
  await copyFile(file, `${file}.1`);
  await truncate(file, 0);
  return true;
}

/** Rotates the service log at start and every ten minutes. Returns the function that stops it. */
export function watchLogSize(file: string, warn: (message: string) => void, everyMs = CHECK_EVERY_MS): () => void {
  const check = () =>
    void rotateLog(file).catch((error: unknown) =>
      warn(`could not rotate ${file}: ${error instanceof Error ? error.message : String(error)}`),
    );
  check();
  const timer = setInterval(check, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
