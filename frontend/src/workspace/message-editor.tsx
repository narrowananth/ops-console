import { fileToken } from '@ops-console/shared';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { consolePx } from '../app/ui-store';
import { isMacPlatform } from '../keybindings/match';
import { filesIn } from './attachments';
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
  },
  handle,
) {
  const root = useRef<HTMLDivElement>(null);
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

  const report = useCallback(() => {
    const node = root.current;
    if (!node) return;
    const selection = document.getSelection();
    if (selection && selection.rangeCount > 0 && node.contains(selection.anchorNode)) {
      lastCaret.current = selection.getRangeAt(0).cloneRange();
    }
    const found = tokenAtCaret(node);
    const key = found?.token.key ?? null;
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
    report();
  }, [report]);

  // The value changed from outside (sent, restored, taken back): draw it again.
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || value === emitted.current || value === serialize(node)) return;
    draw(node, value, true, namesRef.current);
    emitted.current = value;
    if (document.activeElement === node) placeCaret(endOf(node));
  }, [value]);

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
        insertChips(node, text, namesRef.current);
        emit();
      },
    }),
    [emit],
  );

  return (
    <div className="relative">
      {value === '' && (
        <span
          aria-hidden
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
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        onMouseDown={(event) => {
          // The × keeps the cursor where it was.
          if (event.target instanceof Element && event.target.closest(`[${REMOVE_ATTR}]`)) event.preventDefault();
        }}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target.closest(`[${MENTION_ATTR}]`) : null;
          const name = attachedName(target?.getAttribute(MENTION_ATTR) ?? '');
          if (name === null) return;
          if (event.target instanceof Element && event.target.closest(`[${REMOVE_ATTR}]`)) onRemoveFile?.(name);
          else onOpenFile?.(name);
        }}
        onCopy={(event) => copy(event, false, onCopyText)}
        onCut={(event) => copy(event, true, onCopyText)}
        onPaste={(event) => {
          event.preventDefault();
          const files = filesIn(event.clipboardData);
          // A pasted screenshot or copied file attaches; pasted text comes in as plain text.
          if (files.length > 0) {
            onPasteFiles(files);
            return;
          }
          const text = event.clipboardData.getData('text/plain');
          if (text && onPasteMessage?.(text)) return;
          const own = event.clipboardData.getData(CLIPBOARD_TYPE);
          if (own) {
            insertChips(event.currentTarget, own, namesRef.current);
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
          document.execCommand('insertText', false, text);
          revealCaret(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (isPasteAsText(event.nativeEvent, isMacPlatform())) inlineUntil.current = Date.now() + 1000;
          if (onKey?.(event.nativeEvent)) {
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
          // Enter with Cmd, Ctrl or Alt is a keybinding (send the other way, send and go on, send the queue's
          // oldest): the page's dispatcher runs it.
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          if (event.shiftKey) document.execCommand('insertLineBreak');
          else onSubmit();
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

/** The message as text: each chip as its mention, each line break as `\n`. A last `<br>` only holds the cursor. */
function serialize(node: Node): string {
  let out = '';
  const walk = (parent: Node) => {
    parent.childNodes.forEach((child, index) => {
      if (child.nodeType === Node.TEXT_NODE) out += (child.textContent ?? '').replace(/\u00a0/g, ' ');
      else if (child instanceof HTMLElement && child.hasAttribute(MENTION_ATTR))
        out += child.getAttribute(MENTION_ATTR) ?? '';
      else if (child.nodeName === 'BR') {
        if (!(parent === node && index === parent.childNodes.length - 1)) out += '\n';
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
function draw(node: HTMLElement, value: string, anchorCursor = false, names?: KnownNames) {
  node.replaceChildren();
  let at = 0;
  const text = (piece: string) => {
    piece.split('\n').forEach((line, index) => {
      if (index > 0) node.append(document.createElement('br'));
      if (line) node.append(document.createTextNode(line));
    });
  };
  for (const { raw, start, end } of chipsIn(value, names)) {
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
