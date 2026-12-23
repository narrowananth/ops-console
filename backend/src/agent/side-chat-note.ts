/** A side chat's title until its first message names it (docs/specs/composer-and-conversation.md). */
export const SIDE_CHAT_TITLE = 'Side chat';

/** What a side chat's runs are told about the Session they ask beside, in their system prompt. */
export function sideChatNote(parent: { id: string; title: string }): string {
  return `Side chat. This Session is a side chat beside the Session "${parent.title}" (session:${parent.id}), which may still be working in the same folder. The operator asks a side question here so that Session's history stays clean: answer it here, and change files only when asked. This conversation may start with that Session's conversation up to its last finished reply. Read what you have not seen of it, or all of it when it is not here, with the read_session tool and session_id ${parent.id}, when the question needs it.`;
}
