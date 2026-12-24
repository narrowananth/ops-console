import { type Message, type Repo, type Session, type SkillRef, skillRefSchema } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { z } from 'zod';
import { type Placement, placedProps } from '../agents/timeline-context';
import { Button } from '../components/ui/button';
import { readStored, storedKeys, useStored, useStoredValue, writeStored } from '../lib/remember';
import { clearAttachments, keepAttachments, readAttachments, useAttachments } from './attachments';
import type { ComposerCommand } from './composer-menus';
import { listedAsSaved, MessageBox, type MessageDraft, outgoing } from './message-box';
import type { MessageEditorHandle } from './message-editor';
import { overBy } from './message-length';
import { type Picked, pickedSchema, useElementPicks } from './picked-elements';
import { stashAside } from './prompt-stash';
import { unpackMessage } from './queued-message';

/**
 * The edit of a sent prompt keeps its parts in this browser by Session and message, apart from the composer's Draft:
 * the words, the skill and the carried elements here, the files and the picked elements in lists of their own.
 */
const editKey = (sessionId: string, messageId: string) => `workspace.edit.${sessionId}.${messageId}`;
const filesKey = (sessionId: string, messageId: string) => `workspace.edit-attachments.${sessionId}.${messageId}`;
const picksKey = (sessionId: string, messageId: string) => `workspace.edit-picks.${sessionId}.${messageId}`;

const editSchema = z
  .object({
    text: z.string(),
    skills: z.array(skillRefSchema),
    carried: z.array(z.object({ page: z.string(), selector: z.string(), block: z.string() })),
    /** Why the last Revert and rerun was refused: the box came back with it. */
    error: z.string().nullable(),
  })
  .nullable();
type EditDraft = NonNullable<z.infer<typeof editSchema>>;
type Change<T> = T | ((now: T) => T);

/** Whether the prompt has an edit open, which the conversation draws in its place. */
export function useEditOpen(sessionId: string, messageId: string | undefined): boolean {
  const open = useStoredValue(editKey(sessionId, messageId ?? ''), editSchema, null) !== null;
  return messageId !== undefined && open;
}

/**
 * Opens the edit of a sent prompt as the operator wrote it: their words with a chip where each file sat, every file it
 * listed, its skill and the elements it carried. The list of paths the console appended is rebuilt on rerun. An edit
 * kept for the prompt opens as it was left.
 */
export function openEdit(sessionId: string, message: Message): void {
  if (readStored(editKey(sessionId, message.id), editSchema, null) !== null) return;
  const { text, files, picks } = unpackMessage(
    message.parts.map((part) => ('text' in part ? part.text : '')).join('\n'),
  );
  keepAttachments(filesKey(sessionId, message.id), listedAsSaved(files));
  writeStored<Picked[]>(picksKey(sessionId, message.id), [], []);
  const skills = message.skill ? [{ kind: message.skill.kind, name: message.skill.name }] : [];
  writeStored<EditDraft | null>(editKey(sessionId, message.id), { text, skills, carried: picks, error: null }, null);
}

/** An edit of a prompt that is no longer the last has no place in the conversation: it goes to the stash. */
export function stashOldEdits(sessionId: string, isOld: (messageId: string) => boolean): void {
  const start = editKey(sessionId, '');
  for (const key of storedKeys()) {
    const messageId = key.slice(start.length);
    if (!key.startsWith(start) || !isOld(messageId)) continue;
    const edit = readStored(key, editSchema, null);
    if (edit === null) continue;
    const files = readAttachments(filesKey(sessionId, messageId));
    const picks = readStored(picksKey(sessionId, messageId), z.array(pickedSchema), []);
    const { text, skills, carried } = edit;
    if (stashAside(sessionId, { id: `edit-${messageId}`, text, skills, carried, files, picks }))
      closeEdit(sessionId, messageId);
  }
}

/** Closes the edit and forgets it. The files it attached stay in the Session's folder. */
export function closeEdit(sessionId: string, messageId: string): void {
  clearAttachments(filesKey(sessionId, messageId));
  writeStored<Picked[]>(picksKey(sessionId, messageId), [], []);
  writeStored<EditDraft | null>(editKey(sessionId, messageId), null, null);
}

/**
 * The last prompt being edited, in its place in the conversation: the composer's own message box with its menus,
 * files, paste, drop and picked elements, kept through a page switch or a reload until Cancel or a rerun. Revert and
 * rerun closes it at once; a refused rerun brings it back with why.
 */
export function EditPrompt({
  session,
  repos,
  commands,
  message,
  busy,
  onRerun,
  placement,
}: {
  session: Session;
  repos: Repo[];
  commands: ComposerCommand[];
  message: Message;
  /** A run is going, so the prompt cannot run again yet. */
  busy: boolean;
  onRerun: (messageId: string, text: string, skill: SkillRef | undefined) => Promise<unknown>;
  /** Where the timeline's virtual list puts the edit. */
  placement?: Placement;
}) {
  const sessionId = session.id;
  const [edit, setEdit] = useStored(editKey(sessionId, message.id), editSchema, null, 'typing');
  const attachments = useAttachments(sessionId, filesKey(sessionId, message.id));
  const elements = useElementPicks(picksKey(sessionId, message.id), attachments);
  const editor = useRef<MessageEditorHandle>(null);
  useEffect(() => {
    editor.current?.focusEnd();
  }, []);
  const field =
    <K extends keyof EditDraft>(name: K) =>
    (next: Change<EditDraft[K]>) =>
      setEdit((now) =>
        now === null
          ? now
          : {
              ...now,
              [name]: typeof next === 'function' ? (next as (was: EditDraft[K]) => EditDraft[K])(now[name]) : next,
            },
      );
  const draft: MessageDraft = {
    text: edit?.text ?? '',
    setText: field('text'),
    skills: edit?.skills ?? [],
    setSkills: field('skills'),
    carried: edit?.carried ?? [],
    setCarried: field('carried'),
    attachments,
    elements,
  };
  const sending = outgoing(draft);
  const blocked = busy ? 'The agent is working. Wait for the run to end, or stop it, then rerun.' : null;
  const tooLong = overBy(sending.text.length) > 0;
  const rerun = () => {
    if (edit === null || blocked !== null || sending.empty || sending.uploading || tooLong) return;
    const before = { edit, files: attachments.saved(sending.attached), picks: elements.picks };
    closeEdit(sessionId, message.id);
    onRerun(message.id, sending.text, sending.skill).catch((failure: unknown) => {
      keepAttachments(filesKey(sessionId, message.id), before.files);
      writeStored(picksKey(sessionId, message.id), before.picks, []);
      writeStored<EditDraft | null>(
        editKey(sessionId, message.id),
        { ...before.edit, error: failure instanceof Error ? failure.message : String(failure) },
        null,
      );
    });
  };

  return (
    <li
      aria-label="Your message"
      data-message-id={message.id}
      {...placedProps(placement)}
      className="mx-5 my-2 flex flex-col gap-2 rounded-xl border border-line bg-surface px-5 py-3.5"
    >
      <span className="text-xs tracking-[0.08em] text-neutral-700 uppercase">You · editing</span>
      <MessageBox
        session={session}
        repos={repos}
        commands={commands}
        draft={draft}
        label="Edit message"
        handle={editor}
        takesPicks
        placeholder="Edit the message. @ files, $ skills, / commands, & repos"
        onSubmit={rerun}
        toolbar={
          <>
            <Button className="px-3 py-1 text-xs" onClick={() => closeEdit(sessionId, message.id)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              className="px-3 py-1 text-xs"
              title={
                blocked ??
                (sending.uploading
                  ? 'Waiting for the attached files to upload'
                  : 'Puts back the files the agent edited since this message, then runs the edited text. Enter does the same.')
              }
              disabled={blocked !== null || sending.empty || sending.uploading || tooLong}
              onClick={rerun}
            >
              Revert and rerun
            </Button>
          </>
        }
      />
      <p className={`m-0 text-xs ${blocked ? 'text-accent-700' : 'text-neutral-700'}`}>
        {blocked ?? 'Puts back the files the agent edited since this message, then runs it again.'}
      </p>
      {edit?.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {edit.error}
        </p>
      )}
    </li>
  );
}
