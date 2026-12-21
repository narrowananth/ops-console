import type { Message } from '@ops-console/shared';
import { unpackMessage } from './queued-message';

/** One prompt the operator sent in the Session, as the composer can hold it again. */
export type RecallEntry = { id: string; prompt: string };
/** Where recall stands: the entry on show, and its words, to tell a recalled prompt from one edited since. */
export type RecallPosition = { id: string; recalled: string };
export type RecallStep = { position: RecallPosition | null; prompt: string };

/**
 * The words of a sent message without what the console appended (the file list, the element blocks), and without the
 * chips of files the recalled prompt cannot carry: a recall brings back words, skills and mentions, never files.
 */
export function recallablePrompt(message: Message): string {
  const sent = message.parts.map((part) => ('text' in part ? part.text : '')).join('\n');
  return unpackMessage(sent)
    .text.replace(/ ?\[📎 [^\]\n]+\] ?/g, ' ')
    .trim();
}

/** The Session's sent prompts, oldest first; a prompt sent twice in a row is one entry, the later. */
export function recallEntries(messages: readonly Message[]): RecallEntry[] {
  const entries: RecallEntry[] = [];
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const prompt = recallablePrompt(message);
    if (prompt === '') continue;
    const entry = { id: message.id, prompt };
    if (entries.at(-1)?.prompt === prompt) entries[entries.length - 1] = entry;
    else entries.push(entry);
  }
  return entries;
}

function findActive(entries: readonly RecallEntry[], position: RecallPosition): number {
  const byId = entries.findIndex((entry) => entry.id === position.id);
  return byId >= 0 ? byId : entries.findLastIndex((entry) => entry.prompt === position.recalled);
}

/**
 * One step of ArrowUp (`backward`) or ArrowDown (`forward`), t3code's `stepComposerPromptHistory`: Up in an empty box,
 * or on a recalled prompt not edited since, shows the one before; Down goes forward and, past the newest, empties the
 * box. Null when the key is not a recall and the box keeps it.
 */
export function stepRecall(input: {
  direction: 'backward' | 'forward';
  entries: readonly RecallEntry[];
  position: RecallPosition | null;
  current: string;
}): RecallStep | null {
  const { entries, position, current } = input;
  const active = position && position.recalled === current ? findActive(entries, position) : -1;
  const recall = (entry: RecallEntry): RecallStep => ({
    position: { id: entry.id, recalled: entry.prompt },
    prompt: entry.prompt,
  });
  if (input.direction === 'backward') {
    if (active < 0 && current.length > 0) return null;
    const entry = entries[active < 0 ? entries.length - 1 : active - 1];
    return entry ? recall(entry) : null;
  }
  if (active < 0) return null;
  const entry = entries[active + 1];
  return entry ? recall(entry) : { position: null, prompt: '' };
}
