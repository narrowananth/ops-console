import { fileToken } from '@ops-console/shared';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { consolePx } from '../app/ui-store';
import { isMacPlatform } from '../keybindings/match';
import { enterAction, useSendShortcut } from '../lib/composer-settings';
import { filesIn } from './attachments';
import {
  type EditKind,
  emptyHistory,
  type History,
  kindOfInput,
  record,
  redo,
  type Snapshot,
  undo,
} from './composer-history';
import {
  applyTextEdit,
  codeBlockEnter,
  codeBlockTab,
  continueList,
  DECORATION_KINDS,
  decorations,
  fenceAt,
  indentList,
  setFenceLanguage,
  type TextEdit,
  toggleWrap,
} from './composer-markdown';
import {
  attachedName,
  CHIP_CLASS,
  chipsIn,
  describeMention,
  type KnownNames,
  MENTION_NOUN,
  mentionIcon,
  type Token,
} from './mentions';
import { isPasteAsText, pastesAsFile } from './message-length';

export type MessageEditorHandle = {
  /** Focuses the message with the cursor after its last character. */
  focusEnd: () => void;
  /** Takes the word before the cursor out and puts the mention in its place, as a chip. */
  replaceToken: (raw: string | null) => void;
  /** Types `text` at the cursor, as the keyboard would. */
  insertText: (text: string) => void;
  /** Puts an attached file's chip where the cursor is, or where it was last, or at the end. */
  insertFile: (name: string) => void;
  /** Puts text at the cursor with a chip for each mention and file in it, as a paste of the box's own text does. */
  insertMessage: (text: string) => void;
  /** The cursor sits, collapsed, on the box's first visual line (`start`) or its last (`end`). */
  caretOnEdge: (edge: 'start' | 'end') => boolean;
  /** The cursor sits, collapsed, before the box's first character. */
  caretAtStart: () => boolean;
  /** Sets the language of the code block the cursor is (or last was) in. */
  setCodeLanguage: (language: string) => void;
  /** Takes a paste made while the focus was elsewhere, as a paste into the box would be. */
  paste: (data: DataTransfer) => void;
  /** The text selected in the box with the text before and after it; null with nothing selected there. */
  selection: () => { text: string; before: string; after: string } | null;
};

type Props = {
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  /** The word before the cursor when it starts with `$`, `@`, `/` or `#`; null when it does not. */
  onToken?: (token: Token | null) => void;
  /** The option the open menu has picked, for assistive technology. */
  activeId?: string;
  onPasteFiles: (files: File[]) => void;
  /**
   * Sees pasted text first: true means the page took it (a copied message brings its files back) and the editor leaves
   * it, and the page puts the result in with `insertMessage`.
   */
  onPasteMessage?: (text: string) => boolean;
  /** The text of what was just copied or cut from the box. */
  onCopyText?: (text: string) => void;
  /** Enter. Enter with a modifier is left to the keybindings. */
  onSubmit: () => void;
  /** A click on an attached file's chip. */
  onOpenFile?: (name: string) => void;
  /** The × on an attached file's chip: the file leaves the message. */
  onRemoveFile?: (name: string) => void;
  /** The Connections and Repos a typed `#name` or `&name` is drawn as a chip for. */
  known?: KnownNames;
  /** Sees each key first; true means it was handled (the menus' arrows and Enter) and the editor leaves it. */
  onKey?: (event: KeyboardEvent) => boolean;
  /** The characters the message sends now, the page's additions included: a paste that would pass the cap is a file. */
  messageLength?: number;
  /**
   * Rich text: Markdown is styled as it is typed, Shift+Enter continues a list, Enter in a code block adds a line, Tab
   * nests list items, and mod+B, mod+I, mod+E and mod+Shift+X wrap the selection.
   */
  richText?: boolean;
  /** The code block the cursor is in, with its language; null outside one. */
  onFence?: (fence: { language: string } | null) => void;
  /** A click on a pasted secret's chip. */
  onSecretChip?: (raw: string) => void;
  /**
   * Pasted text with the secrets in it swapped for their placeholders, once the daemon keeps them; null when it holds
   * none, so the paste goes in at once.
   */
  maskSecrets?: (text: string) => Promise<string> | null;
};

const MENTION_ATTR = 'data-mention';
/** The × inside an attached file's chip. */
const REMOVE_ATTR = 'data-remove-file';
/** What copy writes besides plain text, so a paste inside the console brings the chips back. */
const CLIPBOARD_TYPE = 'application/x-ops-console-composer';

/**
 * The message box: text with a chip for each `$skill` and `@file` mention. Its value is the plain text the agent reads,
 * each chip written as its mention (`$code-review`, `@src/app.ts`). Enter sends, Shift+Enter adds a line, Enter with Cmd, Ctrl or Alt is a keybinding, pasted text
 * comes in plain, and a paste that came from this box brings its chips back.
 */
export const MessageEditor = forwardRef<MessageEditorHandle, Props>(function MessageEditor(
  {
    label,
    value,
    placeholder,
    onChange,
    onToken,
    activeId,
    onPasteFiles,
    onPasteMessage,
    onCopyText,
    onSubmit,
    onOpenFile,
    onRemoveFile,
    onKey,
    known,
    messageLength,
    richText = false,
    onFence,
    onSecretChip,
    maskSecrets,
  },
  handle,
) {
  const root = useRef<HTMLDivElement>(null);
  const sendShortcut = useSendShortcut();
  // Until when a paste goes in as text whatever its size: mod+Shift+V arms it for a second (t3code).
  const inlineUntil = useRef(0);
  const emitted = useRef<string | null>(null);
  const reported = useRef<string | null>(null);
  const tokenRef = useRef(onToken);
  tokenRef.current = onToken;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const namesRef = useRef(known);
  namesRef.current = known;
  // Where the cursor last was in the box: a file picker takes the focus, and the file still goes there.
  const lastCaret = useRef<Range | null>(null);
  const richRef = useRef(richText);
  richRef.current = richText;
  const fenceRef = useRef(onFence);
  fenceRef.current = onFence;
  const reportedFence = useRef<string | null>(null);
  // The composer's own undo history: the browser's would end at every redraw.
  const history = useRef<History>(emptyHistory());

  /** The text and the cursor now. */
  const snapshot = useCallback((): Snapshot => {
    const node = root.current;
    if (!node) return { text: '', caret: 0 };
    const text = serialize(node);
    const caret =
      caretIn(node) ??
      (lastCaret.current && node.contains(lastCaret.current.startContainer) ? lastCaret.current : null);
    return { text, caret: caret ? offsetOf(node, caret.startContainer, caret.startOffset) : text.length };
  }, []);
  /** Marks the state before a change as a step to undo back to. */
  const checkpoint = useCallback(
    (kind: EditKind = 'other') => {
      history.current = record(history.current, snapshot(), kind, Date.now());
    },
    [snapshot],
  );

  const report = useCallback(() => {
    const node = root.current;
    if (!node) return;
    const selection = document.getSelection();
    if (selection && selection.rangeCount > 0 && node.contains(selection.anchorNode)) {
      lastCaret.current = selection.getRangeAt(0).cloneRange();
    }
    const found = tokenAtCaret(node);
    const key = found?.token.key ?? null;
    // The focus out of the box (on the language picker, say) keeps the block it was in.
    if (fenceRef.current && (document.activeElement === node || caretIn(node))) {
      const caret = caretIn(node);
      const fence =
        richRef.current && caret
          ? fenceAt(serialize(node), offsetOf(node, caret.startContainer, caret.startOffset))
          : null;
      const language = fence ? fence.language : null;
      if (language !== reportedFence.current) {
        reportedFence.current = language;
        fenceRef.current(language === null ? null : { language });
      }
    }
    if (key === reported.current) return;
    reported.current = key;
    tokenRef.current?.(found?.token ?? null);
  }, []);

  // Every change to the box goes out through here, typed or put in by the page, so the stored draft is what shows.
  const emit = useCallback(() => {
    const node = root.current;
    if (!node) return;
    const next = serialize(node);
    emitted.current = next;
    changeRef.current(next);
    paint(node, richRef.current ? next : null);
    report();
  }, [report]);

  /** Puts a text edit in as one undo step, the cursor where the edit says. */
  const applyEdit = useCallback(
    (edit: TextEdit) => {
      const node = root.current;
      if (!node) return;
      checkpoint();
      const next = applyTextEdit(serialize(node), edit);
      draw(node, next, true, namesRef.current);
      placeCaret(pointAt(node, edit.caret));
      revealCaret(node);
      emit();
    },
    [checkpoint, emit],
  );

  /** Shows a state from the history: its text, and the cursor where it was. */
  const restore = useCallback(
    (to: Snapshot) => {
      const node = root.current;
      if (!node) return;
      // The word at the cursor was being typed: it stays text, as it was, not a chip.
      draw(node, to.text, true, namesRef.current, to.caret);
      placeCaret(pointAt(node, to.caret));
      revealCaret(node);
      emit();
    },
    [emit],
  );
  const stepHistory = useCallback(
    (back: boolean) => {
      const step = (back ? undo : redo)(history.current, snapshot());
      if (step === null) return;
      history.current = step.history;
      restore(step.to);
    },
    [restore, snapshot],
  );

  // Every change the browser makes is recorded first, grouped by word; its own undo and redo are the history's.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const before = (event: InputEvent) => {
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        stepHistory(event.inputType === 'historyUndo');
        return;
      }
      checkpoint(kindOfInput(event.inputType, event.data));
    };
    node.addEventListener('beforeinput', before);
    return () => node.removeEventListener('beforeinput', before);
  }, [checkpoint, stepHistory]);

  // Rich text turned on or off: the styling follows.
  useEffect(() => {
    const node = root.current;
    if (node) paint(node, richText ? serialize(node) : null);
    return () => {
      if (node) paint(node, null);
    };
  }, [richText]);

  // The value changed from outside (sent, restored, taken back): draw it again.
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || value === emitted.current || value === serialize(node)) return;
    // Put in by the page (restored, recalled, stashed) is a step to undo; a box emptied by a send starts afresh.
    if (value === '') history.current = emptyHistory();
    else checkpoint();
    // Words from another window that leave those before the cursor as they were leave the cursor too.
    const selection = document.getSelection();
    const caret =
      document.activeElement === node && selection && selection.rangeCount > 0 && node.contains(selection.focusNode)
        ? offsetOf(node, selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset)
        : null;
    const stays = caret !== null && value.startsWith(serialize(node).slice(0, caret));
    draw(node, value, true, namesRef.current);
    emitted.current = value;
    paint(node, richRef.current ? value : null);
    if (document.activeElement === node) placeCaret(caret !== null && stays ? pointAt(node, caret) : endOf(node));
  }, [value, checkpoint]);

  // Back from another tab or window with the box still focused: the browser may have dropped the cursor.
  useEffect(() => {
    const restore = () => {
      const node = root.current;
      if (!node || document.visibilityState !== 'visible' || document.activeElement !== node) return;
      const selection = document.getSelection();
      if (selection && selection.rangeCount > 0 && node.contains(selection.anchorNode)) return;
      placeCaret(
        lastCaret.current && node.contains(lastCaret.current.startContainer) ? lastCaret.current : endOf(node),
      );
    };
    document.addEventListener('visibilitychange', restore);
    window.addEventListener('focus', restore);
    return () => {
      document.removeEventListener('visibilitychange', restore);
      window.removeEventListener('focus', restore);
    };
  }, []);

  // The menus follow the cursor: a move into or out of a `$`, `@` or `/` word opens or closes its menu.
  useEffect(() => {
    document.addEventListener('selectionchange', report);
    return () => document.removeEventListener('selectionchange', report);
  }, [report]);

  useImperativeHandle(
    handle,
    () => ({
      focusEnd: () => {
        const node = root.current;
        if (!node) return;
        node.focus();
        placeCaret(endOf(node));
        revealCaret(node);
      },
      replaceToken: (raw) => {
        const node = root.current;
        if (!node) return;
        checkpoint();
        replaceTokenIn(node, raw);
        emit();
      },
      selection: () => {
        const node = root.current;
        const picked = document.getSelection();
        if (!node || !picked || picked.rangeCount === 0 || picked.isCollapsed) return null;
        const range = picked.getRangeAt(0);
        if (!node.contains(range.startContainer) || !node.contains(range.endContainer)) return null;
        const before = document.createRange();
        before.selectNodeContents(node);
        before.setEnd(range.startContainer, range.startOffset);
        const after = document.createRange();
        after.selectNodeContents(node);
        after.setStart(range.endContainer, range.endOffset);
        return { text: range.toString(), before: before.toString(), after: after.toString() };
      },
      insertText: (text) => {
        root.current?.focus();
        checkpoint();
        document.execCommand('insertText', false, text);
      },
      insertFile: (name) => {
        const node = root.current;
        if (!node) return;
        node.focus();
        const selection = document.getSelection();
        const inside = selection && selection.rangeCount > 0 && node.contains(selection.anchorNode);
        if (!inside)
          placeCaret(
            lastCaret.current && node.contains(lastCaret.current.startContainer) ? lastCaret.current : endOf(node),
          );
        checkpoint();
        insertHtml(chip(fileToken(name)).outerHTML);
        document.execCommand('insertText', false, ' ');
        revealCaret(node);
        emit();
      },
      caretOnEdge: (edge) => {
        const node = root.current;
        return node ? caretOnEdge(node, edge) : false;
      },
      caretAtStart: () => {
        const node = root.current;
        const caret = node ? caretIn(node) : null;
        if (!node || !caret) return false;
        const before = document.createRange();
        before.setStart(node, 0);
        before.setEnd(caret.startContainer, caret.startOffset);
        return before.toString() === '' && before.cloneContents().querySelector(`[${MENTION_ATTR}], br`) === null;
      },
      insertMessage: (text) => {
        const node = root.current;
        if (!node) return;
        node.focus();
        const selection = document.getSelection();
        const inside = selection && selection.rangeCount > 0 && node.contains(selection.anchorNode);
        if (!inside)
          placeCaret(
            lastCaret.current && node.contains(lastCaret.current.startContainer) ? lastCaret.current : endOf(node),
          );
        checkpoint();
        insertChips(node, text, namesRef.current);
        emit();
      },
      setCodeLanguage: (language) => {
        const node = root.current;
        if (!node) return;
        const { text, caret } = snapshot();
        const fence = fenceAt(text, caret);
        if (!fence) return;
        node.focus();
        applyEdit(setFenceLanguage(fence, language, caret));
      },
      paste: (data) => {
        const node = root.current;
        if (!node) return;
        node.focus();
        placeCaret(endOf(node));
        pasteRef.current(node, data);
      },
    }),
    [emit, checkpoint, snapshot, applyEdit],
  );

  /** A paste into the box: files attach, the page may take the text, and the rest goes in as plain text. */
  const pasteInto = (node: HTMLElement, data: DataTransfer) => {
    const files = filesIn(data);
    // A pasted screenshot or copied file attaches; pasted text comes in as plain text.
    if (files.length > 0) {
      onPasteFiles(files);
      return;
    }
    const text = data.getData('text/plain');
    if (text && onPasteMessage?.(text)) return;
    const own = data.getData(CLIPBOARD_TYPE);
    if (own) {
      checkpoint();
      insertChips(node, own, namesRef.current);
      emit();
      return;
    }
    // Text too long to draw in the box, or past the cap, attaches as a file the operator can still open and read.
    const inline = Date.now() <= inlineUntil.current;
    inlineUntil.current = 0;
    const replaced = document.getSelection()?.toString().length ?? 0;
    if (pastesAsFile(text, messageLength ?? value.length, replaced, inline)) {
      onPasteFiles([new File([text], 'pasted-text.txt', { type: 'text/plain' })]);
      return;
    }
    const masked = maskSecrets?.(text) ?? null;
    if (masked !== null) {
      // The cursor may move while the daemon answers: the masked text goes where the paste was made.
      const selection = document.getSelection();
      const at = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
      void masked.then((safe) => {
        if (safe === '') return;
        node.focus();
        placeCaret(at && node.contains(at.startContainer) ? at : endOf(node));
        checkpoint();
        insertChips(node, safe, namesRef.current);
        revealCaret(node);
        emit();
      });
      return;
    }
    checkpoint();
    document.execCommand('insertText', false, text);
    revealCaret(node);
  };
  const pasteRef = useRef(pasteInto);
  pasteRef.current = pasteInto;

  /** Tab and the Markdown keys of the rich text composer; true when the key was taken. */
  const richKey = (event: React.KeyboardEvent<HTMLDivElement>): boolean => {
    const node = event.currentTarget;
    const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
    const selection = document.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range || !node.contains(range.startContainer)) return false;
    const text = serialize(node);
    const from = offsetOf(node, range.startContainer, range.startOffset);
    const to = offsetOf(node, range.endContainer, range.endOffset);
    let edit: TextEdit | null = null;
    // A wrap needs a selection, so mod+B with none stays the sidebar's.
    if (mod && !event.altKey && from !== to) {
      const key = event.key.toLowerCase();
      const mark = event.shiftKey
        ? key === 'x'
          ? '~~'
          : null
        : key === 'b'
          ? '**'
          : key === 'i'
            ? '_'
            : key === 'e'
              ? '`'
              : null;
      if (mark) edit = toggleWrap(text, from, to, mark);
    } else if (event.key === 'Tab' && !mod && !event.altKey) {
      edit =
        (from === to ? codeBlockTab(text, from, event.shiftKey) : null) ?? indentList(text, from, to, event.shiftKey);
    }
    if (edit === null) return false;
    applyEdit(edit);
    return true;
  };

  return (
    <div className="relative">
      {value === '' && (
        <span
          aria-hidden
          dir="auto"
          className="pointer-events-none absolute top-3.5 right-4 left-4 text-sm leading-relaxed text-neutral-600"
        >
          {placeholder}
        </span>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a textarea cannot hold the mention chips; this is the text box */}
      <div
        ref={root}
        role="textbox"
        tabIndex={0}
        aria-multiline
        aria-label={label}
        aria-placeholder={placeholder}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        // Each message reads in its own direction: Arabic or Hebrew right to left, the rest left to right.
        dir="auto"
        data-rich-text={richText ? '' : undefined}
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        onMouseDown={(event) => {
          // The × keeps the cursor where it was.
          if (event.target instanceof Element && event.target.closest(`[${REMOVE_ATTR}]`)) event.preventDefault();
        }}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target.closest(`[${MENTION_ATTR}]`) : null;
          const raw = target?.getAttribute(MENTION_ATTR) ?? '';
          if (raw !== '' && describeMention(raw).kind === 'secret') {
            onSecretChip?.(raw);
            return;
          }
          const name = attachedName(raw);
          if (name === null) return;
          if (event.target instanceof Element && event.target.closest(`[${REMOVE_ATTR}]`)) onRemoveFile?.(name);
          else onOpenFile?.(name);
        }}
        onCopy={(event) => copy(event, false, onCopyText)}
        onCut={(event) => {
          checkpoint();
          copy(event, true, onCopyText);
        }}
        onPaste={(event) => {
          event.preventDefault();
          pasteInto(event.currentTarget, event.clipboardData);
        }}
        onKeyDown={(event) => {
          if (isPasteAsText(event.nativeEvent, isMacPlatform())) inlineUntil.current = Date.now() + 1000;
          if (onKey?.(event.nativeEvent)) {
            event.preventDefault();
            return;
          }
          const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
          const letter = event.key.toLowerCase();
          // Undo and redo step through the composer's own history.
          if (mod && !event.altKey && (letter === 'z' || (!isMacPlatform() && letter === 'y'))) {
            event.preventDefault();
            stepHistory(letter === 'z' && !event.shiftKey);
            return;
          }
          if (richText && !event.nativeEvent.isComposing && richKey(event)) {
            event.preventDefault();
            return;
          }
          // A finished `&name` of a Repo becomes its chip as the space is typed, as a pick does.
          if (event.key === ' ' && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey) {
            const found = known && tokenAtCaret(event.currentTarget);
            if (found?.token.trigger === '&' && known?.repos?.has(found.token.query)) {
              event.preventDefault();
              replaceTokenIn(event.currentTarget, found.token.text);
              return;
            }
          }
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          // Settings › Chat › Send shortcut. Any other Enter with Cmd, Ctrl or Alt is a keybinding (send the other
          // way, send and go on, send the queue's oldest): the page's dispatcher runs it.
          const node = event.currentTarget;
          const text = serialize(node);
          const mac = isMacPlatform();
          const other = event.altKey || (mac ? event.ctrlKey : event.metaKey);
          const action = enterAction(sendShortcut, text, { mod, shift: event.shiftKey, other });
          // A held Enter adds lines and never sends: the key may still be down from a dialog or a Start button.
          if (event.repeat && (action === 'pass' || mod)) {
            event.preventDefault();
            return;
          }
          if (action === 'pass') return;
          event.preventDefault();
          if (action === 'send' && mod) {
            onSubmit();
            return;
          }
          const caret = caretIn(node);
          const at = caret ? offsetOf(node, caret.startContainer, caret.startOffset) : null;
          // In a code block Enter adds a line, whatever the send key.
          const inCode = richText && at !== null ? codeBlockEnter(text, at) : null;
          if (inCode) {
            applyEdit(inCode);
            return;
          }
          if (action === 'line') {
            const list = richText && at !== null ? continueList(text, at) : null;
            if (list) applyEdit(list);
            else {
              checkpoint();
              document.execCommand('insertLineBreak');
            }
          } else if (!event.repeat) onSubmit();
        }}
        className="block max-h-[50vh] min-h-28 w-full overflow-y-auto px-4 pt-3.5 pb-1.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-text outline-none"
      />
    </div>
  );
});

/** Takes the word before the cursor out of the box and puts `raw` there as a chip and a space; null only takes it out. */
function replaceTokenIn(node: HTMLElement, raw: string | null) {
  const found = tokenAtCaret(node);
  if (!found) return;
  node.focus();
  const range = document.createRange();
  range.setStart(found.text, found.start);
  range.setEnd(found.text, found.end);
  placeCaret(range);
  if (raw === null) {
    document.execCommand('delete');
    return;
  }
  // Two commands, so undo steps back over the chip and then the space.
  insertHtml(chip(raw).outerHTML);
  document.execCommand('insertText', false, ' ');
}

/** Puts `text` at the cursor with a chip for each mention and attached file in it. */
function insertChips(node: HTMLElement, text: string, names?: KnownNames) {
  const holder = document.createElement('div');
  draw(holder, text, false, names);
  insertHtml(holder.innerHTML);
  revealCaret(node);
}

/** Writes the selection as plain text and as the box's own form; a cut takes it out too. */
function copy(event: React.ClipboardEvent<HTMLElement>, cut: boolean, onCopyText?: (text: string) => void) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  event.preventDefault();
  const text = serialize(selection.getRangeAt(0).cloneContents());
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData(CLIPBOARD_TYPE, text);
  onCopyText?.(text);
  if (cut) document.execCommand('delete');
}

/**
 * The message as text: each chip as its mention, each line break as `\n`. A last `<br>` only holds the cursor, unless
 * `part` says the node is a piece of the box, where it is a line break like any other.
 */
function serialize(node: Node, part = false): string {
  let out = '';
  const walk = (parent: Node) => {
    parent.childNodes.forEach((child, index) => {
      if (child.nodeType === Node.TEXT_NODE) out += (child.textContent ?? '').replace(/\u00a0/g, ' ');
      else if (child instanceof HTMLElement && child.hasAttribute(MENTION_ATTR))
        out += child.getAttribute(MENTION_ATTR) ?? '';
      else if (child.nodeName === 'BR') {
        if (part || parent !== node || index < parent.childNodes.length - 1) out += '\n';
      } else if (child.nodeName === 'DIV' || child.nodeName === 'P') {
        if (out !== '' && !out.endsWith('\n')) out += '\n';
        walk(child);
      } else walk(child);
    });
  };
  walk(node);
  return out;
}

/** Draws `value` into the box: text, a `<br>` per line break, a chip per mention. */
function draw(node: HTMLElement, value: string, anchorCursor = false, names?: KnownNames, typing?: number) {
  node.replaceChildren();
  let at = 0;
  const text = (piece: string) => {
    piece.split('\n').forEach((line, index) => {
      if (index > 0) node.append(document.createElement('br'));
      if (line) node.append(document.createTextNode(line));
    });
  };
  for (const { raw, start, end } of chipsIn(value, names)) {
    if (end === typing) continue;
    text(value.slice(at, start));
    node.append(chip(raw));
    at = end;
  }
  text(value.slice(at));
  // A line break at the very end needs one more for the cursor to sit on the new line. In the box itself a last chip
  // needs one too: the cursor after it has no line to draw on, and a `<br>` last in the box is not part of the text.
  const last = node.lastChild;
  const endsInChip = anchorCursor && last instanceof HTMLElement && last.hasAttribute(MENTION_ATTR);
  if (value.endsWith('\n') || endsInChip) node.append(document.createElement('br'));
}

const SVG = 'http://www.w3.org/2000/svg';

/** A mention as a chip that cannot be edited into: the cursor steps over it and Backspace takes it whole. */
function chip(raw: string): HTMLElement {
  const { kind, label, title, badge } = describeMention(raw);
  const element = document.createElement('span');
  element.setAttribute(MENTION_ATTR, raw);
  element.contentEditable = 'false';
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', `${MENTION_NOUN[kind]} ${label}`);
  element.title = title;
  element.className = CHIP_CLASS[kind];
  const name = Object.assign(document.createElement('span'), { className: 'min-w-0 truncate', textContent: label });
  // A group, not a button: the × inside it is a button of its own.
  if (kind === 'attachment') element.setAttribute('role', 'group');
  const icon = mentionIcon(kind);
  if (icon !== null) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'flex-none');
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', icon);
    svg.append(path);
    element.append(svg, name);
  } else {
    const mark = Object.assign(document.createElement('span'), { className: CHIP_CLASS.badge });
    mark.setAttribute('data-badge', badge || 'FILE');
    mark.setAttribute('aria-hidden', 'true');
    element.append(mark, name);
  }
  if (kind === 'attachment') {
    const remove = Object.assign(document.createElement('button'), {
      type: 'button',
      textContent: '×',
      title: `Remove ${label}`,
      className:
        '-mr-0.5 flex size-4 flex-none cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 leading-none text-neutral-700 hover:bg-neutral-300 hover:text-text',
    });
    remove.setAttribute(REMOVE_ATTR, '');
    remove.setAttribute('aria-label', `Remove ${label}`);
    element.append(remove);
  }
  return element;
}

/** The `$`, `@`, `/`, `#` or `&` word that ends at the cursor, with where it sits in its text node. */
function tokenAtCaret(node: HTMLElement): { token: Token; text: Text; start: number; end: number } | null {
  const selection = document.getSelection();
  const at = selection?.anchorNode;
  if (!selection?.isCollapsed || !at || !node.contains(at) || !(at instanceof Text)) return null;
  const end = selection.anchorOffset;
  const word = /\S*$/.exec(at.data.slice(0, end))?.[0] ?? '';
  const trigger = word.charAt(0);
  if (trigger !== '$' && trigger !== '@' && trigger !== '/' && trigger !== '&' && trigger !== '#') return null;
  // A skill's name starts with a letter and has no other characters: `$x^2` is math being typed, `$5` a price.
  if (trigger === '$' && !/^\$([A-Za-z][A-Za-z0-9:_-]*)?$/.test(word)) return null;
  // A pull request is found by its number or a word: `##` or `#(` is not one being typed.
  if (trigger === '#' && !/^#[A-Za-z0-9_.-]*$/.test(word)) return null;
  // A Repo's name has no other characters: `&&` or `&(` is not one being typed.
  if (trigger === '&' && !/^&[A-Za-z0-9_.-]*$/.test(word)) return null;
  const start = end - word.length;
  // Where the word starts in the message, so the same word in another place is another menu.
  const before = document.createRange();
  before.setStart(node, 0);
  before.setEnd(at, start);
  const place = serialize(before.cloneContents()).length;
  return { token: { trigger, query: word.slice(1), text: word, key: `${place}:${word}` }, text: at, start, end };
}

/** Inserts markup at the cursor with the browser's own command, so undo steps back over it. */
function insertHtml(html: string) {
  document.execCommand('insertHTML', false, html);
  // The browser can leave the cursor inside the last chip, where nothing can be typed: it goes after it.
  const at = document.getSelection()?.anchorNode;
  const inside = (at instanceof Element ? at : at?.parentElement)?.closest(`[${MENTION_ATTR}]`);
  if (!inside) return;
  const after = document.createRange();
  after.setStartAfter(inside);
  after.collapse(true);
  placeCaret(after);
}

/** The collapsed cursor when it is in `node`; null for a selection or a cursor elsewhere. */
function caretIn(node: HTMLElement): Range | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  return node.contains(range.startContainer) ? range : null;
}

/** Whether no line break, typed or wrapped, lies between the cursor and the box's start (or end). */
function caretOnEdge(node: HTMLElement, edge: 'start' | 'end'): boolean {
  const caret = caretIn(node);
  if (!caret) return false;
  const span = document.createRange();
  if (edge === 'start') {
    span.setStart(node, 0);
    span.setEnd(caret.startContainer, caret.startOffset);
  } else {
    span.setStart(caret.startContainer, caret.startOffset);
    span.setEnd(node, node.childNodes.length);
  }
  // The `<br>` that only holds the cursor at the very end is no line of its own.
  const holder = edge === 'end' && node.lastChild?.nodeName === 'BR' ? 1 : 0;
  if (span.toString().includes('\n') || span.cloneContents().querySelectorAll('br, div, p').length > holder)
    return false;
  const lines = new Set(
    [...span.getClientRects()].filter((rect) => rect.height > 0).map((rect) => Math.round(rect.top)),
  );
  return lines.size <= 1;
}

function placeCaret(range: Range) {
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Scrolls the box so the cursor, which a paste leaves after the pasted text, is in view. */
function revealCaret(node: HTMLElement) {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const caret = selection.getRangeAt(0).cloneRange();
  caret.collapse(false);
  // The cursor at the very end: the last line, whatever the browser's own scroll did.
  if (caret.compareBoundaryPoints(Range.END_TO_END, endOf(node)) >= 0) {
    node.scrollTop = node.scrollHeight;
  } else {
    const at = caret.getClientRects()[0];
    const box = node.getBoundingClientRect();
    // Rects are in window pixels; a scroll is in the console's own, which the display size may zoom.
    if (at && at.bottom > box.bottom) node.scrollTop += consolePx(at.bottom - box.bottom) + 8;
    else if (at && at.top < box.top) node.scrollTop -= consolePx(box.top - at.top) + 8;
  }
  node.scrollIntoView({ block: 'nearest' });
}

function endOf(node: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(node);
  // Before the `<br>` that only holds the cursor.
  if (node.lastChild?.nodeName === 'BR') range.setEndBefore(node.lastChild);
  range.collapse(false);
  return range;
}

/** Where `container`/`offset` sits in the message's text. */
function offsetOf(node: HTMLElement, container: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(node, 0);
  before.setEnd(container, offset);
  // After the `<br>` that only holds the cursor is still the end of the message.
  return Math.min(serialize(before.cloneContents(), true).length, serialize(node).length);
}

/** The point in the box at `target` characters into the message, as `serialize` counts them; a chip is not entered. */
function pointAt(node: HTMLElement, target: number): Range {
  const range = document.createRange();
  let at = 0;
  let last = '';
  const walk = (parent: Node): boolean => {
    const children = [...parent.childNodes];
    for (const [index, child] of children.entries()) {
      if (child.nodeType === Node.TEXT_NODE) {
        const data = child.textContent ?? '';
        if (target <= at + data.length) {
          range.setStart(child, target - at);
          return true;
        }
        at += data.length;
        if (data.length > 0) last = data.at(-1) ?? last;
      } else if (child instanceof HTMLElement && child.hasAttribute(MENTION_ATTR)) {
        if (target <= at) {
          range.setStartBefore(child);
          return true;
        }
        at += (child.getAttribute(MENTION_ATTR) ?? '').length;
        last = 'x';
        if (target <= at) {
          range.setStartAfter(child);
          return true;
        }
      } else if (child.nodeName === 'BR') {
        if (parent === node && index === children.length - 1) continue;
        if (target <= at) {
          range.setStartBefore(child);
          return true;
        }
        at += 1;
        last = '\n';
      } else {
        if ((child.nodeName === 'DIV' || child.nodeName === 'P') && at > 0 && last !== '\n') {
          at += 1;
          last = '\n';
        }
        if (walk(child)) return true;
      }
    }
    return false;
  };
  if (!walk(node)) return endOf(node);
  range.collapse(true);
  return range;
}

/** The text's styled spans, per box, painted as CSS highlights, so the box's own markup stays as typed. */
const painted = new Map<HTMLElement, Map<string, Range[]>>();
/** A message this long is left unstyled: each keystroke would measure it all. */
const PAINT_LIMIT = 30_000;

/** Styles `text`'s Markdown in `node`, or takes the styling off with null. */
function paint(node: HTMLElement, text: string | null): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
  if (text === null || text.length > PAINT_LIMIT) painted.delete(node);
  else {
    const byKind = new Map<string, Range[]>();
    for (const one of decorations(text)) {
      const start = pointAt(node, one.start);
      const end = pointAt(node, one.end);
      const range = document.createRange();
      range.setStart(start.startContainer, start.startOffset);
      range.setEnd(end.startContainer, end.startOffset);
      byKind.set(one.kind, [...(byKind.get(one.kind) ?? []), range]);
    }
    painted.set(node, byKind);
  }
  for (const kind of DECORATION_KINDS) {
    const ranges = [...painted.values()].flatMap((byKind) => byKind.get(kind) ?? []);
    if (ranges.length > 0) CSS.highlights.set(`composer-${kind}`, new Highlight(...ranges));
    else CSS.highlights.delete(`composer-${kind}`);
  }
}
