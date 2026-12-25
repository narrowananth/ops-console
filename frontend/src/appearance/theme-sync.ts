import { STANDARD_THEME_ID, type ThemeDefaults } from '@ops-console/shared';
import { useEffect } from 'react';
import { type ThemeChoice, useUi } from '../app/ui-store';
import { useThemesState } from '../lib/themes-queries';
import { useNotificationToasts } from '../notifications/toasts';
import { findTheme, putThemeOn, savePicks, setPublishedThemes, type ThemePicks, useThemes } from './themes';

const SEEN_KEY = 'ops-console-environment-theme-seen';

type Seen = { theme_set_at: string; appearance_set_at: string };

function readSeen(): Seen {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null');
    if (typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>;
      return {
        theme_set_at: typeof record.theme_set_at === 'string' ? record.theme_set_at : '',
        appearance_set_at: typeof record.appearance_set_at === 'string' ? record.appearance_set_at : '',
      };
    }
  } catch {
    // Unreadable: as if nothing was applied.
  }
  return { theme_set_at: '', appearance_set_at: '' };
}

/**
 * The Environment theme and mode, set from the CLI, an agent or Settings, go on once per set: a browser applies a set
 * it has not seen, then keeps the operator's own later choice.
 */
function applyEnvironment(defaults: ThemeDefaults): void {
  const seen = readSeen();
  const next = { ...seen };
  const before = { picks: useThemes.getState().picks, choice: useUi.getState().themeChoice };
  const newTheme = defaults.theme_set_at !== '' && defaults.theme_set_at !== seen.theme_set_at;
  if (newTheme) {
    putThemeOn(defaults.theme || STANDARD_THEME_ID);
    next.theme_set_at = defaults.theme_set_at;
  }
  if (defaults.appearance_set_at && defaults.appearance_set_at !== seen.appearance_set_at) {
    if (defaults.appearance) useUi.getState().setThemeChoice(defaults.appearance);
    next.appearance_set_at = defaults.appearance_set_at;
  }
  if (next.theme_set_at !== seen.theme_set_at || next.appearance_set_at !== seen.appearance_set_at) {
    localStorage.setItem(SEEN_KEY, JSON.stringify(next));
    if (defaults.set_by_agent) sayAgentChanged(newTheme ? defaults.theme || STANDARD_THEME_ID : null, before);
  }
}

/** The notice of a set that came from an agent, with a button that puts back what this browser drew `before` it. */
function sayAgentChanged(id: string | null, before: { picks: ThemePicks; choice: ThemeChoice }): void {
  const theme = id === null ? undefined : findTheme(id);
  // The theme already on was published again: its earlier file is gone, so the standard theme is the way out.
  const replaced = id !== null && id !== STANDARD_THEME_ID && Object.values(before.picks).includes(id);
  const toasts = useNotificationToasts.getState();
  const toast = toasts.add({
    sessionId: null,
    tone: 'warning',
    title: 'An agent changed the theme',
    description: id === null ? 'Light or dark mode' : `${theme?.label ?? id}${theme?.css ? ', with Custom CSS' : ''}`,
    action: {
      label: replaced ? 'Use standard theme' : 'Undo',
      run: () => {
        if (replaced) putThemeOn(STANDARD_THEME_ID);
        else savePicks(before.picks);
        useUi.getState().setThemeChoice(before.choice);
        toasts.close(toast);
      },
    },
  });
}

/** Keeps the machine's Published themes and Environment theme in this browser. Mounted once, in the shell. */
export function useThemeSync(): void {
  const state = useThemesState();
  useEffect(() => {
    if (!state.data) return;
    setPublishedThemes(state.data.themes);
    applyEnvironment(state.data.defaults);
  }, [state.data]);
}
