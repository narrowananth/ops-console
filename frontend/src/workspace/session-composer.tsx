import type { Repo } from '@ops-console/shared';
import {
  DEFAULT_KEYBINDINGS,
  type EditedMessage,
  ErrorCode,
  FollowUpBehavior,
  type Message,
  messageSchema,
  type QueuedMessage,
  type Session,
  SessionKind,
  SessionState,
  type SkillRef,
  sideChatCommand,
  skillRefSchema,
} from '@ops-console/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { ApprovalPrompts } from '../agents/approval-prompts';
import { ConnectionTrouble } from '../agents/connection-trouble';
import { PlayRun } from '../agents/play-run';
import { QuestionPanel } from '../agents/question-panel';
import { SecretRequestCards } from '../agents/secret-request-card';
import { StopRun } from '../agents/stop-run';
import { responseAction } from '../agents/transcript';
import { PaperClip } from '../components/ui/attachment-viewer';
import { buttonClasses } from '../components/ui/button';
import { ClockIcon, PauseCircleIcon, PencilIcon, SendIcon } from '../components/ui/icons';
import { runCommand, useCommand, useShortcutLabel } from '../keybindings/commands';
import { compileRules, isMacPlatform, matchesShortcut } from '../keybindings/match';
import { useActiveShortcuts, useModifierHeld } from '../keybindings/modifier-hint';
import { ApiError } from '../lib/api';
import { sendHint, sendKeys, useSendShortcut } from '../lib/composer-settings';
import { useFollowUpBehavior } from '../lib/follow-up';
import { modelShortName } from '../lib/model-names';
import {
  useFanOut,
  useKeybindings,
  useQuestions,
  useRunQueue,
  useSendMessage,
  useStartSideChat,
  warmSession,
} from '../lib/queries';
import { useStored } from '../lib/remember';
import { useAttachments } from './attachments';
import { CiteChips } from './cite-chips';
import { addCites, clearCites, takeCiteNote, useCites, withCites } from './cites';
import { ComposerContextStrip } from './composer-context';
import type { ComposerCommand } from './composer-menus';
import { ComposerSettings } from './composer-settings';
import { type ComposerNote, StashBadge, StashMenu, useComposerStash } from './composer-stash';
import { GoalRow } from './goal-row';
import { sessionDraftKey } from './links';
import { CHIP_CLASS, describeMention } from './mentions';
import { listedAsSaved, MessageBox, type MessageDraft, outgoing } from './message-box';
import type { MessageEditorHandle } from './message-editor';
import { overBy } from './message-length';
import { takesSeveralModels, useModelSelection } from './model-selection';
import { draftPicksKey, useElementPicks } from './picked-elements';
import { type RecallPosition, recallEntries, stepRecall } from './prompt-recall';
import { stashAside } from './prompt-stash';
import {
  carriedSchema,
  closeQueuedEdit,
  openQueuedEdit,
  settleQueuedEdit,
  stashQueuedEdit,
  useQueuedEdit,
} from './queued-edit';
import { type UnpackedMessage, unpackMessage } from './queued-message';
import { RemoveQueued } from './remove-queued';
import {
  addReviewComment,
  clearReviewComments,
  type ReviewComment,
  removeReviewComment,
  reviewCommentLabel,
  useReviewComments,
  withReviewComments,
} from './review-comments';
import { useSessionNavigation } from './session-navigation';
import { noteFocus, noteSent, noteTyped } from './typing-guard';

/** Whether the focus is in a place the operator types into. */
const inField = (element: Element | null) =>
  element instanceof HTMLElement && (element.isContentEditable || element.matches('input, textarea, select'));

/** Places whose keys are their own: a terminal, the right panel, the lists, a menu or a dialog. */
const OWN_KEYS =
  '[data-focus-area="terminals"], [data-focus-area="panel"], [data-focus-area="list"], [data-focus-area="sidebar"], dialog, [role="dialog"], [role="menu"], [role="listbox"], .xterm';

/**
 * Whether a key or a paste with the focus on `element` is stray, so it goes to the composer (t3code's focus
 * redirect): nothing that takes text has the focus, no dialog is open, and the focus is in no place with keys of its own.
 */
export function strayFocus(element: Element | null): boolean {
  if (document.querySelector('dialog[open]')) return false;
  if (element === null || element === document.body) return true;
  return !inField(element) && element.closest(OWN_KEYS) === null;
}

/** A key that types a character, with no modifier but Shift; Space stays the page's, which scrolls. */
export const typesCharacter = (event: KeyboardEvent) =>
  event.key.length === 1 &&
  event.key !== ' ' &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  !event.isComposing;

/** A prompt Edit from here brought back, on its way to the box. */
export const restoredSchema = z.object({ at: z.number(), message: messageSchema });
export type Restored = z.infer<typeof restoredSchema>;

/**
 * What the last edit, delete or Edit from here (`rewound`) did to the files, until the operator closes it or sends
 * again.
 */
export type Reverted = { result: Pick<EditedMessage, 'reverted' | 'unrestored'>; deleted: boolean; rewound?: boolean };

/** The Draft's skills and the elements it carried, beside its words. */
const partsSchema = z.object({ skills: z.array(skillRefSchema), carried: carriedSchema });
const NO_PARTS: z.infer<typeof partsSchema> = { skills: [], carried: [] };
type Change<T> = T | ((now: T) => T);

/** How long an edit whose message left the queue waits before its words move. */
const EDIT_GONE_MS = 500;

/** A queue longer than this folds: its first rows show, and the rest sit under "Show all N queued" (t3code). */
const QUEUE_VISIBLE_ROWS = 3;

/** A message the agent takes as a command: it waits for the turn to end rather than steering in. */
const isCommand = (text: string) => /^\s*[/$][A-Za-z0-9:-]+/.test(text);

/**
 * Everything below the conversation: the Approval prompts, the masked fields, the Connections that stopped answering,
 * the question panel, the queue and the message box. The draft lives here, so a key redraws this and not the
 * conversation above it.
 */
export function SessionComposer({
  session,
  repos,
  messages,
  commands,
  reverted,
  restored = null,
  onRestored,
  takesPicks,
  secondary = false,
  onSideChat,
  onSent,
  onRevertedClose,
}: {
  session: Session;
  repos: Repo[];
  /** The conversation: the Connections it called are watched, and ArrowUp recalls its prompts. */
  messages: Message[];
  /** What the `/` menu lists besides `skills` and `files`: the actions of the Session's view. */
  commands: ComposerCommand[];
  reverted: Reverted | null;
  /** The prompt an Edit from here rewound to: its words, files, skill and elements come back into the box. */
  restored?: Restored | null;
  /** The prompt is in the box: the page forgets it. */
  onRestored?: () => void;
  /** False while a message is being edited, whose box takes the elements picked. */
  takesPicks: boolean;
  /**
   * A composer beside the page's own, as a side chat's: its shortcuts act only while the focus is in it, and the main
   * composer's only while the focus is in no other.
   */
  secondary?: boolean;
  /** A side chat `/side` or `/btw` started: the page shows it. */
  onSideChat?: (chat: Session) => void;
  onSent: () => void;
  onRevertedClose: () => void;
}) {
  const id = session.id;
  const send = useSendMessage(id);
  const fanOut = useFanOut(id);
  // The models Shift picked for a new Repo Session's first message (t3code's multiple-model send).
  const [several, setSeveral] = useModelSelection(id);
  const fanning = takesSeveralModels(session) && several !== null && several.length > 1 ? several : null;
  const startSideChat = useStartSideChat(id);
  const sideChats =
    (session.kind === SessionKind.Repo || session.kind === SessionKind.Anonymous) && session.pr_action === null;
  // The daemon keeps the queue: it sends the oldest when a run ends done, and holds the whole queue after a Stop, a
  // pause or a failure until Resume or a new message.
  const queue = useRunQueue(id);
  const [text, setText] = useStored(sessionDraftKey(id), z.string(), '', 'typing');
  const [parts, setParts] = useStored(`workspace.draft-parts.${id}`, partsSchema, NO_PARTS);
  const { skills, carried } = parts;
  const setSkills = (next: Change<SkillRef[]>) =>
    setParts((now) => ({ ...now, skills: typeof next === 'function' ? next(now.skills) : next }));
  const setCarried = (next: Change<UnpackedMessage['picks']>) =>
    setParts((now) => ({ ...now, carried: typeof next === 'function' ? next(now.carried) : next }));
  const attachments = useAttachments(id);
  const elements = useElementPicks(draftPicksKey(id), attachments);
  const draft: MessageDraft = { text, setText, skills, setSkills, carried, setCarried, attachments, elements };
  // A queued message open to edit takes the box; the Session's own draft waits as it was.
  const { edit, draft: editDraft } = useQueuedEdit(id);
  const active = edit ? editDraft : draft;
  const editor = useRef<MessageEditorHandle>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [comments] = useReviewComments(id);
  const [cites, setCites] = useCites(id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each Edit from here puts its prompt back once
  useEffect(() => {
    if (restored === null) return;
    // What was typed and not sent makes way for the prompt: it waits in the stash, or above the prompt when the stash is
    // full or a file has not finished uploading.
    let above = '';
    if (text.trim() !== '') {
      const names = attachments.items.map((item) => item.name);
      const files = attachments.saved(names);
      const unfinished = attachments.items.some((item) => item.saved === null);
      if (!unfinished && stashAside(id, { text, skills, carried, files, picks: elements.picks })) {
        attachments.remove(names);
        elements.drop(elements.picks.map((pick) => pick.id));
        setNote({ text: 'Your unsent message is in the stash.', tone: 'info' });
      } else above = `${text.trimEnd()}\n\n`;
    }
    const back = unpackMessage(restored.message.parts.map((part) => ('text' in part ? part.text : '')).join('\n'));
    attachments.restore(listedAsSaved(back.files));
    setCarried((now) => (above ? [...now, ...back.picks] : back.picks));
    const skill = restored.message.skill;
    const its = skill ? [{ kind: skill.kind, name: skill.name }] : [];
    setSkills((now) => (above ? [...now.filter((one) => one.name !== skill?.name), ...its] : its));
    setText(above + back.text);
    onRestored?.();
    requestAnimationFrame(() => editor.current?.focusEnd());
  }, [restored?.at]);
  // The view is made anew for each Session, so this runs when one opens: the cursor goes to the end of its draft,
  // unless the operator is typing in another field.
  useEffect(() => {
    if (!inField(document.activeElement)) editor.current?.focusEnd();
  }, []);
  // The typing guard watches the box: an Approval that comes in mid-word waits for a pause.
  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    const typed = (event: Event) => event.target instanceof HTMLElement && event.target.isContentEditable;
    const onKey = (event: KeyboardEvent) => typed(event) && noteTyped(id);
    const onIn = (event: FocusEvent) => typed(event) && noteFocus(id, true);
    const onOut = (event: FocusEvent) => typed(event) && noteFocus(id, false);
    box.addEventListener('keydown', onKey, true);
    box.addEventListener('focusin', onIn);
    box.addEventListener('focusout', onOut);
    return () => {
      box.removeEventListener('keydown', onKey, true);
      box.removeEventListener('focusin', onIn);
      box.removeEventListener('focusout', onOut);
    };
  }, [id]);
  // A key typed or a paste made with the focus on nothing that takes it goes into the box (type-to-focus and
  // paste-to-focus). A side chat's composer leaves them to the page's own.
  // A key a shortcut is bound to stays the shortcut's, even a bare letter the operator bound in Settings › Keybindings.
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  const compiled = useMemo(() => compileRules(rules), [rules]);
  const bound = useRef(compiled);
  bound.current = compiled;
  useEffect(() => {
    if (secondary) return;
    const mac = isMacPlatform();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !typesCharacter(event) || !strayFocus(document.activeElement)) return;
      if (bound.current.some((rule) => matchesShortcut(event, rule.shortcut, mac))) return;
      // The key itself lands in the box: the focus moves before the browser types it.
      editor.current?.focusEnd();
    };
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || !strayFocus(document.activeElement)) return;
      event.preventDefault();
      editor.current?.paste(event.clipboardData);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('paste', onPaste);
    };
  }, [secondary]);
  // A run waiting on an Agent question is still going: its question is answered in the panel, and a message queues.
  const running =
    session.state === SessionState.Working ||
    session.state === SessionState.WaitingApproval ||
    session.state === SessionState.WaitingInput;
  const queued = session.queued_messages;
  const held = queued.length > 0 && !running;
  // No turn yet: Mod+Enter starts it in the background.
  const unstarted = messages.length === 0 && !running;
  const [followUp] = useFollowUpBehavior();
  const sendShortcut = useSendShortcut();
  const message = outgoing(active);
  const { uploading } = message;
  // Review comments from the Diff panel go with the message, after the operator's words (T3 Code's comment chips).
  // Cited passages go too, before the operator's words (t3code's Cite).
  const empty = message.empty && comments.length === 0 && (edit !== null || cites.length === 0);
  // What the daemon counts against its cap: the words with their files, and the Cites and comments that go with them.
  const sendLength = (edit ? message.text : withReviewComments(withCites(message.text, cites), comments)).trim().length;
  const tooLong = overBy(sendLength) > 0;
  const [question] = useQuestions(id).data ?? [];
  // Why a steer went to the queue, what the stash did: under the box until the next send.
  const [note, setNote] = useState<ComposerNote | null>(null);
  const steerKey = useShortcutLabel('session.steerQueuedMessage');
  const editKey = useShortcutLabel('session.editQueuedMessage');
  const alternateKey = useShortcutLabel('composer.sendAlternate');
  const stashKey = useShortcutLabel('composer.stash');
  // Where ArrowUp recall stands; any edit of the recalled words ends it.
  const recall = useRef<RecallPosition | null>(null);

  // An edit whose message left the queue (sent, removed elsewhere): a changed edit moves into an empty draft, else
  // into the stash, and the note says which. It waits a moment: a window that sent, saved or stashed the edit closes it
  // in the others, and an edit from another window can come before its message does.
  const editGone = edit !== null && !queued.some((one) => one.id === edit.message_id);
  const movingToStash = useRef(false);
  useEffect(() => {
    if (!editGone) return;
    const timer = setTimeout(() => recoverEdit.current(), EDIT_GONE_MS);
    return () => clearTimeout(timer);
  }, [editGone]);
  const recoverEdit = useRef(() => {});
  recoverEdit.current = () => {
    if (edit === null || movingToStash.current) return;
    const changed = edit.text !== edit.original && edit.text !== text;
    const kept = changed && text.trim() === '';
    if (kept) {
      setText(edit.text);
      setSkills(edit.skills);
      setCarried(edit.carried);
      attachments.restore(editDraft.attachments.saved(editDraft.attachments.items.map((item) => item.name)));
    }
    const stashed = changed && !kept && stashQueuedEdit(id, edit);
    closeQueuedEdit(id);
    if (changed)
      setNote({
        text: `The queued message is no longer queued. Your unsaved edit ${kept ? 'is in the composer' : stashed ? 'is in the stash' : 'was discarded: the stash is full'}.`,
        tone: 'warning',
      });
  };

  const startEdit = (one: QueuedMessage) => {
    if (question) return;
    if (!openQueuedEdit(id, one)) {
      setNote({ text: 'The stash is full. Save or cancel the open edit first.', tone: 'warning' });
      return;
    }
    requestAnimationFrame(() => editor.current?.focusEnd());
  };
  const cancelEdit = () => {
    closeQueuedEdit(id);
    requestAnimationFrame(() => editor.current?.focusEnd());
  };

  const showNote = (result: { note: string | null }) => {
    if (result.note) setNote({ text: result.note, tone: 'info' });
  };
  const sendNow = (messageId: string) => {
    setNote(null);
    queue.sendNow.mutate(messageId, { onSuccess: ({ data }) => showNote(data) });
  };
  const resume = () => {
    setNote(null);
    queue.resume.mutate();
  };

  // The box empties at the click; a message the daemon refused comes back, in front of anything typed since.
  const putBack = (typed: string) => setText((now) => (now.trim() === '' ? typed : `${typed}\n\n${now}`));
  /** Enter (`alternate` false) or mod+Enter (true): send, steer or queue, save an edit, or Resume an empty box. */
  const submit = (alternate = false): boolean => {
    // Steer or Queue: Enter does the browser's Follow-up behaviour, mod+Enter the other (t3code's composer).
    const steer = (followUp === FollowUpBehavior.Steer) !== alternate;
    if (tooLong) return false;
    if (edit) {
      if (empty || uploading) return false;
      const { message_id: messageId, text: written } = edit;
      // A promise, so the edit closes also when the operator moved to another page meanwhile.
      queue.edit.mutateAsync({ messageId, text: message.text, typed: written }).then(
        () => {
          settleQueuedEdit(id, messageId, written);
          // Only the opposite-action shortcut asks a saved message to steer, as for a new follow-up.
          if (alternate && running && steer) sendNow(messageId);
        },
        (failure: Error) => setNote({ text: `Could not save the queued message: ${failure.message}`, tone: 'warning' }),
      );
      requestAnimationFrame(() => editor.current?.focusEnd());
      return true;
    }
    // An empty box on a held queue: Enter does what Resume does.
    if (empty && held && !question) {
      resume();
      return true;
    }
    if (empty || uploading) return false;
    noteSent(id);
    // `/side <question>` and `/btw <question>` ask in a side chat, also while the agent works (t3code).
    const sideQuestion = sideChats ? sideChatCommand(text) : null;
    if (sideQuestion !== null && attachments.items.length === 0 && elements.picks.length === 0) {
      const typedCommand = text;
      setText('');
      setNote(null);
      startSideChat.mutate(sideQuestion === '' ? undefined : sideQuestion, {
        onSuccess: (chat) => onSideChat?.(chat),
        onError: (failure) => {
          putBack(typedCommand);
          setNote({ text: `Could not start a side chat: ${failure.message}`, tone: 'warning' });
        },
      });
      return true;
    }
    onSent();
    setNote(null);
    const typed = text;
    const sentPicks = elements.picks;
    const sentCarried = carried;
    const sentFiles = attachments.saved(message.attached);
    const kept = skills;
    const sentComments = comments;
    const sentCites = takeCiteNote(id, cites);
    const outgoingText = withReviewComments(withCites(message.text, sentCites), sentComments);
    // The operator's own words, without the passages, lines and elements the message quotes.
    const words = [typed, ...sentCites.map((cite) => cite.comment), ...sentComments.map((comment) => comment.text)];
    const outgoing = {
      text: outgoingText,
      ...(outgoingText === typed.trim() ? {} : { typed: words.filter(Boolean).join('\n\n') }),
    };
    clearReviewComments(id);
    clearCites(id);
    // The files leave the Draft at the click. A promise, not the mutation's own callbacks, settles it: it runs after
    // the operator moved to another Session, so a sent file never stays to go out again.
    attachments.remove(message.attached);
    setText('');
    setCarried([]);
    setSkills([]);
    recall.current = null;
    const sent = () => elements.drop(sentPicks.map((pick) => pick.id));
    const refused = () => {
      attachments.restore(sentFiles);
      putBack(typed);
      setSkills(kept);
      setCarried(sentCarried);
      for (const comment of sentComments) addReviewComment(id, comment);
      addCites(id, sentCites);
    };
    if (running) {
      (steer ? queue.steer : queue.queue).mutateAsync(outgoing).then(({ data }) => {
        sent();
        showNote(data);
      }, refused);
      return true;
    }
    if (fanning) {
      const skill = message.skill ? { skill: message.skill } : {};
      fanOut.mutateAsync({ ...outgoing, models: fanning, ...skill }).then(({ started }) => {
        const failed = started.filter((one) => one.session_id === null);
        const others = started.filter((one) => one.session_id !== null && one.session_id !== id).length;
        if (failed.length === started.length) return refused();
        sent();
        // The models that could not start stay picked, and the words come back for them.
        setSeveral(failed.length > 1 ? failed.map((one) => one.model) : null);
        if (failed.length > 0) putBack(typed);
        setNote({
          text: [
            others > 0 ? `Started ${others} more ${others === 1 ? 'Session' : 'Sessions'} in the background.` : '',
            ...failed.map((one) => `${modelShortName(one.model, [])} did not start: ${one.error ?? 'unknown error'}`),
          ]
            .filter(Boolean)
            .join(' '),
          tone: failed.length > 0 ? 'warning' : 'info',
        });
      }, refused);
      return true;
    }
    send.mutateAsync({ ...outgoing, ...(message.skill ? { skill: message.skill } : {}) }).then(sent, refused);
    return true;
  };

  // ArrowUp with the cursor on the first line of an empty box brings back the Session's earlier prompts, and ArrowDown
  // goes forward (t3code recall). A box holding files or elements keeps its arrows.
  const onKey = (event: KeyboardEvent): boolean => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return false;
    if (edit || question || attachments.items.length > 0 || elements.picks.length > 0 || carried.length > 0)
      return false;
    const up = event.key === 'ArrowUp';
    if (!editor.current?.caretOnEdge(up ? 'start' : 'end')) return false;
    const step = stepRecall({
      direction: up ? 'backward' : 'forward',
      entries: recallEntries(messages),
      position: recall.current,
      current: text,
    });
    if (step === null) return false;
    recall.current = step.position;
    setText(step.prompt);
    requestAnimationFrame(() => editor.current?.focusEnd());
    return true;
  };

  const stash = useComposerStash({
    sessionId: id,
    draft: active,
    cites: edit ? null : { list: cites, set: setCites, add: (more) => addCites(id, more) },
    editor,
    onNote: setNote,
    moveQueued: edit
      ? async () => {
          // The message leaving now is the move, not a lost edit: the recovery below leaves it alone.
          movingToStash.current = true;
          try {
            await queue.takeBack.mutateAsync(edit.message_id);
          } catch {
            return false;
          } finally {
            movingToStash.current = false;
          }
          closeQueuedEdit(id);
          return true;
        }
      : null,
  });

  // With two composers on the page, each takes the keys while the focus is in it; the page's own takes them otherwise.
  const ownsKeys = () => {
    const focused = document.activeElement;
    const composer = focused instanceof Element ? focused.closest('[data-composer]') : null;
    return composer !== null ? composer === frame.current : !secondary;
  };
  // The browser's own Save never opens over the composer: mod+S is always the stash's (t3code).
  useCommand('composer.stash', () => {
    if (!ownsKeys()) return false;
    const focused = document.activeElement;
    // Typing in another field: the key is claimed and nothing is stashed.
    if (inField(focused) && !frame.current?.contains(focused)) return;
    void stash.stash();
  });
  useCommand('composer.sendAlternate', () => {
    if (!running || !ownsKeys()) return false;
    submit(true);
  });
  useCommand('composer.sendAndNextSession', () => {
    if (secondary || running || edit || !ownsKeys() || !submit()) return false;
    runCommand('session.next');
  });
  // The first message of a Session with no turn yet: it runs on, and New Session opens in the same Repo.
  useCommand('composer.sendBackground', () => {
    if (secondary || edit || !unstarted || !ownsKeys() || !submit()) return false;
    useSessionNavigation.getState().requestNew(session.repo_id ?? 'none');
  });
  useCommand('composer.sendAndNewSession', () => {
    if (secondary || edit || !ownsKeys() || !submit()) return false;
    runCommand('session.new');
  });
  // Send now on the oldest: steered into the running turn, or started when none goes.
  useCommand('session.steerQueuedMessage', () => {
    const oldest = queued[0];
    if (!oldest || edit?.message_id === oldest.id || !ownsKeys()) return false;
    sendNow(oldest.id);
  });
  // Alt+Up at the very start of the box edits the newest queued message.
  useCommand('session.editQueuedMessage', () => {
    const newest = queued.at(-1);
    if (!newest || edit || question || !ownsKeys() || !editor.current?.caretAtStart()) return false;
    startEdit(newest);
  });

  const busy =
    send.isPending ||
    fanOut.isPending ||
    startSideChat.isPending ||
    queue.queue.isPending ||
    queue.steer.isPending ||
    queue.edit.isPending;
  const resumable = empty && held && !edit;
  const sendLabel = edit
    ? 'Update queued message'
    : running
      ? followUp === FollowUpBehavior.Steer
        ? 'Steer'
        : 'Queue'
      : resumable
        ? 'Resume'
        : 'Send';
  const mac = isMacPlatform();
  // The hints name the key Settings › Chat › Send shortcut sends with.
  const { send: sendKey } = sendKeys(sendShortcut, text, mac);
  // With mod+Enter as the send key, the other action has no key of its own.
  const otherKey = sendKey === 'Enter' ? (alternateKey ?? 'mod+Enter') : null;
  const otherPart = (does: string) => (otherKey ? `; ${otherKey} ${does}` : '');
  // Held Mod names what Mod+Enter does here (docs/specs/settings-and-appearance.md).
  const modHeld = useModifierHeld();
  const modEnterCommand = running
    ? 'composer.sendAlternate'
    : unstarted
      ? 'composer.sendBackground'
      : 'composer.sendAndNextSession';
  const [modEnterKey] = useActiveShortcuts([modEnterCommand], modHeld && !secondary && !edit, {
    composerFocus: true,
    turnRunning: running,
    sessionUnstarted: unstarted,
  });
  const modEnterWords =
    modEnterCommand === 'composer.sendAlternate'
      ? followUp === FollowUpBehavior.Steer
        ? 'Queue'
        : 'Steer'
      : modEnterCommand === 'composer.sendBackground'
        ? 'Start in background'
        : 'Send and next';
  const sendTitle = tooLong
    ? 'The message is over the 120,000-character limit. Shorten it, or attach the long part as a file.'
    : edit
      ? `${sendKey} saves the edit; the message keeps its place in the queue.`
      : running
        ? followUp === FollowUpBehavior.Steer
          ? `The agent is working. ${sendKey} steers this into the running turn${otherPart('queues it')}.`
          : `The agent is working. ${sendKey} queues this for when the turn ends${otherPart('steers it in')}.`
        : resumable
          ? `Resume: the oldest queued message starts. ${sendKey} in the empty box does the same.`
          : uploading
            ? 'Waiting for the attached files to upload'
            : sendHint(sendShortcut, text, mac);

  // Retry on a failed turn sends the operator's last message again, its skill with it (t3code's error banner).
  const lastPrompt = messages.findLast((one) => one.role === 'user' && one.parts.some((part) => 'text' in part));
  const retry = () => {
    if (!lastPrompt) return;
    setNote(null);
    const said = lastPrompt.parts.map((part) => ('text' in part ? part.text : '')).join('\n');
    send.mutate({
      text: said,
      ...(lastPrompt.skill ? { skill: { kind: lastPrompt.skill.kind, name: lastPrompt.skill.name } } : {}),
    });
  };

  // The Session's agent has no account to run on: an alert with the way to Settings › Accounts, not a status line.
  const noAccount =
    send.error instanceof ApiError && send.error.code === ErrorCode.NoAccount ? send.error.message : null;

  return (
    <div
      ref={frame}
      data-focus-area="composer"
      data-slot="composer"
      data-composer
      data-empty={empty}
      className="mx-auto flex w-full max-w-(--chat-max-width) flex-col gap-2 px-6 pb-4"
    >
      <ApprovalPrompts sessionId={id} />
      <SecretRequestCards sessionId={id} />
      <ConnectionTrouble messages={messages} />
      {question && <QuestionPanel key={question.request_id} sessionId={id} request={question} setPrompt={setText} />}
      {session.state === SessionState.Failed && session.last_error && (
        <div
          role="alert"
          className="flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-3 py-2 text-accent-900 text-xs"
        >
          <span className="min-w-0 flex-1">{session.last_error}</span>
          {lastPrompt && (
            <button
              type="button"
              disabled={send.isPending}
              title="Send your last message again"
              onClick={retry}
              className={buttonClasses({ className: 'flex-none px-3 py-1.25 text-xs text-text' })}
            >
              Retry
            </button>
          )}
        </div>
      )}
      {noAccount && (
        <div
          role="alert"
          className="flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-3 py-2 text-accent-900 text-xs"
        >
          <span className="min-w-0 flex-1">{noAccount}</span>
          <Link
            to="/settings?tab=accounts"
            className={buttonClasses({ className: 'flex-none px-3 py-1.25 text-xs no-underline text-text' })}
          >
            Open Accounts
          </Link>
        </div>
      )}
      {reverted && <RevertNote reverted={reverted} onClose={onRevertedClose} />}
      <GoalRow
        session={session}
        working={running}
        onCommand={(command) => {
          setNote(null);
          const failed = (failure: Error) => setNote({ text: failure.message, tone: 'warning' });
          if (running) queue.steer.mutate(command, { onSuccess: ({ data }) => showNote(data), onError: failed });
          else send.mutate(command, { onError: failed });
        }}
      />
      {/* The queue sits on the box's top edge; the box, drawn after it, covers its lower rim. */}
      <div className="flex flex-col">
        <div className="flex">
          <StashBadge
            count={stash.entries.length}
            open={stash.open}
            pulse={stash.pulse}
            onToggle={() => stash.setOpen((now) => !now)}
          />
        </div>
        {queued.length > 0 && (
          <QueueCard
            queued={queued}
            held={held}
            running={running}
            editingId={edit?.message_id ?? null}
            editBlocked={question ? "Answer the agent's question first." : null}
            sending={queue.sendNow.isPending}
            resuming={queue.resume.isPending}
            steerKey={steerKey}
            editKey={editKey}
            sessionId={id}
            onSendNow={sendNow}
            onMove={(messageId, beforeId) => queue.move.mutate({ messageId, beforeId })}
            moving={queue.move.isPending}
            onResume={resume}
            onEdit={startEdit}
            onCancelEdit={cancelEdit}
          />
        )}
        {cites.length > 0 && !edit && <CiteChips sessionId={id} cites={cites} />}
        {comments.length > 0 && <ReviewCommentChips sessionId={id} comments={comments} />}
        <MessageBox
          session={session}
          repos={repos}
          commands={commands}
          draft={active}
          label={edit ? 'Edit queued message' : 'Message'}
          handle={editor}
          takesPicks={takesPicks}
          length={sendLength}
          above={
            stash.open && (
              <StashMenu
                entries={stash.entries}
                shortcut={stashKey}
                composer={frame}
                onRestore={(entry) => void stash.restore(entry)}
                onDelete={stash.remove}
                onClose={() => {
                  stash.setOpen(false);
                  editor.current?.focusEnd();
                }}
              />
            )
          }
          placeholder={
            edit
              ? `Edit the queued message. ${sendKey} saves it in its place.`
              : question
                ? 'Answer the question above. A message typed here waits in the queue.'
                : running
                  ? followUp === FollowUpBehavior.Steer
                    ? `The agent is working. ${sendKey} steers this into the running turn.`
                    : `The agent is working. ${sendKey} queues this for when the turn ends.`
                  : held
                    ? `The queue is on hold. ${sendKey} in the empty box resumes it; a new message joins it and resumes it.`
                    : secondary
                      ? 'Ask a side question. The Session keeps working.'
                      : 'Ask anything. @ files, $ skills, / commands, & repos'
          }
          // The first key is the operator's turn to speak: the agent can start up meanwhile.
          onFirstKey={session.supports.warm ? () => warmSession(id) : undefined}
          onSubmit={() => void submit()}
          onKey={onKey}
          status={
            send.isError &&
            noAccount === null && (
              <span role="alert" className="text-xs text-accent-700">
                {send.error.message}
              </span>
            )
          }
          toolbar={
            <>
              <ComposerSettings
                session={session}
                several={takesSeveralModels(session) ? { selected: several, onChange: setSeveral } : undefined}
              />
              <PlayRun sessionId={id} />
              {running && !edit && <StopRun sessionId={id} round />}
              {edit && (
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="cursor-pointer h-10 flex-none rounded-full border border-line bg-card px-4 text-sm text-text hover:bg-neutral-200"
                >
                  Cancel
                </button>
              )}
              {modEnterKey && (
                <kbd
                  data-send-hint
                  className="flex-none rounded-sm border border-line bg-card px-1.5 py-0.5 font-mono text-[11px] text-neutral-800 shadow-sm"
                >
                  {modEnterKey} {modEnterWords}
                </kbd>
              )}
              {(!running || !empty || edit) && (
                <button
                  type="button"
                  aria-label={sendLabel}
                  title={sendTitle}
                  disabled={(empty && !resumable) || uploading || busy || tooLong}
                  onClick={() => void submit()}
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
                    <path d={edit ? 'M5 12.5 10 17.5 19 7' : resumable ? 'M8 5v14l11-7Z' : 'M12 19V5M5 12l7-7 7 7'} />
                  </svg>
                </button>
              )}
            </>
          }
        />
      </div>
      {!secondary && <ComposerContextStrip session={session} repos={repos} started={messages.length > 0} />}
      {note && (
        <p
          role="status"
          className={`m-0 flex items-start gap-2 px-2 text-xs ${note.tone === 'warning' ? 'text-accent-700' : 'text-neutral-700'}`}
        >
          <span className="min-w-0 flex-1">{note.text}</span>
          <button
            type="button"
            aria-label="Close note"
            onClick={() => setNote(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
          >
            ×
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * The Session's queue as a tinted card the composer's top edge tucks over: Queued and the count while the run goes,
 * On hold with Resume after a Stop, a pause, a failure or a restart. Over three messages it folds to the first two and
 * "Show all N queued". Each row has Move up and down, Send now, Edit (in the composer) and Remove (t3code
 * `QueuedRunsControl`).
 */
function QueueCard({
  queued,
  held,
  running,
  editingId,
  editBlocked,
  sending,
  resuming,
  steerKey,
  editKey,
  sessionId,
  onSendNow,
  onMove,
  moving,
  onResume,
  onEdit,
  onCancelEdit,
}: {
  queued: QueuedMessage[];
  held: boolean;
  running: boolean;
  editingId: string | null;
  /** Why Edit is off; null when it is on. */
  editBlocked: string | null;
  sending: boolean;
  resuming: boolean;
  steerKey: string | null;
  editKey: string | null;
  sessionId: string;
  onSendNow: (messageId: string) => void;
  /** Moves a message before another, or to the end with null (t3code `queuedRunMoves`). */
  onMove: (messageId: string, beforeId: string | null) => void;
  moving: boolean;
  onResume: () => void;
  onEdit: (message: QueuedMessage) => void;
  onCancelEdit: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const foldable = queued.length > QUEUE_VISIBLE_ROWS;
  const shown = foldable && !showAll ? queued.slice(0, QUEUE_VISIBLE_ROWS - 1) : queued;
  const count = `${queued.length} queued`;
  return (
    <section
      aria-label={`${queued.length} queued ${queued.length === 1 ? 'message' : 'messages'}`}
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
          {held ? `${count}: resume when you are ready` : `${count}: the oldest goes when the turn ends`}
        </span>
        {held && (
          <button
            type="button"
            disabled={resuming}
            onClick={onResume}
            title="Resume: the oldest queued message starts, and the rest follow."
            className="ml-auto cursor-pointer rounded-full border border-line bg-card px-2.5 py-0.5 text-xs text-text hover:bg-neutral-200 disabled:cursor-wait"
          >
            Resume
          </button>
        )}
      </div>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {shown.map((one, position) => {
          const editing = one.id === editingId;
          const sendTip = !running
            ? 'Start a turn with this message'
            : isCommand(one.text)
              ? 'Move this command to the front of the queue'
              : 'Send into the current turn';
          const editTip = editBlocked ?? 'Edit in the composer';
          return (
            <li
              key={one.id}
              aria-label={`Queued message ${position + 1} of ${queued.length}, not sent`}
              aria-current={editing ? 'true' : undefined}
              className="flex items-start gap-2"
            >
              <div className="min-w-0 flex-1">
                <QueuedText message={one.text} />
              </div>
              <span className="flex flex-none items-center gap-0.5">
                {editing ? (
                  <>
                    <span className="px-1 text-xs text-text">Editing in the composer</span>
                    <button
                      type="button"
                      aria-label="Cancel editing queued message"
                      onClick={onCancelEdit}
                      className="cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0.5 text-xs text-accent-700 hover:bg-neutral-200"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    {queued.length > 1 && editingId === null && (
                      <>
                        <button
                          type="button"
                          aria-label="Move up"
                          title="Move up"
                          disabled={moving || position === 0}
                          onClick={() => onMove(one.id, queued[position - 1]?.id ?? null)}
                          className={responseAction}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label="Move down"
                          title="Move down"
                          disabled={moving || position === queued.length - 1}
                          onClick={() => {
                            // The last row of a folded queue opens the fold, so the moved message stays in sight.
                            if (foldable && !showAll && position === shown.length - 1) setShowAll(true);
                            onMove(one.id, queued[position + 2]?.id ?? null);
                          }}
                          className={responseAction}
                        >
                          ↓
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label="Send now"
                      disabled={sending}
                      onClick={() => onSendNow(one.id)}
                      title={position === 0 && steerKey ? `${sendTip} (${steerKey})` : sendTip}
                      className={responseAction}
                    >
                      <SendIcon />
                    </button>
                    <button
                      type="button"
                      aria-label="Edit queued message"
                      disabled={editBlocked !== null || editingId !== null}
                      onClick={() => onEdit(one)}
                      title={one === queued.at(-1) && editKey && !editBlocked ? `${editTip} (${editKey})` : editTip}
                      className={responseAction}
                    >
                      <PencilIcon />
                    </button>
                    <RemoveQueued
                      sessionId={sessionId}
                      messageId={one.id}
                      button={(remove, removing) => (
                        <button
                          type="button"
                          aria-label="Remove queued message"
                          disabled={removing}
                          onClick={remove}
                          title="Remove from queue: it is not sent and does not come back into the box."
                          className={responseAction}
                        >
                          ×
                        </button>
                      )}
                    />
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {foldable && (
        <button
          type="button"
          aria-expanded={showAll}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setShowAll((now) => !now)}
          className="mt-1.5 cursor-pointer border-0 bg-transparent p-0 text-xs text-neutral-700 hover:text-text"
        >
          {showAll ? 'Show fewer' : `Show all ${queued.length} queued`}
        </button>
      )}
    </section>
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
        {result.unrestored.length > 0 &&
          ` Not put back, with no checkpoint at that turn or another Session working in them: ${result.unrestored.join(', ')}.`}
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
