import type { Attachment } from '@ops-console/shared';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { attachmentAddress } from '../components/ui/attachment-viewer';
import { BookmarkIcon } from '../components/ui/icons';
import { apiBlob } from '../lib/api';
import { randomId } from '../lib/random-id';
import { ago } from '../monitor/scan-scope';
import type { Cite } from './cites';
import type { MessageDraft } from './message-box';
import type { MessageEditorHandle } from './message-editor';
import {
  MAX_STASH_ENTRIES,
  type StashEntry,
  stashEntry,
  stashSnippet,
  takeEntry,
  usePromptStash,
} from './prompt-stash';

/** A message the composer shows under the box until the next send, stash or restore. */
export type ComposerNote = { text: string; tone: 'info' | 'warning' };

/**
 * The prompt stash of one composer, t3code's `useComposerStash`: `mod+s` sets the draft aside with its files and
 * picked elements, and in an empty box brings the only entry back or opens the menu. Files and picked elements live in
 * the Session's folder, so an entry holding any restores only in that Session.
 */
export function useComposerStash({
  sessionId,
  draft,
  cites,
  editor,
  onNote,
  moveQueued,
}: {
  sessionId: string;
  draft: MessageDraft;
  /** The Session's cited passages, which go into the stash with the draft; null while a queued message is edited. */
  cites: { list: Cite[]; set: (next: Cite[]) => void; add: (more: Cite[]) => void } | null;
  editor: RefObject<MessageEditorHandle>;
  onNote: (note: ComposerNote | null) => void;
  /** While a queued message is edited: takes it out of the queue once its edit is in the stash; false when refused. */
  moveQueued: (() => Promise<boolean>) | null;
}) {
  const entries = usePromptStash();
  const [open, setOpen] = useState(false);
  // Each stash bumps it, and the badge's count plays its pulse again.
  const [pulse, setPulse] = useState(0);
  const busy = useRef(false);

  const stash = async () => {
    if (busy.current) return;
    const names = draft.attachments.items.map((item) => item.name);
    const text = draft.text.trimEnd();
    const cited = cites?.list ?? [];
    const empty =
      text.trim() === '' &&
      names.length === 0 &&
      draft.elements.picks.length === 0 &&
      draft.carried.length === 0 &&
      cited.length === 0;
    if (empty) {
      const only = entries.length === 1 ? entries[0] : undefined;
      if (only) await restore(only);
      else setOpen((now) => !now);
      return;
    }
    if (draft.attachments.items.some((item) => item.error !== null)) {
      onNote({ text: 'Retry or remove failed file uploads before stashing this prompt.', tone: 'warning' });
      return;
    }
    if (draft.attachments.uploading(names)) {
      onNote({ text: 'Wait for file uploads before stashing this prompt.', tone: 'warning' });
      return;
    }
    const files = draft.attachments.saved(names);
    const picks = draft.elements.picks;
    const id = randomId();
    const result = stashEntry({
      id,
      created_at: new Date().toISOString(),
      session_id: files.length > 0 || picks.length > 0 ? sessionId : null,
      text,
      skills: draft.skills,
      carried: draft.carried,
      files,
      picks,
      cites: cited,
    });
    // A full stash or a refused write kept nothing: the box stays as it is.
    if (result.full) {
      onNote({
        text: `Stash is full. The stash holds ${MAX_STASH_ENTRIES} prompts. Restore or delete one to make room; the composer was left as it was.`,
        tone: 'warning',
      });
      return;
    }
    if (!result.written) {
      onNote({
        text: 'Could not stash this prompt. Browser storage refused the write, so the composer was left as it was. Free up site data and try again.',
        tone: 'warning',
      });
      return;
    }
    if (moveQueued) {
      busy.current = true;
      const moved = await moveQueued().finally(() => {
        busy.current = false;
      });
      if (!moved) {
        takeEntry(id);
        onNote({
          text: 'Could not move the queued message to the stash. The message is still queued.',
          tone: 'warning',
        });
        return;
      }
    } else {
      draft.attachments.remove(names);
      draft.elements.drop(picks.map((pick) => pick.id));
      draft.setText('');
      draft.setSkills([]);
      draft.setCarried([]);
      cites?.set([]);
    }
    onNote(
      result.durable
        ? null
        : {
            text: 'Stashed prompt will not survive a reload: browser storage is unavailable, so the stash is kept in memory for this page only.',
            tone: 'warning',
          },
    );
    setPulse((now) => now + 1);
  };

  const restore = async (entry: StashEntry) => {
    if (entry.session_id !== null && entry.session_id !== sessionId) {
      onNote({
        text: 'Stashed files belong to another Session. Restore this prompt in the Session that received its files.',
        tone: 'warning',
      });
      return;
    }
    setOpen(false);
    // Checked before the entry leaves the stash: a tab closed meanwhile still finds it there.
    const found = await Promise.all(
      entry.files.map((file) =>
        apiBlob(attachmentAddress(file.path)).then(
          () => true,
          () => false,
        ),
      ),
    );
    const kept: Attachment[] = entry.files.filter((_, index) => found[index]);
    const missing = entry.files.filter((_, index) => !found[index]).map((file) => file.name);
    const { entry: taken, durable } = takeEntry(entry.id);
    if (!taken) return;
    // Read at the write: what was typed while the files were checked stays.
    if (taken.text !== '')
      draft.setText((now) => (now.trim() === '' ? taken.text : `${now.trimEnd()}\n\n${taken.text}`));
    draft.setSkills((now) => [
      ...now.filter((one) => !taken.skills.some((skill) => skill.name === one.name)),
      ...taken.skills,
    ]);
    draft.setCarried((now) => [
      ...now,
      ...taken.carried.filter((one) => !now.some((other) => other.block === one.block)),
    ]);
    if (taken.cites.length > 0) cites?.add(taken.cites);
    draft.attachments.restore(kept);
    const keptNames = new Set(kept.map((file) => file.name));
    draft.elements.restore(taken.picks.filter((pick) => pick.crop === null || keptNames.has(pick.crop)));
    const notes = [
      ...(missing.length > 0
        ? [`Some attachments were not restored: ${missing.join(', ')} is no longer in the Session's folder.`]
        : []),
      ...(durable ? [] : ['Restored prompt may reappear in the stash: browser storage refused the change.']),
    ];
    onNote(notes.length > 0 ? { text: notes.join(' '), tone: 'warning' } : null);
    requestAnimationFrame(() => editor.current?.focusEnd());
  };

  const remove = (entry: StashEntry) => {
    const { durable } = takeEntry(entry.id);
    if (!entries.some((one) => one.id !== entry.id)) setOpen(false);
    if (!durable)
      onNote({
        text: 'Stash entry may come back: browser storage refused the delete, so this prompt could reappear after a reload.',
        tone: 'warning',
      });
  };

  return { entries, open, setOpen, pulse, stash, restore, remove };
}

/** The badge on the composer's shoulder: Stash and the count, which opens the menu. Nothing shows while empty. */
export function StashBadge({
  count,
  open,
  pulse,
  onToggle,
}: {
  count: number;
  open: boolean;
  pulse: number;
  onToggle: () => void;
}) {
  if (count === 0) return null;
  return (
    <button
      type="button"
      data-prompt-stash-badge
      aria-label={`Stashed prompts: ${count}. Open stash.`}
      aria-expanded={open}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onToggle}
      className={`ml-auto flex cursor-pointer items-center gap-1.5 rounded-t-xl border border-b-0 border-divider bg-card px-3 py-1 text-xs ${
        open ? 'text-text' : 'text-neutral-700 hover:text-text'
      }`}
    >
      <BookmarkIcon />
      Stash
      {/* A new key per stash plays the pulse again. */}
      <span key={pulse} className={`tabular-nums ${pulse > 0 ? 'animate-rise-in' : ''}`}>
        {count}
      </span>
    </button>
  );
}

/**
 * The stash menu over the box: each prompt's first line, its files and how long ago, newest first. Up and Down move the
 * highlight, Enter restores, mod+Backspace deletes and Escape closes, while the focus is in the box or the menu.
 */
export function StashMenu({
  entries,
  shortcut,
  composer,
  onRestore,
  onDelete,
  onClose,
}: {
  entries: StashEntry[];
  shortcut: string | null;
  /** The composer, whose text box keeps the keys too. */
  composer: RefObject<HTMLElement>;
  onRestore: (entry: StashEntry) => void;
  onDelete: (entry: StashEntry) => void;
  onClose: () => void;
}) {
  const [highlighted, setHighlighted] = useState<string | null>(entries[0]?.id ?? null);
  const current = entries.find((entry) => entry.id === highlighted) ?? entries[0];
  const menu = useRef<HTMLDivElement>(null);
  const latest = useRef({ entries, current, onRestore, onDelete, onClose });
  latest.current = { entries, current, onRestore, onDelete, onClose };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const { entries: list, current: on, onRestore: restore, onDelete: remove, onClose: close } = latest.current;
      const target = event.target instanceof Element ? event.target : null;
      const inside =
        target === document.body ||
        Boolean(target?.closest('[data-prompt-stash-badge]')) ||
        Boolean(menu.current?.contains(target)) ||
        Boolean(composer.current?.querySelector('[role="textbox"]')?.contains(target));
      if (!inside) return;
      const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
      const take = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (event.key === 'Escape') {
        take();
        close();
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && plain && list.length > 0) {
        take();
        const at = list.findIndex((entry) => entry.id === on?.id);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = list[(Math.max(at, step === 1 ? -1 : 0) + step + list.length) % list.length];
        setHighlighted(next?.id ?? null);
        menu.current?.querySelector(`[data-stash-entry="${next?.id}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter' && plain && on) {
        take();
        if (!event.repeat) restore(on);
      } else if (event.key === 'Backspace' && (event.metaKey || event.ctrlKey) && on) {
        take();
        if (!event.repeat) remove(on);
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (menu.current?.contains(target) || target?.closest('[data-prompt-stash-badge]')) return;
      latest.current.onClose();
    };
    // Capture: the open menu takes the arrows and Enter before the box and the keybindings do.
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [composer]);

  return (
    <div
      ref={menu}
      role="dialog"
      aria-label="Stash"
      className="mx-3 mt-3 flex max-h-64 flex-col overflow-hidden rounded-xl border border-line bg-popover text-[13px]"
    >
      <button
        type="button"
        aria-label="Close stash"
        aria-expanded
        onPointerDown={(event) => event.preventDefault()}
        onClick={onClose}
        className="flex cursor-pointer items-center gap-2 border-0 border-b border-line bg-transparent px-3 py-1.5 text-left text-neutral-700"
      >
        <BookmarkIcon />
        <span className="flex-1">Stash</span>
        <span className="tabular-nums">{entries.length}</span>
      </button>
      <ul aria-label="Stashed prompts" className="m-0 list-none overflow-y-auto p-1">
        {entries.length === 0 ? (
          <li className="px-2 py-1.5 text-neutral-700">
            Nothing stashed yet.{shortcut && ` Press ${shortcut} with a prompt in the composer to stash it.`}
          </li>
        ) : (
          entries.map((entry) => {
            const snippet = stashSnippet(entry);
            const on = entry.id === current?.id;
            return (
              <li
                key={entry.id}
                data-stash-entry={entry.id}
                data-highlighted={on || undefined}
                onMouseMove={() => setHighlighted(entry.id)}
                className={`flex items-center gap-2 rounded-md px-2 py-1 ${on ? 'bg-neutral-200' : ''}`}
              >
                <button
                  type="button"
                  aria-label={`Restore stashed prompt: ${snippet}`}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => onRestore(entry)}
                  className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-text"
                >
                  {snippet}
                </button>
                {entry.files.length > 0 && (
                  <span
                    className="flex-none text-xs text-neutral-700"
                    title={entry.files.map((file) => file.name).join(', ')}
                  >
                    {entry.files.length} {entry.files.length === 1 ? 'file' : 'files'}
                  </span>
                )}
                <time dateTime={entry.created_at} className="flex-none text-xs text-neutral-700 tabular-nums">
                  {ago(entry.created_at)}
                </time>
                <button
                  type="button"
                  aria-label="Delete stashed prompt"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => onDelete(entry)}
                  className="flex-none cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text"
                >
                  ×
                </button>
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
}
