import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

const fileSchema = z.object({ origins: z.array(z.string()) });

/**
 * The consoles on other machines this app opened a pairing link for, by origin, so the Window menu can open them again.
 * The Device token stays in that origin's own storage, as in a browser; this file holds addresses only.
 */
export class PairedConsoles {
  private origins: string[];

  constructor(private readonly file: string) {
    this.origins = PairedConsoles.read(file);
  }

  private static read(file: string): string[] {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      return parsed.success ? parsed.data.origins : [];
    } catch {
      return [];
    }
  }

  list(): readonly string[] {
    return this.origins;
  }

  /** Remembers `origin`; true when it is new. */
  add(origin: string): boolean {
    if (this.origins.includes(origin)) return false;
    this.origins = [...this.origins, origin].sort();
    writeFileSync(this.file, `${JSON.stringify({ origins: this.origins }, null, 2)}\n`, { mode: 0o600 });
    return true;
  }
}
