import {
  DEFAULT_KEYBINDINGS,
  defaultHtmlRenderTheme,
  type HtmlRenderShortcut,
  type HtmlRenderTheme,
  type KeybindingCommand,
  type KeybindingShortcut,
  MODEL_PICKER_JUMP_COMMANDS,
  SESSION_JUMP_COMMANDS,
} from '@ops-console/shared';
import { useMemo } from 'react';
import { useUi } from '../app/ui-store';
import { compileRules, isMacPlatform, matchesShortcut } from '../keybindings/match';
import { useKeybindings } from '../lib/queries';

/** The theme a page or an app reads: the console's light or dark palette, as CSS variables. */
export function useHtmlRenderTheme(): HtmlRenderTheme {
  const appearance = useUi((state) => state.theme);
  return useMemo(() => defaultHtmlRenderTheme(appearance), [appearance]);
}

/**
 * The commands a page's frame may hand back to the console. A page script can report any key it likes, so only
 * commands that change what the reader sees are here, never one that changes a Session.
 */
const PAGE_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set<KeybindingCommand>([
  'sidebar.toggle',
  'rightPanel.toggle',
  'rightPanel.toggleMaximized',
  'sessionPanel.toggle',
  'terminal.toggle',
  'browser.toggle',
  'diff.toggle',
  'session.find',
  'navigation.back',
  'navigation.forward',
  'session.previous',
  'session.next',
  ...SESSION_JUMP_COMMANDS,
  ...MODEL_PICKER_JUMP_COMMANDS,
]);

const resolve = (shortcut: KeybindingShortcut, mac: boolean): HtmlRenderShortcut => ({
  key: shortcut.key,
  metaKey: shortcut.metaKey || (shortcut.modKey && mac),
  ctrlKey: shortcut.ctrlKey || (shortcut.modKey && !mac),
  shiftKey: shortcut.shiftKey,
  altKey: shortcut.altKey,
});

/**
 * The shortcuts a focused page forwards, and the ones it must not: only Cmd or Ctrl chords whose every rule is an
 * allowed command, so a forwarded press never types into the composer.
 */
export function usePageShortcuts(): { shortcuts: HtmlRenderShortcut[]; blocked: HtmlRenderShortcut[] } {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  return useMemo(() => {
    const mac = isMacPlatform();
    const compiled = compileRules(rules);
    const blocked = compiled
      .filter((rule) => !PAGE_SHORTCUT_COMMANDS.has(rule.command))
      .map((rule) => resolve(rule.shortcut, mac));
    const byKey = new Map<string, HtmlRenderShortcut>();
    for (const rule of compiled) {
      const { shortcut } = rule;
      if (!PAGE_SHORTCUT_COMMANDS.has(rule.command) || !(shortcut.metaKey || shortcut.ctrlKey || shortcut.modKey))
        continue;
      const resolved = resolve(shortcut, mac);
      byKey.set(JSON.stringify(resolved), resolved);
    }
    return { shortcuts: [...byKey.values()], blocked };
  }, [rules]);
}

/**
 * Whether a key the page reported is an allowed shortcut. A page can forge key and code pairs, so a pair that matches
 * a blocked rule is refused, and a named key must be the shortcut's own.
 */
export function isPageShortcut(
  key: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  shortcuts: readonly HtmlRenderShortcut[],
  blocked: readonly HtmlRenderShortcut[],
): boolean {
  const mac = isMacPlatform();
  const matches = (shortcut: HtmlRenderShortcut) => matchesShortcut(key, { ...shortcut, modKey: false }, mac);
  const allowed = shortcuts.filter(matches);
  return (
    allowed.length > 0 &&
    !blocked.some(matches) &&
    (key.key.length === 1 || key.key === 'Dead' || allowed.some((shortcut) => shortcut.key === key.key.toLowerCase()))
  );
}
