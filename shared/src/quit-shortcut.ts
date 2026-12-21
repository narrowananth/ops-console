import { z } from 'zod';

/**
 * What Cmd+Q (macOS) or Ctrl+Q (Windows and Linux) does in the desktop app, as t3code's `confirmQuit`: Hold quits once
 * the keys are held for {@link QUIT_HOLD_MS}; Double press on a second press within {@link QUIT_DOUBLE_PRESS_MS}; Direct
 * at once. Quit in the app's menu always quits at once.
 */
export enum QuitShortcutMode {
  Hold = 'hold',
  DoublePress = 'double-press',
  Direct = 'direct',
}

export const DEFAULT_QUIT_SHORTCUT_MODE = QuitShortcutMode.Hold;
export const quitShortcutModeSchema = z.enum(QuitShortcutMode);

/** How long Hold wants the keys down. */
export const QUIT_HOLD_MS = 1200;
/** How close two presses must be to quit. */
export const QUIT_DOUBLE_PRESS_MS = 500;

/** What the app tells the page as the quit keys go down and up, for its hint. */
export type QuitShortcutHint =
  | { state: 'down'; mode: Exclude<QuitShortcutMode, QuitShortcutMode.Direct> }
  | { state: 'up' };
