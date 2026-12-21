import type { Repo } from '@ops-console/shared';
import {
  type EditedMessage,
  FollowUpBehavior,
  type Message,
  type Session,
  SessionState,
  type SkillRef,
} from '@ops-console/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApprovalPrompts } from '../agents/approval-prompts';
import { ConnectionTrouble } from '../agents/connection-trouble';
import { PlayRun } from '../agents/play-run';
import { QuestionPanel } from '../agents/question-panel';
import { SecretRequestCards } from '../agents/secret-request-card';
import { StopRun } from '../agents/stop-run';
import { responseAction } from '../agents/transcript';
import { PaperClip } from '../components/ui/attachment-viewer';
import { ClockIcon, PauseCircleIcon, SendIcon, TrashIcon, UndoIcon } from '../components/ui/icons';
import { useQuestions, useRunQueue, useSendMessage, warmSession } from '../lib/queries';
import { useStored } from '../lib/remember';
import { useAttachments } from './attachments';
import type { ComposerCommand } from './composer-menus';
import { ComposerSettings } from './composer-settings';
import { DeleteQueued } from './delete-queued';
import { sessionDraftKey } from './links';
import { CHIP_CLASS, describeMention } from './mentions';
import { listedAsSaved, MessageBox, type MessageDraft, outgoing } from './message-box';
import type { MessageEditorHandle } from './message-editor';
import { draftPicksKey, useElementPicks } from './picked-elements';
import { type UnpackedMessage, unpackMessage } from './queued-message';
import {
  addReviewComment,
  clearReviewComments,
  type ReviewComment,
  removeReviewComment,
  reviewCommentLabel,
  useReviewComments,
  withReviewComments,
} from './review-comments';

/** Whether the focus is in a place the operator types into. */
const inField = (element: Element | null) =>
  element instanceof HTMLElement && (element.isContentEditable || element.matches('input, textarea, select'));

/**
 * What the last edit, delete or Edit from here (`rewound`) did to the files, until the operator closes it or sends
 * again.
 */
export type Reverted = { result: Pick<EditedMessage, 'reverted' | 'unrestored'>; deleted: boolean; rewound?: boolean };

/**
 * Everything below the conversation: the Approval prompts, the masked fields, the Connections that stopped answering,
 * the question panel, the queued message and the message box. The draft lives here, so a key redraws this and not the
 * conversation above it.
 */
export function SessionComposer({
  session,
  repos,
  messages,
  commands,
  reverted,
  restored = null,
  takesPicks,
  onSent,
  onRevertedClose,
}: {
  session: Session;
  repos: Repo[];
  /** The conversation: the Connections it called are watched. */
  messages: Message[];
  /** What the `/` menu lists besides `skills` and `files`: the actions of the Session's view. */
  commands: ComposerCommand[];
  reverted: Reverted | null;
  /** The prompt an Edit from here rewound to: its words, files, skill and elements come back into the box. */
  restored?: { at: number; message: Message } | null;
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
  const [comments] = useReviewComments(id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each Edit from here puts its prompt back once
  useEffect(() => {
    if (restored === null) return;
    const back = unpackMessage(restored.message.parts.map((part) => ('text' in part ? part.text : '')).join('\n'));
    attachments.restore(listedAsSaved(back.files));
    setCarried(back.picks);
    setSkills(restored.message.skill ? [{ kind: restored.message.skill.kind, name: restored.message.skill.name }] : []);
    setText(back.text);
    requestAnimationFrame(() => editor.current?.focusEnd());
  }, [restored?.at]);
  // The view is made anew for each Session, so this runs when one opens: the cursor goes to the end of its draft,
  // unless the operator is typing in another field.
  useEffect(() => {
    if (!inField(document.activeElement)) editor.current?.focusEnd();
  }, []);
  // A run waiting on an Agent question is still going: its question is answered in the panel, and a message queues.
  const running =
    session.state === SessionState.Working ||
    session.state === SessionState.WaitingApproval ||
    session.state === SessionState.WaitingInput;
  const queued = session.queued_messages;
  const [followUp] = useStored('ops-console:follow-up', z.enum(FollowUpBehavior), FollowUpBehavior.Steer);
  const message = outgoing(draft);
  const { uploading } = message;
  // Review comments from the Diff panel go with the message, after the operator's words (T3 Code's comment chips).
  const empty = message.empty && comments.length === 0;
  const [question] = useQuestions(id).data ?? [];
  // The box empties at the click; a message the daemon refused comes back, in front of anything typed since.
  const putBack = (typed: string) => setText((now) => (now.trim() === '' ? typed : `${typed}\n\n${now}`));
  const submit = (opposite = false) => {
    if (empty || uploading) return;
    onSent();
    const typed = text;
    const sentPicks = elements.picks;
    const sentCarried = carried;
    const sentFiles = attachments.saved(message.attached);
    const kept = skills;
    const sentComments = comments;
    const outgoingText = withReviewComments(message.text, sentComments);
    clearReviewComments(id);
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
      for (const comment of sentComments) addReviewComment(id, comment);
    };
    if (running) {
      // Enter does the browser's Follow-up behaviour, mod+Enter the other (t3code's composer).
      const steer = (followUp === FollowUpBehavior.Steer) !== opposite;
      (steer ? queue.steer : queue.queue).mutateAsync(outgoingText).then(sent, refused);
      return;
    }
    send.mutateAsync({ text: outgoingText, ...(message.skill ? { skill: message.skill } : {}) }).then(sent, refused);
  };

  return (
    <div data-focus-area="composer" data-composer data-empty={empty} className="flex flex-col gap-2 px-6 pb-4">
      <ApprovalPrompts sessionId={id} />
      <SecretRequestCards sessionId={id} />
      <ConnectionTrouble messages={messages} />
      {question && <QuestionPanel key={question.request_id} sessionId={id} request={question} />}
      {session.state === SessionState.Failed && session.last_error && (
        <div
          role="alert"
          className="rounded-lg border border-accent-300 bg-accent-100 px-3 py-2 text-accent-900 text-xs"
        >
          {session.last_error}
        </div>
      )}
      {reverted && <RevertNote reverted={reverted} onClose={onRevertedClose} />}
      {/* The queued message sits on the box's top edge; the box, drawn after it, covers its lower rim. */}
      <div className="flex flex-col">
        {queued.map((one) => (
          <QueuedNote
            key={one.id}
            text={one.text}
            held={!running}
            sending={queue.sendNow.isPending}
            onSendNow={() => queue.sendNow.mutate(one.id)}
            sessionId={id}
            messageId={one.id}
            onCancel={() => {
              // The message comes back as the operator wrote it: the files it listed are attached again, and the
              // elements it carried wait beside the box, instead of the list of paths showing in the text.
              const back = unpackMessage(one.text);
              attachments.restore(listedAsSaved(back.files));
              setCarried((now) => [...now, ...back.picks]);
              setText((current) => (current.trim() === '' ? back.text : `${back.text}\n\n${current}`));
              queue.takeBack.mutate(one.id);
            }}
          />
        ))}
        {comments.length > 0 && <ReviewCommentChips sessionId={id} comments={comments} />}
        <MessageBox
          session={session}
          repos={repos}
          commands={commands}
          draft={draft}
          label="Message"
          handle={editor}
          takesPicks={takesPicks}
          placeholder={
            question
              ? 'Answer the question above. A message typed here waits in the queue.'
              : running
                ? 'The agent is working. Type the next message: it sends when the run ends.'
                : 'Ask anything. @ files, $ skills, / commands, & repos'
          }
          // The first key is the operator's turn to speak: the agent can start up meanwhile.
          onFirstKey={session.supports.warm ? () => warmSession(id) : undefined}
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
              {running && <StopRun sessionId={id} round />}
              {(!running || !empty) && (
                <button
                  type="button"
                  aria-label={running ? (followUp === FollowUpBehavior.Steer ? 'Steer' : 'Queue') : 'Send'}
                  title={
                    running
                      ? followUp === FollowUpBehavior.Steer
                        ? 'The agent is working. Enter steers this into the running turn; mod+Enter queues it.'
                        : 'The agent is working. Enter queues this for when the turn ends; mod+Enter steers it in.'
                      : uploading
                        ? 'Waiting for the attached files to upload'
                        : 'Enter sends. Shift+Enter adds a new line.'
                  }
                  disabled={empty || uploading || send.isPending || queue.queue.isPending || queue.steer.isPending}
                  onClick={() => submit()}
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
    </div>
  );
}

/**
 * A queued message as the operator wrote it: their words in two lines with a chip where each file sat, then a row with
 * the skill it opens with, the files they did not place, the elements it carries and More, which opens it in place.
 * The list of paths the console appended stays out of sight.
 */
function QueuedText({ message }: { message: string }) {
  const { text, files, picks } = unpackMessage(message);
  const placed = new Set([...text.matchAll(/\[📎 ([^\]\n]+)\]/g)].map((match) => match[1]));
  const loose = files.filter((file) => !placed.has(file.name));
  const skill = /^[$/]([a-z0-9:-]+)(?=\s|$)/.exec(text)?.[0];
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLDivElement>(null);
  // More shows only when two lines do not hold the text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new message is measured again
  useLayoutEffect(() => {
    const box = words.current;
    if (box && !open) setCut(box.scrollHeight > box.clientHeight + 1);
  }, [message, open]);
  const chip = (key: string, label: string, title: string) => (
    <span key={key} title={title} className={`${CHIP_CLASS.file} align-middle`}>
      <PaperClip />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
  return (
    <>
      <div ref={words} className={`min-w-0 break-words whitespace-pre-wrap text-text ${open ? '' : 'line-clamp-2'}`}>
        {text.split(/\[📎 ([^\]\n]+)\]/).map((piece, index) =>
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
          index % 2 === 1 ? chip(`f${index}`, piece, piece) : <span key={index}>{piece}</span>,
        )}
      </div>
      {(skill || loose.length > 0 || picks.length > 0 || cut || open) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {skill && (
            <span title={skill} className={CHIP_CLASS.skill}>
              {describeMention(skill).label}
            </span>
          )}
          {loose.map((file) => chip(`l${file.path}`, file.name, file.path))}
          {picks.map((pick) => (
            <span key={pick.block} title={`${pick.selector} on ${pick.page}`} className={CHIP_CLASS.file}>
              Element {pick.selector || pick.page}
            </span>
          ))}
          {(cut || open) && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((now) => !now)}
              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 hover:text-accent-600"
            >
              {open ? 'Less' : 'More'}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The message waiting for the run to end, as a tinted card the composer's top edge tucks over: Queued while the run
 * goes, On hold after Stop. Icon buttons send it now, take it back into the box to edit, or delete it after asking.
 */
function QueuedNote({
  text,
  held,
  sending,
  onSendNow,
  sessionId,
  messageId,
  onCancel,
}: {
  text: string;
  messageId: string;
  /** The operator stopped the run, so the message waits for Send now. */
  held: boolean;
  sending: boolean;
  onSendNow: () => void;
  sessionId: string;
  onCancel: () => void;
}) {
  return (
    <div
      role="status"
      className={`relative -mb-5 rounded-t-3xl border border-b-0 px-3.5 pt-1.5 pb-7 text-[13px] ${held ? 'border-divider bg-neutral-100' : 'border-accent-200 bg-accent-100'}`}
    >
      <div className="flex min-h-7 items-center gap-2">
        <span
          className={`flex flex-none items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] uppercase [&>svg]:size-3.5 ${held ? 'text-neutral-700' : 'text-accent-700'}`}
        >
          {held ? <PauseCircleIcon /> : <ClockIcon />}
          {held ? 'On hold' : 'Queued'}
        </span>
        <span className="min-w-0 truncate text-xs text-neutral-600">
          {held ? 'The run was stopped: send it when you are ready' : 'Sends when the run ends'}
        </span>
        <span className="ml-auto flex flex-none items-center gap-0.5">
          <button
            type="button"
            aria-label="Send now"
            disabled={sending}
            onClick={onSendNow}
            title={
              held
                ? 'Send now: you stopped the run, so this did not send.'
                : 'Send now: stop the run and send this message instead of waiting for the run to end.'
            }
            className={responseAction}
          >
            <SendIcon />
          </button>
          <button
            type="button"
            aria-label="Take back"
            onClick={onCancel}
            title="Take back to edit: the message goes back into the box with its files."
            className={responseAction}
          >
            <UndoIcon />
          </button>
          <DeleteQueued
            sessionId={sessionId}
            messageId={messageId}
            button={(open) => (
              <button
                type="button"
                aria-label="Delete"
                disabled={sending}
                onClick={open}
                title="Delete this message: it is not sent and does not come back into the box."
                className={responseAction}
              >
                <TrashIcon />
              </button>
            )}
          />
        </span>
      </div>
      <QueuedText message={text} />
    </div>
  );
}

/** How long the note of what an edit or a delete put back stays before it hides. */
const REVERT_NOTE_MS = 3000;

/**
 * What editing or deleting the last prompt did to the files: the ones put back, or why none were. It hides on its own
 * after a few seconds; its × closes it at once.
 */
function RevertNote({
  reverted: { result, deleted, rewound = false },
  onClose,
}: {
  reverted: Reverted;
  onClose: () => void;
}) {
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
        result.unrestored.length === 0
          ? 'border-line bg-card text-neutral-700'
          : 'border-accent-200 bg-accent-100 text-accent-900'
      }`}
    >
      <span className="min-w-0 flex-1">
        {reverted === null
          ? rewound
            ? 'Rewound to before the message, which is back in the box. The files stay as they are.'
            : deleted
              ? 'Prompt deleted. The files stay as they are.'
              : 'The edited message runs on the files as they are.'
          : reverted.files.length === 0
            ? rewound
              ? 'Rewound to before the message, which is back in the box. No files to put back.'
              : deleted
                ? 'Prompt deleted. No files to put back.'
                : 'No files to put back. The edited message runs again.'
            : `Put back ${reverted.files.length} ${reverted.files.length === 1 ? 'file' : 'files'} (+${reverted.insertions} −${reverted.deletions}): ${reverted.files.join(', ')}`}
        {result.unrestored.length > 0 && ` Not put back, no checkpoint holds them: ${result.unrestored.join(', ')}.`}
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

/**
 * The Diff panel's review comments waiting to go, as chips above the box: each names its file and lines, shows its words
 * on hover, and × drops it. They go with the next message, Steer or Queue included.
 */
function ReviewCommentChips({ sessionId, comments }: { sessionId: string; comments: ReviewComment[] }) {
  return (
    <ul aria-label="Review comments" className="m-0 mb-1.5 flex list-none flex-wrap gap-1.5 p-0">
      {comments.map((comment) => (
        <li
          key={comment.id}
          title={`${comment.sectionTitle} · ${comment.file} ${comment.rangeLabel}${comment.text.trim() ? `\n${comment.text.trim()}` : ''}`}
          className={`${CHIP_CLASS.file} align-middle`}
        >
          <span className="min-w-0 truncate">
            {reviewCommentLabel(comment)}
            {comment.text.trim() ? '' : ' (quote)'}
          </span>
          <button
            type="button"
            aria-label={`Remove the comment on ${reviewCommentLabel(comment)}`}
            onClick={() => removeReviewComment(sessionId, comment.id)}
            className="ml-1 cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
