import type { Repo } from '@ops-console/shared';
import { type EditedMessage, type Message, type Session, SessionState, type SkillRef } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApprovalPrompts } from '../agents/approval-prompts';
import { PlayRun } from '../agents/play-run';
import { QuestionPanel, trailingQuestions } from '../agents/question-panel';
import { SecretRequestCards } from '../agents/secret-request-card';
import { StopRun } from '../agents/stop-run';
import { PaperClip } from '../components/ui/attachment-viewer';
import { useRunQueue, useSendMessage, warmSession } from '../lib/queries';
import { useStored } from '../lib/remember';
import { useAttachments } from './attachments';
import type { ComposerCommand } from './composer-menus';
import { ComposerSettings } from './composer-settings';
import { DeleteQueued } from './delete-queued';
import { sessionDraftKey } from './links';
import { CHIP_CLASS } from './mentions';
import { listedAsSaved, MessageBox, type MessageDraft, outgoing } from './message-box';
import type { MessageEditorHandle } from './message-editor';
import { draftPicksKey, useElementPicks } from './picked-elements';
import { type UnpackedMessage, unpackMessage } from './queued-message';

/** Whether the focus is in a place the operator types into. */
const inField = (element: Element | null) =>
  element instanceof HTMLElement && (element.isContentEditable || element.matches('input, textarea, select'));

/** What the last edit or delete did to the files, until the operator closes it or sends again. */
export type Reverted = { result: Pick<EditedMessage, 'reverted' | 'revert_error'>; deleted: boolean };

/**
 * Everything below the conversation: the Approval prompts, the question panel, the queued message and the message box.
 * The draft lives here, so a key redraws this and not the conversation above it.
 */
export function SessionComposer({
  session,
  repos,
  lastMessage,
  commands,
  reverted,
  takesPicks,
  onSent,
  onRevertedClose,
}: {
  session: Session;
  repos: Repo[];
  /** The conversation's last message: a question the agent ended on is answered here. */
  lastMessage: Message | undefined;
  /** What the `/` menu lists besides `skills` and `files`: the actions of the Session's view. */
  commands: ComposerCommand[];
  reverted: Reverted | null;
  /** False while a message is being edited, whose box takes the elements picked. */
  takesPicks: boolean;
  onSent: () => void;
  onRevertedClose: () => void;
}) {
  const id = session.id;
  const send = useSendMessage(id);
  // What the operator typed while the agent was working: the daemon keeps it and sends it when the run ends, unless the
  // operator stops the run, which holds it for Send now.
  const queue = useRunQueue(id);
  const [text, setText] = useStored(sessionDraftKey(id), z.string(), '', 'typing');
  const [skills, setSkills] = useState<SkillRef[]>([]);
  const [carried, setCarried] = useState<UnpackedMessage['picks']>([]);
  const attachments = useAttachments(id);
  const elements = useElementPicks(draftPicksKey(id), attachments);
  const draft: MessageDraft = { text, setText, skills, setSkills, carried, setCarried, attachments, elements };
  const editor = useRef<MessageEditorHandle>(null);
  // The view is made anew for each Session, so this runs when one opens: the cursor goes to the end of its draft,
  // unless the operator is typing in another field.
  useEffect(() => {
    if (!inField(document.activeElement)) editor.current?.focusEnd();
  }, []);
  const running = session.state === SessionState.Working || session.state === SessionState.WaitingApproval;
  const queued = session.queued_message;
  // A question waiting on the operator still holds the run: the next message answers it.
  const busy = running || session.state === SessionState.WaitingInput;
  const message = outgoing(draft);
  const { empty, uploading } = message;
  const questions =
    session.state === SessionState.WaitingInput && lastMessage?.role === 'agent'
      ? trailingQuestions(lastMessage.parts)
      : [];
  // The box empties at the click; a message the daemon refused comes back, in front of anything typed since.
  const putBack = (typed: string) => setText((now) => (now.trim() === '' ? typed : `${typed}\n\n${now}`));
  const submit = () => {
    if (empty || queued !== null || uploading) return;
    onSent();
    const typed = text;
    const sentPicks = elements.picks;
    const sentCarried = carried;
    const sentFiles = attachments.saved(message.attached);
    const kept = skills;
    // The files leave the Draft at the click. A promise, not the mutation's own callbacks, settles it: it runs after
    // the operator moved to another Session, so a sent file never stays to go out again.
    attachments.remove(message.attached);
    setText('');
    setCarried([]);
    setSkills([]);
    const sent = () => elements.drop(sentPicks.map((pick) => pick.id));
    const refused = () => {
      attachments.restore(sentFiles);
      putBack(typed);
      setSkills(kept);
      setCarried(sentCarried);
    };
    if (running) {
      queue.queue.mutateAsync(message.text).then(sent, refused);
      return;
    }
    send.mutateAsync({ text: message.text, ...(message.skill ? { skill: message.skill } : {}) }).then(sent, refused);
  };

  return (
    <div className="flex flex-col gap-2 px-6 pb-4">
      <ApprovalPrompts sessionId={id} />
      <SecretRequestCards sessionId={id} />
      {questions.length > 0 && (
        <QuestionPanel
          // A new question set starts at its first question.
          key={questions.map((question) => question.text).join('\n')}
          questions={questions}
          pending={send.isPending}
          onSend={(answer) => send.mutate(answer)}
        />
      )}
      {session.state === SessionState.Failed && session.last_error && (
        <div
          role="alert"
          className="rounded-lg border border-accent-300 bg-accent-100 px-3 py-2 text-accent-900 text-xs"
        >
          {session.last_error}
        </div>
      )}
      {queued !== null && (
        <QueuedNote
          text={queued}
          held={!busy}
          sending={queue.sendNow.isPending}
          onSendNow={() => queue.sendNow.mutate()}
          sessionId={id}
          onCancel={() => {
            // The message comes back as the operator wrote it: the files it listed are attached again, and the
            // elements it carried wait beside the box, instead of the list of paths showing in the text.
            const back = unpackMessage(queued);
            attachments.restore(listedAsSaved(back.files));
            setCarried((now) => [...now, ...back.picks]);
            setText((current) => (current.trim() === '' ? back.text : `${back.text}\n\n${current}`));
            queue.takeBack.mutate();
          }}
        />
      )}
      {reverted && <RevertNote reverted={reverted} onClose={onRevertedClose} />}
      <MessageBox
        session={session}
        repos={repos}
        commands={commands}
        draft={draft}
        label="Message"
        handle={editor}
        takesPicks={takesPicks}
        placeholder={
          running
            ? 'The agent is working. Type the next message: it sends when the run ends.'
            : 'Ask anything. @ files, $ skills, / commands, # connections, & repos'
        }
        // The first key is the operator's turn to speak: the agent can start up meanwhile.
        onFirstKey={() => warmSession(id)}
        onSubmit={submit}
        status={
          send.isError && (
            <span role="alert" className="text-xs text-accent-700">
              {send.error.message}
            </span>
          )
        }
        toolbar={
          <>
            <ComposerSettings session={session} />
            <PlayRun sessionId={id} />
            {busy && <StopRun sessionId={id} round />}
            {(!busy || !empty) && (
              <button
                type="button"
                aria-label={running ? 'Queue' : 'Send'}
                title={
                  running
                    ? 'The agent is working. The message waits and sends when the run ends.'
                    : uploading
                      ? 'Waiting for the attached files to upload'
                      : 'Enter sends. Shift+Enter adds a new line.'
                }
                disabled={empty || queued !== null || uploading || send.isPending || queue.queue.isPending}
                onClick={submit}
                className="flex size-10 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-accent text-on-fill shadow-sm transition-colors hover:bg-accent-600 disabled:cursor-not-allowed disabled:bg-neutral-300 disabled:text-neutral-600 disabled:shadow-none"
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </button>
            )}
          </>
        }
      />
    </div>
  );
}

/**
 * A queued message as the operator wrote it: their words with a chip where each file sat, the files they did not place
 * as chips after it, and a chip for each element it carries. The list of paths the console appended stays out of sight.
 */
function QueuedText({ message }: { message: string }) {
  const { text, files, picks } = unpackMessage(message);
  const placed = new Set([...text.matchAll(/\[📎 ([^\]\n]+)\]/g)].map((match) => match[1]));
  const loose = files.filter((file) => !placed.has(file.name));
  const chip = (key: string, label: string, title: string) => (
    <span key={key} title={title} className={`${CHIP_CLASS.file} align-middle`}>
      <PaperClip />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
  return (
    <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-text">
      {text.split(/\[📎 ([^\]\n]+)\]/).map((piece, index) =>
        // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
        index % 2 === 1 ? chip(`f${index}`, piece, piece) : <span key={index}>{piece}</span>,
      )}
      {loose.map((file) => chip(`l${file.path}`, file.name, file.path))}
      {picks.map((pick) => (
        <span key={pick.block} title={`${pick.selector} on ${pick.page}`} className={CHIP_CLASS.file}>
          Element {pick.selector || pick.page}
        </span>
      ))}
    </span>
  );
}

/** The message waiting for the run to end, with a way to take it back. */
function QueuedNote({
  text,
  held,
  sending,
  onSendNow,
  sessionId,
  onCancel,
}: {
  text: string;
  /** The operator stopped the run, so the message waits for Send now. */
  held: boolean;
  sending: boolean;
  onSendNow: () => void;
  sessionId: string;
  onCancel: () => void;
}) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-line bg-card px-3 py-2 text-xs">
      <span className="flex-none font-semibold text-neutral-700">{held ? 'On hold' : 'Queued'}</span>
      <QueuedText message={text} />
      <button
        type="button"
        disabled={sending}
        onClick={onSendNow}
        title={
          held
            ? 'You stopped the run, so this did not send. Send it now.'
            : 'Stop the run and send this message now instead of waiting for the run to end.'
        }
        className="cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold text-text hover:text-accent-700 disabled:cursor-default disabled:opacity-50"
      >
        Send now
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 hover:text-accent-600"
      >
        Take back
      </button>
      <DeleteQueued
        sessionId={sessionId}
        button={(open) => (
          <button
            type="button"
            disabled={sending}
            onClick={open}
            title="Delete this message: it is not sent and does not come back into the box."
            className="cursor-pointer border-0 bg-transparent p-0 text-xs text-neutral-700 hover:text-accent-700 disabled:cursor-default disabled:opacity-50"
          >
            Delete
          </button>
        )}
      />
    </div>
  );
}

/** How long the note of what an edit or a delete put back stays before it hides. */
const REVERT_NOTE_MS = 3000;

/**
 * What editing or deleting the last prompt did to the files: the ones put back, or why none were. It hides on its own
 * after a few seconds; its × closes it at once.
 */
function RevertNote({ reverted: { result, deleted }, onClose }: { reverted: Reverted; onClose: () => void }) {
  const { reverted } = result;
  const close = useRef(onClose);
  close.current = onClose;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new note starts its own three seconds
  useEffect(() => {
    const timer = setTimeout(() => close.current(), REVERT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
        reverted ? 'border-line bg-card text-neutral-700' : 'border-accent-200 bg-accent-100 text-accent-900'
      }`}
    >
      <span className="min-w-0 flex-1">
        {reverted === null
          ? deleted
            ? `Files not put back: ${result.revert_error}. The prompt is deleted; the files stay as they are.`
            : `Files not put back: ${result.revert_error}. The edited message ran on the files as they are.`
          : reverted.files.length === 0
            ? deleted
              ? 'Prompt deleted. No files to put back.'
              : 'No files to put back. The edited message runs again.'
            : `Put back ${reverted.files.length} ${reverted.files.length === 1 ? 'file' : 'files'} (+${reverted.insertions} −${reverted.deletions}): ${reverted.files.join(', ')}`}
      </span>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
      >
        ×
      </button>
    </div>
  );
}
