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
