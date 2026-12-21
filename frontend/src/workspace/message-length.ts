import { MESSAGE_MAX_CHARS, PASTE_AS_FILE_LIMIT } from '@ops-console/shared';

/** The composer counts the characters from here up, so the cap does not come as a surprise. */
export const COUNT_FROM = 100_000;

/** How many characters past the cap a message is; 0 when it fits. */
export const overBy = (length: number) => Math.max(0, length - MESSAGE_MAX_CHARS);

/** What the box says over the cap (t3code `getComposerPromptLengthValidationMessage`). */
export function tooLongNote(length: number): string | null {
  const excess = overBy(length);
  if (excess === 0) return null;
  const count = excess.toLocaleString('en-US');
  return `Prompt is ${count} ${excess === 1 ? 'character' : 'characters'} over the ${MESSAGE_MAX_CHARS.toLocaleString('en-US')}-character limit. Shorten or split it before sending.`;
}

/** The count beside the box near the cap, as `108,000 / 120,000`; null below `COUNT_FROM`. */
export const lengthCount = (length: number) =>
  length < COUNT_FROM ? null : `${length.toLocaleString('en-US')} / ${MESSAGE_MAX_CHARS.toLocaleString('en-US')}`;

const encoder = new TextEncoder();

/**
 * Whether pasted text goes in as a `pasted-text.txt` file rather than into the words (t3code `pastedTextDisposition`):
 * 32 KiB or more, counted in characters or in UTF-8 bytes, or any paste that would take the message past the cap.
 * mod+Shift+V just before (`inline`) pastes it as text all the same.
 */
export function pastesAsFile(text: string, messageLength: number, replaced: number, inline: boolean): boolean {
  if (inline || text.length === 0) return false;
  if (messageLength - replaced + text.length > MESSAGE_MAX_CHARS) return true;
  return text.length >= PASTE_AS_FILE_LIMIT || encoder.encode(text).byteLength >= PASTE_AS_FILE_LIMIT;
}

/** mod+Shift+V, the paste-as-text shortcut; `KeyV` stands in for a layout whose V key types another letter. */
export function isPasteAsText(event: KeyboardEvent, mac: boolean): boolean {
  const key = event.key.toLowerCase();
  const v = /^[a-z]$/.test(key) ? key === 'v' : event.code === 'KeyV';
  return (
    v && event.shiftKey && !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}
