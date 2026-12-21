/** How long the Hold hint stays once the keys come up, as t3code's `QuitHoldOverlay`. */
export const HOLD_HINT_LINGER_MS = 1200;

const HINT_ID = 'ops-console-quit-hint';

type Hint = { state: 'down'; mode: 'hold' | 'double-press' } | { state: 'up' };

let pressedMode: 'hold' | 'double-press' = 'hold';
let hideTimer: ReturnType<typeof setTimeout> | undefined;

/** What the hint says: how to finish quitting with the keys the operator is pressing. */
export function quitHintText(mode: 'hold' | 'double-press', mac: boolean): string {
  const shortcut = mac ? '⌘Q' : 'Ctrl+Q';
  return mode === 'hold' ? `Hold ${shortcut} to quit` : `Press ${shortcut} again to quit`;
}

/**
 * Shows or hides the pill over the page while the quit keys are down. A Double press hint goes as soon as its time is
 * up; a Hold hint lingers a moment after the keys come up, so a short press can still be read.
 */
export function showQuitHint(doc: Document, hint: Hint, mac = /mac/i.test(navigator.platform)): void {
  clearTimeout(hideTimer);
  const hide = () => doc.getElementById(HINT_ID)?.remove();
  if (hint.state === 'up') {
    if (pressedMode === 'double-press') hide();
    else hideTimer = setTimeout(hide, HOLD_HINT_LINGER_MS);
    return;
  }
  pressedMode = hint.mode;
  let pill = doc.getElementById(HINT_ID);
  if (!pill) {
    pill = doc.createElement('div');
    pill.id = HINT_ID;
    pill.setAttribute('role', 'status');
    Object.assign(pill.style, {
      position: 'fixed',
      left: '50%',
      top: '22%',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      pointerEvents: 'none',
      padding: '16px 32px',
      borderRadius: '9999px',
      background: 'rgba(20, 20, 20, 0.95)',
      color: '#fff',
      font: '700 24px system-ui, sans-serif',
      boxShadow: '0 10px 30px rgba(0, 0, 0, 0.3)',
    });
    doc.body.append(pill);
  }
  pill.textContent = quitHintText(hint.mode, mac);
}
