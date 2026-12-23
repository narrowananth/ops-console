import { DEFAULT_KEYBINDINGS, type KeybindingCommand, SESSION_JUMP_COMMANDS } from '@ops-console/shared';
import { useEffect, useMemo, useRef } from 'react';
import { useKeybindings } from '../lib/queries';
import { compileRules, formatShortcut, isMacPlatform, matchingCommands } from './match';

/**
 * Runs a command for a press. Return `false` to pass the press on: to an older handler of the command, then to the next
 * rule the press matches, and in the end to the page, as t3code's dispatcher does.
 */
export type CommandHandler = (event: KeyboardEvent) => boolean | undefined;

/** The conditions a view knows and the page's focus cannot tell. */
type ViewContext = Partial<
  Record<'turnRunning' | 'rightPanelOpen' | 'terminalOpen' | 'previewOpen' | 'sessionUnstarted', boolean>
>;

/** Each command's handlers, newest last: the newest mounted view runs the command first. */
const handlers = new Map<KeybindingCommand, CommandHandler[]>();
const views: ViewContext[] = [];

/** Runs `run` when the operator presses a shortcut of `command`; pass null where the command does not apply. */
export function useCommand(command: KeybindingCommand, run: CommandHandler | (() => void) | null): void {
  const latest = useRef(run);
  latest.current = run;
  const enabled = run !== null;
  useEffect(() => {
    if (!enabled) return;
    const entry: CommandHandler = (event) => {
      const result = latest.current?.(event);
      return result === false ? false : undefined;
    };
    const list = handlers.get(command) ?? [];
    list.push(entry);
    handlers.set(command, list);
    return () => {
      const now = handlers.get(command) ?? [];
      now.splice(now.indexOf(entry), 1);
    };
  }, [command, enabled]);
}

/**
 * Runs a command as its shortcut would, for an action that ends in another command (send, then the next Session):
 * the newest handler that takes it. False when none does.
 */
export function runCommand(command: KeybindingCommand): boolean {
  const list = [...(handlers.get(command) ?? [])];
  const event = new KeyboardEvent('keydown');
  for (let index = list.length - 1; index >= 0; index--) if (list[index]?.(event) !== false) return true;
  return false;
}

/** Whether something on the page runs `command` now: the command palette lists only these. */
export const hasHandler = (command: KeybindingCommand): boolean => (handlers.get(command)?.length ?? 0) > 0;

/** The element of the command palette: while focus is in it, only the commands it answers take a key. */
export const COMMAND_PALETTE_ATTR = 'data-command-palette';
const PALETTE_COMMANDS = new Set<KeybindingCommand>([
  'commandPalette.toggle',
  'filePicker.toggle',
  'projectSearch.toggle',
  ...SESSION_JUMP_COMMANDS,
]);

/** Tells `when` clauses what this view shows, while it is mounted. */
export function useKeybindingContext(context: ViewContext): void {
  const { turnRunning, rightPanelOpen, terminalOpen, previewOpen, sessionUnstarted } = context;
  useEffect(() => {
    const entry = { turnRunning, rightPanelOpen, terminalOpen, previewOpen, sessionUnstarted };
    views.push(entry);
    return () => {
      views.splice(views.indexOf(entry), 1);
    };
  }, [turnRunning, rightPanelOpen, terminalOpen, previewOpen, sessionUnstarted]);
}

const TEXT_INPUTS = /^(text|search|url|tel|email|password|number|date|datetime-local|month|time|week)$/;

/** Focus is where typing goes: a text field, a text area, a select or editable content. */
export function isEditable(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
    return true;
  return element instanceof HTMLInputElement && TEXT_INPUTS.test(element.type);
}

/** The page runs in the desktop app, which hands it keys a browser keeps for its own tabs. */
export const isDesktopApp = () => 'opsConsoleDesktop' in window;

/** The Browser panel's element, where `previewFocus` holds. */
export const PREVIEW_ATTR = 'data-preview';
/** The model picker while it is open, where `modelPickerOpen` holds. */
export const MODEL_PICKER_ATTR = 'data-model-picker';

/** The conditions `when` clauses read, as they are at this press. */
export function readContext(): Record<string, boolean> {
  const active = document.activeElement;
  const composer = active?.closest<HTMLElement>('[data-composer]') ?? null;
  const shown = composer ?? document.querySelector<HTMLElement>('[data-composer]');
  const desktop = isDesktopApp();
  const address = new URL(window.location.href);
  const context: Record<string, boolean> = {
    terminalFocus: Boolean(active?.closest('.xterm')),
    previewFocus: Boolean(active?.closest(`[${PREVIEW_ATTR}]`)),
    editableFocus: isEditable(active),
    composerFocus: composer !== null,
    composerEmpty: shown?.dataset.empty === 'true',
    modelPickerOpen: document.querySelector(`[${MODEL_PICKER_ATTR}]`) !== null,
    usagePageOpen: address.pathname === '/usage',
    settingsPageOpen: address.pathname === '/settings',
    isMac: isMacPlatform(),
    isDesktop: desktop,
    isWeb: !desktop,
  };
  for (const view of views) {
    for (const [name, value] of Object.entries(view)) if (value !== undefined) context[name] = value;
  }
  return context;
}

/** A focused confirmation takes no shortcut: its own buttons answer it (t3code `blockConfirmationShortcut`). */
const inConfirmation = (target: EventTarget | null) =>
  target instanceof Element && target.closest('[role="alertdialog"]') !== null;

/** The rules in force, as the dispatcher compiled them last. */
let compiledRules = compileRules(DEFAULT_KEYBINDINGS);

/**
 * Runs the command a press is a shortcut of, as the page-wide listener does; true when a handler took it, which then
 * prevents the press's default. The Browser panel's page asks this before it sends a key on to the page, so the
 * console's own shortcuts still work while the page has the focus.
 */
export function dispatchPress(event: KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  // The capture field of Settings › Keybindings records the press instead.
  if (event.target instanceof Element && event.target.closest('[data-keybinding-capture]')) return false;
  // In the command palette, the rest of the page is out of reach (t3code makes it inert).
  const inPalette = event.target instanceof Element && event.target.closest(`[${COMMAND_PALETTE_ATTR}]`) !== null;
  const handled = (command: KeybindingCommand) => hasHandler(command) && (!inPalette || PALETTE_COMMANDS.has(command));
  for (const command of matchingCommands(event, compiledRules, readContext, handled)) {
    if (inConfirmation(event.target)) return false;
    const list = [...(handlers.get(command) ?? [])];
    for (let index = list.length - 1; index >= 0; index--) {
      if (list[index]?.(event) === false) continue;
      event.preventDefault();
      return true;
    }
  }
  return false;
}

/** Sends each press to the command its shortcut runs, once per page; a press no handler takes goes on as it was. */
export function useKeybindingDispatch(): void {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  const compiled = useMemo(() => compileRules(rules), [rules]);
  compiledRules = compiled;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) dispatchPress(event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The shortcut a button's tip names for its command: the newest rule for it that is not unassigned; null for none. */
export function useShortcutLabel(command: KeybindingCommand): string | null {
  const rules = useKeybindings().data?.data.rules ?? DEFAULT_KEYBINDINGS;
  const rule = rules.findLast((one) => one.command === command && one.when !== 'false');
  const compiled = rule ? compileRules([rule])[0] : undefined;
  return compiled ? formatShortcut(compiled.shortcut) : null;
}
