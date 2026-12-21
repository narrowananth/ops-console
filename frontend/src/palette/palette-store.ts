import type { Session } from '@ops-console/shared';
import { create } from 'zustand';
import type { PaletteMode } from './palette-logic';

/** What a palette opened to: a submenu, or a query already typed. */
export type PaletteIntent =
  | { kind: 'new-session-in' }
  | { kind: 'change-theme' }
  | { kind: 'search'; query: string }
  | { kind: 'forwarded-ports' };

type PaletteState = {
  open: boolean;
  mode: PaletteMode;
  intent: PaletteIntent | null;
  /** Advances each time the palette opens or a new intent replaces the open one, so its view starts fresh. */
  session: number;
  /** The command query a file or content search was opened from, given back by Escape. */
  parentQuery: string | null;
};

const INITIAL: PaletteState = { open: false, mode: 'command', intent: null, session: 0, parentQuery: null };

export const usePalette = create<PaletteState>(() => INITIAL);

/** Where focus was when the palette opened, and the address then: closing gives focus back if neither moved. */
let opener: { element: HTMLElement | null; href: string } | null = null;

function remember(): void {
  if (usePalette.getState().open) return;
  opener = {
    element: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    href: window.location.href,
  };
}

/** Opens the palette on its commands, or at `intent`. */
export function openPalette(intent: PaletteIntent | null = null): void {
  remember();
  usePalette.setState((now) => ({ open: true, mode: 'command', intent, session: now.session + 1, parentQuery: null }));
}

/** The palette's shortcut: opens it on its commands, or closes it when it already shows them. */
export function togglePalette(): void {
  const now = usePalette.getState();
  if (now.open && now.mode === 'command') closePalette();
  else openPalette();
}

/**
 * Go to file and Search the Repo's files: their shortcut opens that search, or closes it when it already shows. From
 * the palette's commands, `parentQuery` is the query Escape gives back.
 */
export function toggleSearch(mode: Exclude<PaletteMode, 'command'>, parentQuery: string | null = null): void {
  const now = usePalette.getState();
  if (now.open && now.mode === mode) {
    closePalette();
    return;
  }
  remember();
  usePalette.setState({
    open: true,
    mode,
    intent: null,
    session: now.open ? now.session : now.session + 1,
    parentQuery,
  });
}

/** Escape in a file or content search goes back to the commands, with the query they were opened from. */
export function backToCommands(): void {
  const now = usePalette.getState();
  usePalette.setState({
    mode: 'command',
    intent: now.parentQuery ? { kind: 'search', query: now.parentQuery } : null,
    session: now.session + 1,
    parentQuery: null,
  });
}

export function closePalette(): void {
  usePalette.setState((now) => ({ ...now, open: false, intent: null, parentQuery: null }));
}

/**
 * Where focus goes once the palette closes: back where it was, unless the command moved to another page, which then
 * owns focus. In a Session the composer is the usual opener, so the operator types on.
 */
export function returnFocus(): void {
  const kept = opener;
  opener = null;
  if (!kept || window.location.href !== kept.href) return;
  const { element } = kept;
  if (element?.isConnected && !element.matches(':disabled')) element.focus();
  else document.querySelector<HTMLElement>('[data-composer] [contenteditable], [data-composer] textarea')?.focus();
}

/** A dialog a palette command opens once the palette has closed: Add to group, or a custom Snooze. */
export type PaletteDialog = { kind: 'group' | 'snooze'; session: Session };

export const usePaletteDialog = create<{ dialog: PaletteDialog | null }>(() => ({ dialog: null }));

export function openPaletteDialog(dialog: PaletteDialog | null): void {
  usePaletteDialog.setState({ dialog });
}

/** The command query typed now, so Go to file and Search the Repo's files opened by a shortcut can give it back. */
let typed = '';
export const setTypedQuery = (query: string) => {
  typed = query;
};
export const typedQuery = () => (usePalette.getState().open && usePalette.getState().mode === 'command' ? typed : null);
