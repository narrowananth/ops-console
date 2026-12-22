import { z } from 'zod';
import { ResponseStreaming, SendShortcut, ToolCallVisibility } from './chat-choices';
import { useStored, useStoredValue } from './remember';

export { enterAction, ResponseStreaming, SendShortcut, streamedText, ToolCallVisibility } from './chat-choices';

/**
 * Settings › Chat choices this browser keeps, as t3code keeps them per client: how the composer sends, what it does with
 * images and the `/` menu, and how a Session's conversation opens and draws.
 */

export const SEND_SHORTCUT_KEY = 'chat.send-shortcut';
export const RESIZE_IMAGES_KEY = 'chat.resize-images';
export const SKILLS_IN_SLASH_KEY = 'chat.skills-in-slash';
export const OPEN_AT_LAST_MESSAGE_KEY = 'chat.open-at-last-message';
export const TOOL_CALLS_KEY = 'chat.tool-calls';
export const RESPONSE_STREAMING_KEY = 'chat.response-streaming';
/** Settings › Chat › Rich text composer: Markdown is styled as it is typed, with list, code block and Markdown keys. */
export const COMPOSER_RICH_TEXT_KEY = 'chat.composer-rich-text';

const sendShortcutSchema = z.enum(SendShortcut);
const toolCallsSchema = z.enum(ToolCallVisibility);
const streamingSchema = z.enum(ResponseStreaming);

export const useSendShortcutSetting = () => useStored(SEND_SHORTCUT_KEY, sendShortcutSchema, SendShortcut.Enter);
export const useSendShortcut = () => useStoredValue(SEND_SHORTCUT_KEY, sendShortcutSchema, SendShortcut.Enter);
export const useResizeImagesSetting = () => useStored(RESIZE_IMAGES_KEY, z.boolean(), true);
export const useSkillsInSlashSetting = () => useStored(SKILLS_IN_SLASH_KEY, z.boolean(), false);
export const useSkillsInSlash = () => useStoredValue(SKILLS_IN_SLASH_KEY, z.boolean(), false);
export const useOpenAtLastMessageSetting = () => useStored(OPEN_AT_LAST_MESSAGE_KEY, z.boolean(), false);
export const useOpenAtLastMessage = () => useStoredValue(OPEN_AT_LAST_MESSAGE_KEY, z.boolean(), false);
export const useToolCallsSetting = () => useStored(TOOL_CALLS_KEY, toolCallsSchema, ToolCallVisibility.ShowAll);
export const useToolCalls = () => useStoredValue(TOOL_CALLS_KEY, toolCallsSchema, ToolCallVisibility.ShowAll);
export const useResponseStreamingSetting = () =>
  useStored(RESPONSE_STREAMING_KEY, streamingSchema, ResponseStreaming.Live);
export const useResponseStreaming = () =>
  useStoredValue(RESPONSE_STREAMING_KEY, streamingSchema, ResponseStreaming.Live);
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
