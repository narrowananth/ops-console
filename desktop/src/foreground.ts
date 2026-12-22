/** The parts of a BrowserWindow that bringing it to the front uses. */
export type FrontWindow = {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  moveTop(): void;
  setAlwaysOnTop(flag: boolean): void;
};

/**
 * Brings a window to the front when the operator asked for it from outside the app: a link, a second launch, a
 * SnapShot taken over another app. Windows' focus-stealing rule would only flash the taskbar button; a window that is
 * briefly topmost takes the foreground. macOS activates the app, which `focus` alone leaves behind the app in front.
 */
export function bringToFront(win: FrontWindow, platform: NodeJS.Platform, activateApp: () => void): void {
  if (win.isMinimized()) win.restore();
  win.show();
  if (platform === 'win32') {
    win.setAlwaysOnTop(true);
    win.focus();
    win.moveTop();
    win.setAlwaysOnTop(false);
    return;
  }
  if (platform === 'darwin') activateApp();
  win.focus();
}
