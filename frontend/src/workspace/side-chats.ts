import type { Session } from '@ops-console/shared';
import { z } from 'zod';
import { readStored, useStored, writeStored } from '../lib/remember';
import { sessionDraftKey } from './links';
import { sessionLink } from './mentions';

/** Where side chats open: a tab in the right panel beside their Session, or the main view (t3code's setting). */
export enum SideChatOpenIn {
  Panel = 'panel',
  Main = 'main',
}

export const SIDE_CHAT_OPEN_IN_KEY = 'side-chat-open-in';

/** Settings › Chat: "Open side chats in", kept per browser as t3code keeps it per client. */
export function useSideChatOpenIn() {
  return useStored(SIDE_CHAT_OPEN_IN_KEY, z.enum(SideChatOpenIn), SideChatOpenIn.Panel);
}

/** The side chat a Session shows in its right panel, kept per browser. */
export const openSideChatKey = (sessionId: string) => `workspace.side-chat.${sessionId}`;

export const openSideChatSchema = z.string().nullable();

/** Shows the side chat as the right panel's tab beside its Session; the other surfaces fold, as one column holds one. */
export function showSideChatInPanel(parentId: string, chatId: string): void {
  writeStored('workspace.session-browser-open', false, false);
  writeStored('workspace.session-diff-open', false, false);
  writeStored(openSideChatKey(parentId), chatId, null);
}

/** Leaves `draft` unsent in the side chat's composer: Ask in side chat quotes the passage there. */
export function draftSideChat(chatId: string, draft: string): void {
  writeStored(sessionDraftKey(chatId), draft, '');
}

/** The passage as quoted lines, for the composer and the agent: `> ` before each line. */
export const quoted = (passage: string) =>
  passage
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

/**
 * Add to chat: the side chat goes into its Session's next message as a Session chip, after what is typed there, and
 * the agent reads it on demand.
 */
export function addSideChatToSession(parentId: string, chat: Pick<Session, 'id' | 'title'>): void {
  const key = sessionDraftKey(parentId);
  const now = readStored(key, z.string(), '');
  const link = sessionLink(chat.title, chat.id);
  if (now.includes(link)) return;
  const joined = now.trim() === '' ? `${link} ` : `${now.replace(/\s*$/, '')} ${link} `;
  writeStored(key, joined, '');
}

/** A click that asks for the main view: Cmd or Ctrl held, or the middle button (t3code `sideThreadOpenIntentOf`). */
export const wantsMainView = (event: { metaKey: boolean; ctrlKey: boolean; button: number }) =>
  event.metaKey || event.ctrlKey || event.button === 1;
