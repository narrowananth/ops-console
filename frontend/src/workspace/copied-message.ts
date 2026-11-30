import { skillRefSchema } from '@ops-console/shared';
import { z } from 'zod';
import { readStored, writeStored } from '../lib/remember';

/**
 * What a copied message carries besides its words. The clipboard holds only text, so a message copied from one Session
 * and pasted into another's box would arrive without its files, skill and picked elements. Copy keeps them here, in this
 * browser, and a paste of the same words brings them back.
 */
const KEY = 'copied-message';

const copiedSchema = z
  .object({
    /** The words as copied, each file where it sat as its `[📎 name]` token. */
    text: z.string(),
    files: z.array(z.object({ name: z.string(), path: z.string(), type: z.string().optional() })),
    picks: z.array(z.object({ page: z.string(), selector: z.string(), block: z.string() })),
    skill: skillRefSchema.nullable(),
  })
  .nullable();

export type CopiedMessage = NonNullable<z.infer<typeof copiedSchema>>;

const same = (a: string, b: string) => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

/** Keeps what goes with the words just copied, so a paste of the same words comes back as it was; null clears it. */
export function rememberCopy(copied: CopiedMessage | null): void {
  writeStored(KEY, copied, null);
}

/** What went with `pasted` when it was copied, or null when the words are not the last copy's. */
export function copiedFor(pasted: string): CopiedMessage | null {
  const copied = readStored(KEY, copiedSchema, null);
  return copied && same(copied.text, pasted) ? copied : null;
}
