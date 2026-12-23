import { DEFAULT_KEYBINDINGS, evaluateWhen, type KeybindingCommand } from '@ops-console/shared';
import { useSyncExternalStore } from 'react';
import { useKeybindings } from '../lib/queries';
import { readContext } from './commands';
import { compileRules, formatShortcut, isMacPlatform } from './match';

/** How long the shortcut modifier is held alone before the hints show. */
export const HINT_DELAY_MS = 300;

let held = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const set = (next: boolean) => {
  if (held === next) return;
  held = next;
  for (const listener of listeners) listener();
};

const cancel = () => {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  set(false);
};

/** The modifier the shortcuts name as `mod`: Cmd on macOS, Ctrl elsewhere. */
const modKey = () => (isMacPlatform() ? 'Meta' : 'Control');

const onDown = (event: KeyboardEvent) => {
  if (event.key !== modKey() || event.repeat) {
    // Another key ends the hints: the operator is pressing a shortcut, not reading them.
    if (event.key !== modKey()) cancel();
    return;
  }
  if (event.shiftKey || event.altKey) return;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    set(true);
  }, HINT_DELAY_MS);
};

const onUp = (event: KeyboardEvent) => {
  if (event.key === modKey()) cancel();
};

const subscribe = (listener: () => void) => {
  if (listeners.size === 0) {
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', cancel);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('keydown', onDown, true);
    window.removeEventListener('keyup', onUp, true);
    window.removeEventListener('blur', cancel);
    cancel();
  };
};

/** True while the shortcut modifier has been held alone for 300 ms (docs/specs/settings-and-appearance.md). */
export function useModifierHeld(): boolean {
  return useSyncExternalStore(subscribe, () => held);
}

/**
 * The shortcut each command answers to here and now: the newest rule for it whose `when` holds as the page stands, so a
 * jump that only the desktop app passes on shows nothing in a browser. Null for a command with none.
 */
export function useActiveShortcuts(
  commands: readonly KeybindingCommand[],
  enabled: boolean,
  /** Conditions to take as holding, such as `composerFocus` for the composer's own hint. */
  assume: Readonly<Record<string, boolean>> = {},
): (string | null)[] {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  if (!enabled) return commands.map(() => null);
  const context = { ...readContext(), editableFocus: false, terminalFocus: false, ...assume };
  const compiled = compileRules(rules);
  return commands.map((command) => {
    const rule = compiled.findLast((one) => one.command === command && evaluateWhen(one.whenAst, context));
    return rule ? formatShortcut(rule.shortcut) : null;
  });
}
