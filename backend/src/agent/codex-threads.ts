import { lstat, open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/** The folders above a thread file in a Codex home: `sessions/<year>/<month>/<day>`. */
const FOLDERS = [/^sessions$/, /^\d{4}$/, /^\d{2}$/, /^\d{2}$/];
/** The name Codex gives a thread's file, with the thread id in it. No file of another name is ever deleted. */
const THREAD_FILE =
  /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/;

/** The first line of the thread file of a subagent, which names the thread that started it. */
const spawnedSchema = z.object({
  payload: z.object({
    source: z.object({ subagent: z.object({ thread_spawn: z.object({ parent_thread_id: z.string() }) }) }),
  }),
});

type ThreadFile = { file: string; id: string };

/** What a folder holds; a link counts as neither a folder nor a file, so nothing outside a Codex home is reached. */
const entries = (folder: string) => readdir(folder, { withFileTypes: true }).catch(() => []);

/** Every thread file of the Codex homes. The id comes from the file's name, so no stored id becomes part of a path. */
async function threadFiles(homes: string[]): Promise<ThreadFile[]> {
  const found: ThreadFile[] = [];
  for (const home of homes) {
    if (!(await lstat(home).catch(() => null))?.isDirectory()) continue;
    let folders = [home];
    for (const name of FOLDERS) {
      const inside: string[] = [];
      for (const folder of folders) {
        for (const entry of await entries(folder)) {
          if (entry.isDirectory() && name.test(entry.name)) inside.push(path.join(folder, entry.name));
        }
      }
      folders = inside;
    }
    for (const folder of folders) {
      for (const entry of await entries(folder)) {
        const id = entry.isFile() ? THREAD_FILE.exec(entry.name)?.[1] : undefined;
        if (id !== undefined) found.push({ file: path.join(folder, entry.name), id });
      }
    }
  }
  return found;
}

/** Deletes the files of these threads from each Codex home. */
export async function removeCodexThreads(homes: string[], ids: ReadonlySet<string>): Promise<void> {
  if (ids.size === 0) return;
  for (const { file, id } of await threadFiles(homes)) if (ids.has(id)) await rm(file, { force: true });
}

/** The thread a subagent's thread was started from, null for a thread of its own; throws when the file cannot be read. */
async function parentOf(file: string): Promise<string | null> {
  const handle = await open(file);
  try {
    for await (const line of handle.readLines({ autoClose: false })) {
      return (
        spawnedSchema.safeParse(JSON.parse(line)).data?.payload.source.subagent.thread_spawn.parent_thread_id ?? null
      );
    }
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Deletes the threads that no Session holds and that nothing wrote for `olderThanMs`. A subagent's thread stays while
 * the thread that started it is held, and a file whose first line cannot be read stays. `forget` gets the ids before
 * the files go. Returns how many went.
 */
export async function sweepCodexThreads(
  homes: string[],
  held: ReadonlySet<string>,
  olderThanMs: number,
  forget: (ids: string[]) => Promise<void>,
): Promise<number> {
  const before = Date.now() - olderThanMs;
  const files = await threadFiles(homes);
  const byId = new Map(files.map((one) => [one.id, one.file]));
  const isHeld = async (id: string): Promise<boolean> => {
    const chain = new Set([id]);
    // A Set hands out what is added while it is read, each id once, so this walks up to the first thread.
    for (const at of chain) {
      if (held.has(at)) return true;
      const file = byId.get(at);
      const parent = file === undefined ? null : await parentOf(file);
      if (parent !== null) chain.add(parent);
    }
    return false;
  };
  const gone: ThreadFile[] = [];
  for (const { file, id } of files) {
    const info = await stat(file).catch(() => null);
    if (info === null || info.mtimeMs >= before) continue;
    if (!(await isHeld(id).catch(() => true))) gone.push({ file, id });
  }
  // Deleted at the end: a subagent's thread is judged by the file of the thread above it.
  await forget(gone.map(({ id }) => id));
  for (const { file } of gone) await rm(file, { force: true });
  return gone.length;
}
