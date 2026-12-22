import { z } from 'zod';
import { useStored, useStoredValue } from './remember';

/** Settings › Chat › Send shortcut: which key sends, per browser (t3code's `sendShortcut`). */
export const SEND_SHORTCUT_KEY = 'chat.send-shortcut';
/** Settings › Chat › Resize image attachments: images over 2000px on the long edge are scaled down before upload. */
export const RESIZE_IMAGES_KEY = 'chat.resize-images';
/** Settings › Chat › Rich text composer: Markdown is styled as it is typed, with list, code block and Markdown keys. */
export const COMPOSER_RICH_TEXT_KEY = 'chat.composer-rich-text';

/**
 * `enter`: Enter sends, Shift+Enter adds a line. `mod-enter-multiline`: Enter sends a one-line message; once the
 * message has a line break, Enter adds a line and mod+Enter sends. `mod-enter`: Enter always adds a line and mod+Enter
 * sends.
 */
export const SendShortcut = {
  Enter: 'enter',
  ModEnterMultiline: 'mod-enter-multiline',
  ModEnter: 'mod-enter',
} as const;
export type SendShortcut = (typeof SendShortcut)[keyof typeof SendShortcut];
const sendShortcutSchema = z.enum(['enter', 'mod-enter-multiline', 'mod-enter']);

/** The longest edge, in pixels, an attached image keeps when Resize image attachments is on. */
export const IMAGE_MAX_EDGE = 2000;

export const useSendShortcut = () => useStored(SEND_SHORTCUT_KEY, sendShortcutSchema, SendShortcut.Enter);
export const useSendShortcutValue = () => useStoredValue(SEND_SHORTCUT_KEY, sendShortcutSchema, SendShortcut.Enter);
export const useResizeImages = () => useStored(RESIZE_IMAGES_KEY, z.boolean(), true);
export const useComposerRichText = () => useStored(COMPOSER_RICH_TEXT_KEY, z.boolean(), true);
export const useComposerRichTextValue = () => useStoredValue(COMPOSER_RICH_TEXT_KEY, z.boolean(), true);

/** Whether Enter adds a line rather than sending `text`, so mod+Enter is what sends. */
export const sendNeedsModifier = (shortcut: SendShortcut, text: string) =>
  shortcut === SendShortcut.ModEnter || (shortcut === SendShortcut.ModEnterMultiline && /[\r\n]/.test(text));

/** The keys the composer's hints name for sending `text` and for a new line, as this platform writes them. */
export function sendKeys(shortcut: SendShortcut, text: string, mac: boolean): { send: string; newLine: string } {
  const modEnter = mac ? '⌘Enter' : 'Ctrl+Enter';
  return sendNeedsModifier(shortcut, text)
    ? { send: modEnter, newLine: 'Enter' }
    : { send: 'Enter', newLine: 'Shift+Enter' };
}

/** The send button's hint for a message with nothing running: which key sends and which adds a line. */
export function sendHint(shortcut: SendShortcut, text: string, mac: boolean): string {
  const keys = sendKeys(shortcut, text, mac);
  const base = `${keys.send} sends. ${keys.newLine} adds a new line.`;
  return shortcut === SendShortcut.ModEnterMultiline && keys.send === 'Enter'
    ? `${base} Once the message has more than one line, ${mac ? '⌘Enter' : 'Ctrl+Enter'} sends.`
    : base;
}
