import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ID = /^[\w-]+$/;

/**
 * Each Session process's kept output as a file of its own in the data folder, `terminal-history/<process id>`, so a
 * terminal shows what it printed after the daemon restarts. The text is the replay buffer, its secret values already
 * masked.
 */
export class TerminalHistory {
  private readonly folder: string;

  constructor(dataDir: string) {
    this.folder = path.join(dataDir, 'terminal-history');
  }

  async read(id: string): Promise<string> {
    if (!ID.test(id)) return '';
    return readFile(this.file(id), 'utf8').catch(() => '');
  }

  async write(id: string, text: string): Promise<void> {
    if (!ID.test(id)) return;
    await mkdir(this.folder, { recursive: true });
    const temp = `${this.file(id)}.tmp`;
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, this.file(id));
  }

  async remove(id: string): Promise<void> {
    if (ID.test(id)) await rm(this.file(id), { force: true });
  }

  /** Deletes the files of processes that are gone, as those of a deleted Session. */
  async keepOnly(ids: Set<string>): Promise<void> {
    const names = await readdir(this.folder).catch(() => []);
    await Promise.all(
      names
        .filter((name) => !ids.has(name.replace(/\.tmp$/, '')))
        .map((name) => rm(path.join(this.folder, name), { force: true })),
    );
  }

  private file(id: string): string {
    return path.join(this.folder, id);
  }
}
