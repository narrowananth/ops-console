import type { TextMenuAction, TextMenuFacts } from '@ops-console/shared';

/** The parts of Electron's `context-menu` parameters the text-field menu reads. */
export type ContextMenuParams = {
  x: number;
  y: number;
  isEditable: boolean;
  misspelledWord: string;
  dictionarySuggestions: string[];
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
  linkURL: string;
  selectionText: string;
};

const MAX_SUGGESTIONS = 5;

/**
 * What the page needs to draw the menu of a right click the page left to the app: in a text field always; outside one
 * only on a link or selected text. Null when there is nothing to offer, and no menu opens.
 */
export function textMenuFacts(params: ContextMenuParams): TextMenuFacts | null {
  const link = params.isEditable ? '' : params.linkURL;
  const selection = params.isEditable ? '' : params.selectionText.trim();
  if (!params.isEditable && link === '' && selection === '') return null;
  return {
    x: params.x,
    y: params.y,
    editable: params.isEditable,
    misspelled: params.isEditable ? params.misspelledWord : '',
    suggestions: params.isEditable ? params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS) : [],
    canCut: params.editFlags.canCut,
    canCopy: params.editFlags.canCopy,
    canPaste: params.editFlags.canPaste,
    canSelectAll: params.editFlags.canSelectAll,
    link,
    selection,
  };
}

/** A text-field menu action from the page, checked; null for anything else. */
export function readTextMenuAction(value: unknown): TextMenuAction | null {
  if (typeof value !== 'object' || value === null) return null;
  const { action, word, url } = value as Record<string, unknown>;
  if ((action === 'replace' || action === 'learn') && typeof word === 'string' && word.length <= 200)
    return { action, word };
  if (action === 'copyLink' && typeof url === 'string' && /^(https?|mailto):/i.test(url)) return { action, url };
  if (action === 'cut' || action === 'copy' || action === 'paste' || action === 'selectAll') return { action };
  return null;
}

/** Where an action runs: the window's own page, its session's dictionary, the clipboard. */
export type TextMenuTarget = {
  replaceMisspelling: (word: string) => void;
  learn: (word: string) => void;
  cut: () => void;
  copy: () => void;
  paste: () => void;
  selectAll: () => void;
  writeClipboard: (text: string) => void;
};

export function runTextMenuAction(target: TextMenuTarget, chosen: TextMenuAction): void {
  switch (chosen.action) {
    case 'replace':
      target.replaceMisspelling(chosen.word);
      return;
    case 'learn':
      target.learn(chosen.word);
      return;
    case 'copyLink':
      target.writeClipboard(chosen.url);
      return;
    default:
      target[chosen.action]();
  }
}

const MAX_SPELL_LANGUAGES = 3;

/**
 * The spell checker's languages outside macOS: the console's language first, then the OS's preferred ones, each that
 * has a dictionary (`en` takes `en-US`, `pt-BR` itself), three at most. Empty keeps Chromium's own choice.
 */
export function spellLanguages(
  ui: string | null,
  preferred: readonly string[],
  available: readonly string[],
): string[] {
  const chosen: string[] = [];
  const pick = (tag: string) => {
    const wanted = tag.replace('_', '-').toLowerCase();
    const exact = available.find((one) => one.toLowerCase() === wanted);
    const base = wanted.split('-')[0];
    const match =
      exact ??
      available.find((one) => one.toLowerCase() === `${base}-${base}`) ??
      available.find((one) => one.toLowerCase() === 'en-us' && base === 'en') ??
      available.find((one) => one.toLowerCase().split('-')[0] === base);
    if (match && !chosen.includes(match)) chosen.push(match);
  };
  for (const tag of [...(ui ? [ui] : []), ...preferred]) {
    if (chosen.length >= MAX_SPELL_LANGUAGES) break;
    pick(tag);
  }
  return chosen;
}
