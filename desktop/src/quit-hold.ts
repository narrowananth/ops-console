import { QUIT_DOUBLE_PRESS_MS, QUIT_HOLD_MS, type QuitShortcutHint, QuitShortcutMode } from '@ops-console/shared';

/**
 * Key repeats prove the hold: macOS drops a letter's key-up while Command is down, so a timer on the release would quit
 * anyway. Once held, the quit waits for Q's key-up or this quiet spell, so trailing repeats never reach the next app.
 */
const RELEASE_GRACE_MS = 600;
/** A slow repeat rate can outlast the grace: wait two of its beats instead. */
const REPEAT_CADENCE_MULTIPLIER = 2;

/** The parts of Electron's `before-input-event` input this reads. */
export type QuitKeyInput = {
  type: string;
  key: string;
  code: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  isAutoRepeat: boolean;
};

export type QuitShortcutOptions = {
  platform: NodeJS.Platform;
  /** The Quit shortcut setting, read at each first press. */
  getMode: () => Promise<QuitShortcutMode>;
  /** Tells the page to show or hide its hint. */
  notify: (hint: QuitShortcutHint) => void;
  /** Hides the windows once a hold quits, while the keys are still down. */
  concealWindow: () => void;
  quit: () => void;
  now?: () => number;
};

/**
 * The Q key: a letter typed as `q`, or a letter of another alphabet on Q's place, as the menu's Quit accelerator reads
 * it. Punctuation on that place (Dvorak's `'`) is not.
 */
function isQ(input: QuitKeyInput): boolean {
  if (!/^\p{L}$/u.test(input.key)) return false;
  const typed = input.key.toLowerCase();
  return typed === 'q' || (!/^[a-z0-9]$/.test(typed) && input.code === 'KeyQ');
}

/**
 * The window's `before-input-event` handler for the quit keys, after t3code's `makeQuitShortcutHandler`
 * (`apps/desktop/src/window/QuitHold.ts`). Taking the press also keeps it from the menu's Quit accelerator.
 */
export function makeQuitShortcutHandler(
  options: QuitShortcutOptions,
): (event: { preventDefault: () => void }, input: QuitKeyInput) => void {
  const now = options.now ?? (() => performance.now());
  const modifierKey = options.platform === 'darwin' ? 'meta' : 'control';
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let holding = false;
  let mode: QuitShortcutMode | undefined;
  let notified = false;
  let armed = false;
  let quitOnRelease = false;
  let heldSince = 0;
  let lastPressAt: number | undefined;
  let lastRepeatAt = 0;
  let repeatCadenceMs = 0;
  // A release must not cancel a setting still being read; only a newer or cancelled press does.
  let generation = 0;

  const clearWatchdog = () => {
    if (watchdog !== undefined) clearTimeout(watchdog);
    watchdog = undefined;
  };

  const release = (cancelPendingMode = true, keepDoublePressHint = false) => {
    if (cancelPendingMode) generation += 1;
    if (!holding && !notified) return;
    const keepHint = keepDoublePressHint && mode === QuitShortcutMode.DoublePress && notified;
    holding = false;
    armed = false;
    quitOnRelease = false;
    lastRepeatAt = 0;
    repeatCadenceMs = 0;
    if (keepHint) return;
    mode = undefined;
    clearWatchdog();
    if (notified) {
      notified = false;
      options.notify({ state: 'up' });
    }
  };

  const quitNow = () => {
    release();
    lastPressAt = undefined;
    options.quit();
  };

  const quitAfterQuietPeriod = () => {
    clearWatchdog();
    watchdog = setTimeout(quitNow, Math.max(RELEASE_GRACE_MS, repeatCadenceMs * REPEAT_CADENCE_MULTIPLIER));
  };

  return (event, input) => {
    const key = input.key.toLowerCase();
    const q = isQ(input);
    if (input.type === 'keyUp') {
      if (q) {
        const shouldQuit = quitOnRelease;
        release(false, true);
        if (shouldQuit) options.quit();
      } else if (key === modifierKey) {
        if (quitOnRelease) quitAfterQuietPeriod();
        else release(false, true);
      }
      return;
    }
    if (input.type !== 'keyDown') return;

    const modifierDown = options.platform === 'darwin' ? input.meta : input.control;
    const extraModifierDown = (options.platform === 'darwin' ? input.control : input.meta) || input.alt || input.shift;
    if (input.isAutoRepeat && modifierDown && !extraModifierDown && q) {
      const at = now();
      repeatCadenceMs = at - (lastRepeatAt === 0 ? heldSince : lastRepeatAt);
      lastRepeatAt = at;
    }
    if (quitOnRelease) {
      event.preventDefault();
      if (q) quitAfterQuietPeriod();
      return;
    }

    if (!modifierDown || extraModifierDown || !q) {
      if (key === modifierKey && !extraModifierDown) return;
      // Also after a key-up macOS never sent: any other fresh press ends the hold.
      if (!input.isAutoRepeat) {
        lastPressAt = undefined;
        release();
      }
      return;
    }

    event.preventDefault();

    if (input.isAutoRepeat) {
      if (mode === QuitShortcutMode.Hold && armed && now() - heldSince >= QUIT_HOLD_MS) {
        armed = false;
        quitOnRelease = true;
        options.concealWindow();
        quitAfterQuietPeriod();
      }
      return;
    }

    const pressedAt = now();
    const previousPressAt = lastPressAt;
    const previousMode = mode;
    const isDoublePress = previousPressAt !== undefined && pressedAt - previousPressAt <= QUIT_DOUBLE_PRESS_MS;
    lastPressAt = pressedAt;
    if (holding || notified) release();

    generation += 1;
    if (isDoublePress && previousMode === QuitShortcutMode.DoublePress) {
      quitNow();
      return;
    }

    const pressGeneration = generation;
    holding = true;
    heldSince = pressedAt;
    void options.getMode().then(
      (resolved) => {
        if (generation !== pressGeneration) return;
        if (resolved === QuitShortcutMode.Direct) {
          quitNow();
          return;
        }
        if (resolved === QuitShortcutMode.DoublePress) {
          if (isDoublePress) {
            quitNow();
            return;
          }
          const remainingMs = QUIT_DOUBLE_PRESS_MS - (now() - pressedAt);
          if (remainingMs <= 0) {
            release();
            return;
          }
          mode = resolved;
          notified = true;
          options.notify({ state: 'down', mode: resolved });
          watchdog = setTimeout(release, remainingMs);
          return;
        }
        if (!holding) return;
        mode = resolved;
        notified = true;
        options.notify({ state: 'down', mode: resolved });
        armed = true;
        watchdog = setTimeout(() => {
          watchdog = undefined;
          release();
        }, QUIT_HOLD_MS + RELEASE_GRACE_MS);
      },
      // A setting that cannot be read quits as the menu would.
      () => {
        if (generation !== pressGeneration) return;
        quitNow();
      },
    );
  };
}
