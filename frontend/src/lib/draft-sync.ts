import { type Draft, draftSavedSchema, draftSchema, isDraftKey } from '@ops-console/shared';
import { z } from 'zod';
import { stashAside } from '../workspace/prompt-stash';
import { apiGet, apiSend } from './api';
import {
  rawStored,
  readStored,
  storedKeys,
  subscribeOtherTabs,
  subscribeStored,
  takeStored,
  writeStored,
} from './remember';

/**
 * Keeps what the operator typed the same in every window: the desktop app, a browser and each of its tabs. A page reads
 * and writes its own storage, so typing never waits; each write goes to the daemon, and the newer change of a draft
 * wins. A change made while the daemon was away goes out when the socket opens again.
 */
const STAMPS_KEY = 'draft-stamps';
const stampsSchema = z.record(z.string(), z.string());
const stamps = () => readStored(STAMPS_KEY, stampsSchema, {});

const listBody = z.object({ data: z.array(draftSchema) });
const savedBody = z.object({ data: draftSavedSchema });

/** The browser refuses requests that outlive their page past 64 KB, all those on their way counted together. */
const KEEPALIVE_MAX_BYTES = 60_000;
let keepaliveBytes = 0;

/** The JSON of each draft as last sent or taken, so a value that came from another window is not sent back. */
const known = new Map<string, string | null>();
for (const key of storedKeys()) if (isDraftKey(key)) known.set(key, rawStored(key));

const stamp = (key: string, at: string) => writeStored(STAMPS_KEY, { ...stamps(), [key]: at }, {});

/** Now, or just after the last change when this clock is behind the one that made it. */
function nextStamp(key: string, last = stamps()[key]): string {
  return new Date(Math.max(Date.now(), last ? Date.parse(last) + 1 : 0)).toISOString();
}

function send(key: string, at: string): void {
  const raw = rawStored(key);
  const body = { key, value: raw === null ? null : JSON.parse(raw), changed_at: at };
  const put = (keepalive: boolean) => apiSend('PUT', '/drafts', body, savedBody, undefined, { keepalive });
  const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  const outlives = keepaliveBytes + bytes < KEEPALIVE_MAX_BYTES;
  if (outlives) keepaliveBytes += bytes;
  put(outlives)
    .finally(() => {
      if (outlives) keepaliveBytes -= bytes;
    })
    .catch((failure) => {
      // The browser may have refused only the keepalive.
      if (!outlives) throw failure;
      return put(false);
    })
    .catch(() => {
      // The stamp is newer than the daemon's, so the next `syncDrafts` sends it.
    });
}

subscribeStored((key) => {
  if (!isDraftKey(key)) return;
  const raw = rawStored(key);
  if (raw === (known.get(key) ?? null)) return;
  known.set(key, raw);
  const at = nextStamp(key);
  stamp(key, at);
  send(key, at);
});

subscribeOtherTabs((key) => {
  if (!isDraftKey(key)) return;
  const before = known.get(key) ?? null;
  known.set(key, rawStored(key));
  if (!takeStored(key)) known.set(key, before);
});

/** Takes a draft changed in another window, unless this one holds a newer change. */
export function takeDraft({ key, value, changed_at }: Draft): void {
  if ((stamps()[key] ?? '') >= changed_at) return;
  const raw = value == null ? null : JSON.stringify(value);
  const before = known.get(key) ?? null;
  known.set(key, raw);
  if (takeStored(key, raw)) stamp(key, changed_at);
  else known.set(key, before);
}

/** Puts the words of a draft about to give way to another browser's in the stash; false when it took none. */
function stashWords(key: string, raw: string): boolean {
  const text: unknown = JSON.parse(raw);
  return typeof text === 'string' && stashAside(key, { text, skills: [], carried: [] });
}

/** Brings this browser and the daemon to the same drafts; run each time the socket opens. */
export async function syncDrafts(): Promise<void> {
  const answer = await apiGet('/drafts', listBody).catch(() => null);
  if (answer === null) return;
  const kept = new Map(answer.data.map((draft) => [draft.key, draft]));
  // Written before the daemon kept drafts, with no room in the stash: this browser keeps its own.
  const own = new Set<string>();
  for (const key of new Set([...storedKeys().filter(isDraftKey), ...Object.keys(stamps())])) {
    const draft = kept.get(key);
    const at = stamps()[key];
    const raw = rawStored(key);
    if (raw === null && (draft?.value ?? null) === null) {
      if (draft) continue;
      const { [key]: _gone, ...rest } = stamps();
      writeStored(STAMPS_KEY, rest, {});
    } else if (at !== undefined) {
      if (!draft || draft.changed_at < at) send(key, at);
    } else if (raw !== null) {
      // Written before the daemon kept drafts.
      if ((draft?.value ?? null) === null) {
        const now = nextStamp(key, draft?.changed_at);
        stamp(key, now);
        send(key, now);
      } else if (raw !== JSON.stringify(draft?.value) && !stashWords(key, raw)) own.add(key);
    }
  }
  const cleared: Record<string, string> = {};
  for (const draft of answer.data) {
    if (own.has(draft.key)) continue;
    if (draft.value != null || rawStored(draft.key) !== null) takeDraft(draft);
    // Its stamp alone, so words typed here next are newer even when this clock is behind.
    else if ((stamps()[draft.key] ?? '') < draft.changed_at) cleared[draft.key] = draft.changed_at;
  }
  writeStored(STAMPS_KEY, { ...stamps(), ...cleared }, {});
}
