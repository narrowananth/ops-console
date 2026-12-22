import { z } from 'zod';
import { useStored, useStoredValue } from './remember';

/**
 * Settings › Chat choices this browser keeps, as t3code keeps them per client: how the composer sends, what it does with
 * images and the `/` menu, and how a Session's conversation opens and draws.
 */

/** What Enter does in the composer (t3code's `sendShortcut`). */
export enum SendShortcut {
  /** Enter sends; Shift+Enter adds a line. */
  Enter = 'enter',
  /** Enter sends a one-line message; once it has two lines Enter adds a line and mod+Enter sends. */
  ModEnterMultiline = 'mod-enter-multiline',
  /** Enter adds a line; mod+Enter sends. */
  ModEnter = 'mod-enter',
}

/** Which tool steps the conversation shows (t3code's `toolCallVisibility`). Approvals, questions and errors always show. */
export enum ToolCallVisibility {
  ShowAll = 'all',
  /** A step that failed still shows. */
  HideSuccessful = 'hide-successful',
  HideAll = 'hide-all',
  /** Only the agent's last message of each turn, with the operator's messages. */
  Zen = 'zen',
}

/** How an agent's reply draws while it streams (t3code's `responseStreamingMode`, plus Live, which it had before). */
export enum ResponseStreaming {
  /** Each word as it arrives. */
  Live = 'live',
  /** Each paragraph or code block once it is complete. */
  Paragraph = 'paragraph',
  /** The reply once the turn ends. */
  Turn = 'turn',
}

export const SEND_SHORTCUT_KEY = 'chat.send-shortcut';
export const RESIZE_IMAGES_KEY = 'chat.resize-images';
export const SKILLS_IN_SLASH_KEY = 'chat.skills-in-slash';
export const OPEN_AT_LAST_MESSAGE_KEY = 'chat.open-at-last-message';
export const TOOL_CALLS_KEY = 'chat.tool-calls';
export const RESPONSE_STREAMING_KEY = 'chat.response-streaming';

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

/**
 * What a key in the composer does under the Send shortcut: send, add a line, or nothing the composer handles (a
 * keybinding takes it). `mod` is Cmd on macOS and Ctrl elsewhere.
 */
export function enterAction(
  shortcut: SendShortcut,
  text: string,
  keys: { mod: boolean; shift: boolean; other: boolean },
): 'send' | 'line' | 'pass' {
  if (keys.other) return 'pass';
  if (keys.mod) return shortcut === SendShortcut.Enter || keys.shift ? 'pass' : 'send';
  if (keys.shift) return 'line';
  if (shortcut === SendShortcut.Enter) return 'send';
  if (shortcut === SendShortcut.ModEnterMultiline) return text.includes('\n') ? 'line' : 'send';
  return 'line';
}

/**
 * The part of a streaming reply Response streaming shows: all of it live, up to its last finished paragraph or code
 * block by paragraph, nothing until the turn ends by turn.
 */
export function streamedText(text: string, mode: ResponseStreaming): string {
  if (mode === ResponseStreaming.Live) return text;
  if (mode === ResponseStreaming.Turn) return '';
  let shown = 0;
  let fenced = false;
  let at = 0;
  for (const line of text.split('\n')) {
    const end = at + line.length + 1;
    // The last line has no newline after it yet: it is still arriving.
    if (end > text.length) break;
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      if (!fenced) shown = end;
    } else if (!fenced && line.trim() === '' && at > 0) shown = end;
    at = end;
  }
  return text.slice(0, shown).trimEnd();
}
