import {
  AccessLevel,
  type EditedMessage,
  fileToken,
  type Message,
  namesInText,
  PASTED_TEXT_NAME,
  type Repo,
  type Session,
  SessionKind,
  SessionState,
  type SkillRef,
  withAttachments,
  withElementPicks,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApprovalPrompts } from '../agents/approval-prompts';
import { PlayRun } from '../agents/play-run';
import { QuestionPanel, trailingQuestions } from '../agents/question-panel';
import { SecretRequestCards } from '../agents/secret-request-card';
import { StopRun } from '../agents/stop-run';
import { useIncomingPicks } from '../browser/element-picks';
import { AttachmentViewer, attachmentAddress, PaperClip, type Viewed } from '../components/ui/attachment-viewer';
import { apiBlob } from '../lib/api';
import { useConnections, useRunQueue, useSendMessage, warmSession } from '../lib/queries';
import { useStored } from '../lib/remember';
import { AttachmentChips } from './attachment-chips';
import { AttachButton, filesIn, useAttachments } from './attachments';
import { type ComposerCommand, useComposerMenus } from './composer-menus';
import { ComposerSettings } from './composer-settings';
import { type CopiedMessage, copiedFor, rememberCopy } from './copied-message';
import { DeleteQueued } from './delete-queued';
import { sessionDraftKey } from './links';
import { CHIP_CLASS, type KnownNames, type Token, taggable } from './mentions';
import { MessageEditor, type MessageEditorHandle } from './message-editor';
import { type PastedText, PastedTextEditor } from './pasted-text-editor';
import { PickedChips, useElementPicks } from './picked-elements';
import { bytesOf, type UnpackedMessage, unpackMessage } from './queued-message';

/** Whether the focus is in a place the operator types into. */
const inField = (element: Element | null) =>
  element instanceof HTMLElement && (element.isContentEditable || element.matches('input, textarea, select'));

/**
 * Everything below the conversation: the Approval prompts, the question panel, the queued message and the message box.
 * The draft lives here, so a key redraws this and not the conversation above it.
 */
export function SessionComposer({
  session,
  repos,
  lastMessage,
  commands: sessionCommands,
  reverted,
  onSent,
  onRevertedClose,
}: {
  session: Session;
  repos: Repo[];
  /** The conversation's last message: a question the agent ended on is answered here. */
  lastMessage: Message | undefined;
  /** What the `/` menu lists besides `skills` and `files`: the actions of the Session's view. */
  commands: ComposerCommand[];
  /** What the last edit did to the files, until the operator closes it or sends again. */
  reverted: EditedMessage | null;
  onSent: () => void;
  onRevertedClose: () => void;
}) {
  const id = session.id;
  const send = useSendMessage(id);
  // What the operator typed while the agent was working: the daemon keeps it and sends it when the run ends, unless the
  // operator stops the run, which holds it for Send now.
  const queue = useRunQueue(id);
  const [text, setText] = useStored(sessionDraftKey(id), z.string(), '', 'typing');
  // The skills picked from the menu: one runs when the message opens with its name.
  const [picked, setPicked] = useState<SkillRef[]>([]);
  // The `$`, `@`, `/` or `#` word before the cursor, which a menu is open for.
  const [token, setToken] = useState<Token | null>(null);
  // Picked-element blocks a message taken back carried: they go out again with the next message.
  const [carried, setCarried] = useState<UnpackedMessage['picks']>([]);
  const attachments = useAttachments(id);
  const elements = useElementPicks(id, attachments);
  const editor = useRef<MessageEditorHandle>(null);
  // The view is made anew for each Session, so this runs when one opens: the cursor goes to the end of its draft,
  // unless the operator is typing in another field.
  useEffect(() => {
    if (!inField(document.activeElement)) editor.current?.focusEnd();
  }, []);
  // An attached file open over the page.
  const [viewed, setViewed] = useState<Viewed | null>(null);
  // A pasted text file open to edit.
  const [editing, setEditing] = useState<PastedText | null>(null);
  // A drag carrying files is over the message box.
  const [dropping, setDropping] = useState(false);
  const running = session.state === SessionState.Working || session.state === SessionState.WaitingApproval;
  const queued = session.queued_message;
  // A question waiting on the operator still holds the run: the next message answers it.
  const busy = running || session.state === SessionState.WaitingInput;
  // Every attached file goes with the message; the crops of picked elements show in the picks' own row.
  const crops = elements.picks.flatMap((pick) => (pick.crop ? [pick.crop] : []));
  const attached = attachments.items.map((item) => item.name);
  const files = attachments.saved(attached);
  const uploading = attachments.uploading(attached);
  const inText = new Set(namesInText(text));
  const empty = text.trim() === '' && files.length === 0 && elements.picks.length === 0 && carried.length === 0;
  // Pasted text stays a card above the box; any other file goes into the text as a chip where the cursor is.
  const addFiles = (dropped: File[]) => {
    for (const name of attachments.add(dropped)) {
      if (PASTED_TEXT_NAME.test(name)) continue;
      editor.current?.insertFile(name);
    }
  };
  // The text's chips are the operator's to delete: a chip taken out of the text takes its file out of the message.
  const syncPlaced = (next: string) => {
    const still = new Set(namesInText(next));
    const gone = [...inText].filter((name) => !still.has(name));
    if (gone.length > 0) attachments.remove(gone);
  };
  const openFile = (name: string) => {
    const item = attachments.find(name);
    if (item?.file) setViewed({ name, file: item.file });
    else if (item?.saved) setViewed({ name, path: item.saved.path });
  };
  // What a paste could not bring back, until the next paste or send.
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  // A copy from this box keeps its attached files, so a paste into another Session's box brings them along.
  const copiedText = (selected: string) => {
    const listed = attachments.saved(namesInText(selected)).map(({ name, path, type }) => ({ name, path, type }));
    rememberCopy({ text: selected, files: listed, picks: [], skill: null });
  };
  // Pasted words that name files this box does not hold, or that a copied message came with: the files are fetched from
  // where the message sat and attached here, so they are this Session's own and outlive the Session they came from.
  const pasteMessage = (pasted: string): boolean => {
    const copied = copiedFor(pasted);
    const named = namesInText(pasted);
    const missing = named.filter((name) => !attachments.find(name));
    const loose = (copied?.files ?? []).filter((file) => !named.includes(file.name) && !attachments.find(file.name));
    // Words copied from the console come back as they were, chips included; text from anywhere else is the editor's.
    if (!copied && missing.length === 0) return false;
    void bringBack(pasted, copied, missing, loose);
    return true;
  };
  const bringBack = async (
    pasted: string,
    copied: CopiedMessage | null,
    missing: string[],
    loose: NonNullable<CopiedMessage>['files'],
  ) => {
    setPasteNote(null);
    const listed = new Map((copied?.files ?? []).map((file) => [file.name, file]));
    const wanted = [...missing, ...loose.map((file) => file.name)];
    const fetched: File[] = [];
    const left: string[] = [];
    for (const name of wanted) {
      const file = listed.get(name);
      if (!file) {
        left.push(name);
        continue;
      }
      try {
        const blob = await apiBlob(attachmentAddress(file.path));
        fetched.push(new File([blob], name, { type: file.type ?? blob.type }));
      } catch {
        left.push(name);
      }
    }
    let next = pasted;
    // One call, so two files of one name get two names; a file whose name was taken goes under its new name in the words.
    const names = attachments.add(fetched);
    fetched.forEach((file, index) => {
      const now = names[index];
      if (now && now !== file.name) next = next.split(fileToken(file.name)).join(fileToken(now));
    });
    for (const name of left.filter((one) => missing.includes(one))) {
      next = next
        .split(`${fileToken(name)} `)
        .join('')
        .split(fileToken(name))
        .join('');
    }
    const picks = copied?.picks ?? [];
    if (picks.length > 0)
      setCarried((now) => [...now, ...picks.filter((pick) => !now.some((one) => one.block === pick.block))]);
    const skill = copied?.skill;
    if (skill)
      setPicked((now) => [...now.filter((one) => one.name !== skill.name), { kind: skill.kind, name: skill.name }]);
    editor.current?.insertMessage(next);
    if (left.length > 0)
      setPasteNote(`Not brought back: ${left.join(', ')}. The file is gone, or was not copied with the words.`);
  };
  // An element picked in the Browser panel or a tab's window lands here with its crop attached.
  useIncomingPicks(id, elements.add);
  const questions =
    session.state === SessionState.WaitingInput && lastMessage?.role === 'agent'
      ? trailingQuestions(lastMessage.parts)
      : [];
  const commands: ComposerCommand[] = [
    ...sessionCommands,
    { name: 'skills', description: 'Pick a skill to run', run: () => editor.current?.insertText('$') },
    { name: 'files', description: 'Search files to mention', run: () => editor.current?.insertText('@') },
  ];
  // A typed `#name` or `&name` is a chip when it names a Connection or a Repo this Session may use, as the menus list them.
  const connectionList = useConnections();
  const connectionsEnabled = session.connection_ids !== null && session.pr_action === null;
  // Another Repo opens to a Repo or an Anonymous Session's own run, not to a pull request's.
  const reposEnabled =
    (session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous) && session.pr_action === null;
  const known: KnownNames = {
    connections: connectionsEnabled
      ? new Set(
          (connectionList.data?.data ?? []).filter((one) => one.access !== AccessLevel.None).map((one) => one.name),
        )
      : undefined,
    repos: reposEnabled
      ? new Set(repos.filter((repo) => repo.id !== session.repo_id && taggable(repo.name)).map((repo) => repo.name))
      : undefined,
  };
  const composerMenus = useComposerMenus({
    sessionId: id,
    token,
    enabled: session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous,
    // Where the Connections icon is: not in a PR Session, which has no scope to tick.
    connectionsEnabled,
    repos,
    reposEnabled,
    ownRepoId: session.repo_id,
    commands,
    replaceToken: (raw) => editor.current?.replaceToken(raw),
    onSkill: (chosen) =>
      setPicked((now) => [...now.filter((one) => one.name !== chosen.name), { kind: chosen.kind, name: chosen.name }]),
  });
  // The box empties at the click; a message the daemon refused comes back, in front of anything typed since.
  const putBack = (draft: string) => setText((now) => (now.trim() === '' ? draft : `${draft}\n\n${now}`));
  const submit = () => {
    if (empty || queued !== null || uploading) return;
    onSent();
    const draft = text;
    const sentPicks = elements.picks;
    const sentCarried = carried;
    const message = withAttachments(
      [withElementPicks(text.trim(), elements.forMessage()), ...carried.map((one) => one.block)]
        .filter(Boolean)
        .join('\n\n'),
      files,
    );
    const sent = () => {
      attachments.remove(attached);
      elements.drop(sentPicks.map((pick) => pick.id));
    };
    setText('');
    setCarried([]);
    if (running) {
      queue.queue.mutate(message, {
        onSuccess: sent,
        onError: () => {
          putBack(draft);
          setCarried(sentCarried);
        },
      });
      return;
    }
    // A pick holds only while the text still opens with exactly that name: `$pre` is not the picked `pr`.
    const first = text.split(/\s/, 1)[0];
    const skill = picked.find((one) => first === `$${one.name}` || first === `/${one.name}`);
    const kept = picked;
    setPicked([]);
    send.mutate(
      { text: message, ...(skill ? { skill } : {}) },
      {
        onSuccess: sent,
        onError: () => {
          putBack(draft);
          setPicked(kept);
          setCarried(sentCarried);
        },
      },
    );
  };

  return (
    <>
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
              attachments.restore(
                back.files.map((file) => ({
                  name: file.name,
                  path: file.path,
                  type: file.type ?? 'application/octet-stream',
                  size: bytesOf(file.sizeLabel),
                })),
              );
              setCarried((now) => [...now, ...back.picks]);
              setText((current) => (current.trim() === '' ? back.text : `${back.text}\n\n${current}`));
              queue.takeBack.mutate();
            }}
          />
        )}
        {reverted && <RevertNote result={reverted} onClose={onRevertedClose} />}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping files is a shortcut; Attach files does the same */}
        <div
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
          }}
          onDrop={(event) => {
            setDropping(false);
            const files = filesIn(event.dataTransfer);
            if (files.length === 0) return;
            event.preventDefault();
            addFiles(files);
          }}
          className={`relative rounded-3xl border bg-card shadow-md transition-[border-color,box-shadow] focus-within:border-accent-400 focus-within:shadow-[0_0_0_3px_var(--color-accent-100)] ${dropping ? 'border-dashed border-accent-400 bg-accent-100' : 'border-divider'}`}
        >
          {composerMenus.menu}
          <PickedChips
            picks={elements.picks}
            thumb={(name) => attachments.find(name)?.preview ?? null}
            onOpen={(name) => {
              const item = attachments.find(name);
              if (item?.file) setViewed({ name, file: item.file });
              else if (item?.saved) setViewed({ name, path: item.saved.path });
            }}
            onRemove={elements.remove}
          />
          {carried.length > 0 && (
            <ul
              aria-label="Elements carried from the message taken back"
              className="m-0 flex list-none flex-wrap gap-1.5 px-4 pt-3 pb-0"
            >
              {carried.map((one) => (
                <li key={one.block} className={CHIP_CLASS.file} title={`${one.selector} on ${one.page}`}>
                  <span className="min-w-0 truncate">Element {one.selector || one.page}</span>
                  <button
                    type="button"
                    aria-label={`Leave out the element ${one.selector || one.page}`}
                    onClick={() => setCarried((now) => now.filter((other) => other.block !== one.block))}
                    className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <AttachmentChips
            items={attachments.items.filter(
              (item) => !crops.includes(item.name) && !(inText.has(item.name) && item.error === null),
            )}
            onOpen={openFile}
            onEdit={(name) => {
              const item = attachments.find(name);
              if (item?.file) setEditing({ name, file: item.file });
              else if (item?.saved) setEditing({ name, path: item.saved.path });
            }}
            onRemove={(name) => {
              attachments.remove([name]);
              // A chip of the file left in the text goes with it.
              setText((now) =>
                now
                  .split(`${fileToken(name)} `)
                  .join('')
                  .split(fileToken(name))
                  .join(''),
              );
            }}
          />
          {pasteNote !== null && (
            <p role="status" className="m-0 flex items-start gap-2 px-4 pt-3 text-xs text-accent-700">
              <span className="min-w-0 flex-1">{pasteNote}</span>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setPasteNote(null)}
                className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
              >
                ×
              </button>
            </p>
          )}
          <MessageEditor
            ref={editor}
            label="Message"
            value={text}
            onToken={setToken}
            known={known}
            activeId={composerMenus.activeId}
            placeholder={
              running
                ? 'The agent is working. Type the next message: it sends when the run ends.'
                : 'Ask anything. @ files, $ skills, / commands, # connections, & repos'
            }
            onChange={(next) => {
              // The first key is the operator's turn to speak: the agent can start up meanwhile.
              if (text === '' && next !== '') warmSession(id);
              syncPlaced(next);
              setText(next);
            }}
            onOpenFile={openFile}
            onPasteFiles={addFiles}
            onPasteMessage={pasteMessage}
            onCopyText={copiedText}
            onSubmit={submit}
            onKey={composerMenus.onKey}
          />
          <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1 pb-3">
            <AttachButton onFiles={addFiles} />
            {send.isError && (
              <span role="alert" className="text-xs text-accent-700">
                {send.error.message}
              </span>
            )}
            <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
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
                  className="flex size-10 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-accent text-white shadow-sm transition-colors hover:bg-accent-600 disabled:cursor-not-allowed disabled:bg-neutral-300 disabled:text-neutral-600 disabled:shadow-none"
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
            </span>
          </div>
        </div>
      </div>
      {viewed && <AttachmentViewer viewed={viewed} onClose={() => setViewed(null)} />}
      {editing && (
        <PastedTextEditor
          pasted={editing}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            // Nothing left to send: the file goes, and its card with it.
            if (next.trim() === '') attachments.remove([editing.name]);
            else attachments.rewrite(editing.name, next);
            setEditing(null);
          }}
          onClear={() => {
            attachments.remove([editing.name]);
            setEditing(null);
          }}
        />
      )}
    </>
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

/** What editing the last message did to the files: the ones put back, or why none were. */
function RevertNote({ result, onClose }: { result: EditedMessage; onClose: () => void }) {
  const { reverted } = result;
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
        reverted ? 'border-line bg-card text-neutral-700' : 'border-accent-200 bg-accent-100 text-accent-900'
      }`}
    >
      <span className="min-w-0 flex-1">
        {reverted === null
          ? `Files not put back: ${result.revert_error}. The edited message ran on the files as they are.`
          : reverted.files.length === 0
            ? 'No files to put back. The edited message runs again.'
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
