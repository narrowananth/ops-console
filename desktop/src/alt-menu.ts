/** The parts of Electron's `before-input-event` input the Alt menu reads. */
export type KeyInput = { type: string; key: string; isAutoRepeat?: boolean };

/**
 * Alt pressed alone and let go opens the app's menu on Windows and Linux, whose windows hide the menu bar. Alt with
 * another key, or with the mouse, opens nothing.
 */
export class AltMenu {
  private armed = false;

  /** Answers true when this key event should open the menu. */
  key(input: KeyInput): boolean {
    if (input.type === 'keyDown') {
      if (input.key === 'Alt') {
        if (!input.isAutoRepeat) this.armed = true;
      } else this.armed = false;
      return false;
    }
    if (input.type === 'keyUp' && input.key === 'Alt') {
      const open = this.armed;
      this.armed = false;
      return open;
    }
    return false;
  }

  /** A mouse press or wheel while Alt is down: the release opens nothing. */
  pointer(): void {
    this.armed = false;
  }
}
