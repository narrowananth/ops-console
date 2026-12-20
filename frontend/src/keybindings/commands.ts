import { DEFAULT_KEYBINDINGS, type KeybindingCommand } from '@ops-console/shared';
import { useEffect, useMemo, useRef } from 'react';
import { useKeybindings } from '../lib/queries';
import { compileRules, formatShortcut, isMacPlatform, resolveCommand } from './match';

/** The conditions a view knows and the page's focus cannot tell. */
type ViewContext = Partial<Record<'turnRunning' | 'rightPanelOpen' | 'terminalOpen', boolean>>;

/** Each command's handlers, newest last: the newest mounted view runs the command. */
const handlers = new Map<KeybindingCommand, (() => void)[]>();
const views: ViewContext[] = [];

/** Runs `run` when the operator presses a shortcut of `command`; pass null where the command does not apply. */
export function useCommand(command: KeybindingCommand, run: (() => void) | null): void {
  const latest = useRef(run);
  latest.current = run;
  const enabled = run !== null;
  useEffect(() => {
    if (!enabled) return;
    const entry = () => latest.current?.();
    const list = handlers.get(command) ?? [];
    list.push(entry);
    handlers.set(command, list);
    return () => {
      const now = handlers.get(command) ?? [];
      now.splice(now.indexOf(entry), 1);
    };
  }, [command, enabled]);
}

/** Tells `when` clauses what this view shows, while it is mounted. */
export function useKeybindingContext(context: ViewContext): void {
  const { turnRunning, rightPanelOpen, terminalOpen } = context;
  useEffect(() => {
    const entry = { turnRunning, rightPanelOpen, terminalOpen };
    views.push(entry);
    return () => {
      views.splice(views.indexOf(entry), 1);
    };
  }, [turnRunning, rightPanelOpen, terminalOpen]);
}

const TEXT_INPUTS = /^(text|search|url|tel|email|password|number|date|datetime-local|month|time|week)$/;

/** Focus is where typing goes: a text field, a text area, a select or editable content. */
export function isEditable(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
    return true;
  return element instanceof HTMLInputElement && TEXT_INPUTS.test(element.type);
}

/** The conditions `when` clauses read, as they are at this press. */
export function readContext(): Record<string, boolean> {
  const active = document.activeElement;
  const composer = active?.closest<HTMLElement>('[data-composer]') ?? null;
  const shown = composer ?? document.querySelector<HTMLElement>('[data-composer]');
  const context: Record<string, boolean> = {
    terminalFocus: Boolean(active?.closest('.xterm')),
    editableFocus: isEditable(active),
    composerFocus: composer !== null,
    composerEmpty: shown?.dataset.empty === 'true',
    isMac: isMacPlatform(),
  };
  for (const view of views) {
    for (const [name, value] of Object.entries(view)) if (value !== undefined) context[name] = value;
  }
  return context;
}

/** Sends each press to the command its shortcut runs, once per page; a press with no handler here goes on as it was. */
export function useKeybindingDispatch(): void {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  const compiled = useMemo(() => compileRules(rules), [rules]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const command = resolveCommand(event, compiled, readContext);
      const run = command ? handlers.get(command)?.at(-1) : undefined;
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compiled]);
}

/** The shortcut a button's tip names for its command: the newest rule for it that is not unassigned; null for none. */
export function useShortcutLabel(command: KeybindingCommand): string | null {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  const rule = rules.findLast((one) => one.command === command && one.when !== 'false');
  const compiled = rule ? compileRules([rule])[0] : undefined;
  return compiled ? formatShortcut(compiled.shortcut) : null;
}
