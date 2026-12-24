import { type QueuedMessage, skillRefSchema } from '@ops-console/shared';
import { z } from 'zod';
import { readStored, useStored, writeStored } from '../lib/remember';
import { clearAttachments, keepAttachments, readAttachments, useAttachments } from './attachments';
import { listedAsSaved, type MessageDraft } from './message-box';
import { type Picked, pickedSchema, useElementPicks } from './picked-elements';
import { stashAside } from './prompt-stash';
import { unpackMessage } from './queued-message';

/**
 * The edit of a queued message, in the composer: one per Session, kept by Session in this browser apart from the
 * Session's Draft, so the Draft is as it was when the edit closes (t3code `useQueuedRunEdit`). The words, skills and
 * carried elements sit here; the files and the picked elements in lists of their own. A reload reopens it.
 */
const editKey = (sessionId: string) => `workspace.queued-edit.${sessionId}`;
const filesKey = (sessionId: string) => `workspace.queued-edit-attachments.${sessionId}`;
const picksKey = (sessionId: string) => `workspace.queued-edit-picks.${sessionId}`;

export const carriedSchema = z.array(z.object({ page: z.string(), selector: z.string(), block: z.string() }));
const editSchema = z
  .object({
    message_id: z.string(),
    /** The words as the edit opened, to tell an unsaved change from none. */
    original: z.string(),
    text: z.string(),
    skills: z.array(skillRefSchema),
    carried: carriedSchema,
  })
  .nullable();
export type QueuedEdit = NonNullable<z.infer<typeof editSchema>>;
type Change<T> = T | ((now: T) => T);

/**
 * Opens the queued message in the composer as the operator wrote it: words with a chip per file, files, elements. An
 * edit of it that is open already stays as it is, and a changed edit of another message goes to the stash; false, with
 * that edit still open, when the stash is full.
 */
export function openQueuedEdit(sessionId: string, message: QueuedMessage): boolean {
  const open = readQueuedEdit(sessionId);
  if (open?.message_id === message.id) return true;
  if (open && open.text !== open.original && !stashQueuedEdit(sessionId, open)) return false;
  const { text, files, picks } = unpackMessage(message.text);
  keepAttachments(filesKey(sessionId), listedAsSaved(files));
  writeStored<Picked[]>(picksKey(sessionId), [], []);
  writeStored<QueuedEdit | null>(
    editKey(sessionId),
    { message_id: message.id, original: text, text, skills: [], carried: picks },
    null,
  );
  return true;
}

/** Puts the edit in the stash with its files and elements; false when the stash took none. */
export const stashQueuedEdit = (sessionId: string, edit: QueuedEdit): boolean =>
  stashAside(sessionId, {
    id: `queued-${edit.message_id}`,
    text: edit.text,
    skills: edit.skills,
    carried: edit.carried,
    files: readAttachments(filesKey(sessionId)),
    picks: readStored(picksKey(sessionId), z.array(pickedSchema), []),
  });

/** Closes the edit and forgets it. The files it attached stay in the Session's folder. */
export function closeQueuedEdit(sessionId: string): void {
  clearAttachments(filesKey(sessionId));
  writeStored<Picked[]>(picksKey(sessionId), [], []);
  writeStored<QueuedEdit | null>(editKey(sessionId), null, null);
}

/** A save went through: closes the edit, or keeps it open when the operator typed on since `sent`. */
export function settleQueuedEdit(sessionId: string, messageId: string, sent: string): void {
  const open = readQueuedEdit(sessionId);
  if (open?.message_id !== messageId) return;
  if (open.text === sent) closeQueuedEdit(sessionId);
  else writeStored<QueuedEdit | null>(editKey(sessionId), { ...open, original: sent }, null);
}

/** The open edit, read now rather than from a render. */
export const readQueuedEdit = (sessionId: string) => readStored(editKey(sessionId), editSchema, null);

/** The Session's open edit of a queued message, and the draft the composer edits it in. */
export function useQueuedEdit(sessionId: string): { edit: QueuedEdit | null; draft: MessageDraft } {
  const [edit, setEdit] = useStored(editKey(sessionId), editSchema, null, 'typing');
  const attachments = useAttachments(sessionId, filesKey(sessionId));
  const elements = useElementPicks(picksKey(sessionId), attachments);
  const field =
    <K extends 'text' | 'skills' | 'carried'>(name: K) =>
    (next: Change<QueuedEdit[K]>) =>
      setEdit((now) =>
        now === null
          ? now
          : {
              ...now,
              [name]: typeof next === 'function' ? (next as (was: QueuedEdit[K]) => QueuedEdit[K])(now[name]) : next,
            },
      );
  return {
    edit,
    draft: {
      text: edit?.text ?? '',
      setText: field('text'),
      skills: edit?.skills ?? [],
      setSkills: field('skills'),
      carried: edit?.carried ?? [],
      setCarried: field('carried'),
      attachments,
      elements,
    },
  };
}
