import { type Message, splitAttachments } from '@ops-console/shared';
import type { TitleMessage } from '../text-generation/prompts';

/**
 * A conversation as a text generator reads it: each finished message's words, the operator's with the names of the files
 * they attached. A message still streaming is left out.
 */
export function conversationText(messages: readonly Message[]): TitleMessage[] {
  return messages.flatMap((message): TitleMessage[] => {
    if (message.status === 'streaming') return [];
    const text = message.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n');
    if (message.role !== 'user') return [{ role: 'assistant', text }];
    const { text: typed, attachments } = splitAttachments(text);
    const names = attachments.map((file) => file.name).join(', ');
    return [{ role: 'user', text: [typed, ...(names ? [`[Attachments: ${names}]`] : [])].join('\n') }];
  });
}
