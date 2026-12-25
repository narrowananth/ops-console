import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

/** The name Cursor gives a conversation's folder: its ACP session id. No folder of another name is ever deleted. */
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Conversation = { folder: string; id: string };

const isFolder = async (folder: string) => (await lstat(folder).catch(() => null))?.isDirectory() === true;

/**
 * Every conversation in the Cursor accounts' folders, where `cursorRunEnv` has Cursor keep them. No link is followed,
 * and the id comes from the folder's name, so no stored id becomes part of a path.
 */
async function conversations(homes: string[]): Promise<Conversation[]> {
  const found: Conversation[] = [];
  for (const home of homes) {
    const config = path.join(home, '.cursor');
    const root = path.join(config, 'acp-sessions');
    if (!(await isFolder(home)) || !(await isFolder(config)) || !(await isFolder(root))) continue;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && SESSION_ID.test(entry.name)) {
        found.push({ folder: path.join(root, entry.name), id: entry.name });
      }
    }
  }
  return found;
}

/** Deletes the conversation of this ACP session id when exactly one account's folder holds it, else nothing. */
export async function removeCursorSession(homes: string[], id: string): Promise<void> {
  const [one, ...others] = (await conversations(homes)).filter((conversation) => conversation.id === id);
  if (one !== undefined && others.length === 0) await rm(one.folder, { recursive: true, force: true });
}

/** Deletes the conversations that no Session holds and that nothing wrote for `olderThanMs`. Returns how many went. */
export async function sweepCursorSessions(
  homes: string[],
  held: ReadonlySet<string>,
  olderThanMs: number,
): Promise<number> {
  const before = Date.now() - olderThanMs;
  let removed = 0;
  for (const { folder, id } of await conversations(homes)) {
    if (held.has(id)) continue;
    // Writing to a file leaves its folder's own time as it was, so the files count too.
    const files = (await readdir(folder)).map((name) => path.join(folder, name));
    const infos = await Promise.all([folder, ...files].map((file) => lstat(file).catch(() => null)));
    if (infos.some((info) => info !== null && info.mtimeMs >= before)) continue;
    await rm(folder, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
