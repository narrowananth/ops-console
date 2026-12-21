import { contextBridge, ipcRenderer } from 'electron';
import {
  OPEN_CHANNEL,
  QUIT_HINT_CHANNEL,
  QUIT_MODE_GET_CHANNEL,
  QUIT_MODE_SET_CHANNEL,
  READY_CHANNEL,
  RETRY_CHANNEL,
  SIGN_IN_CHANNEL,
} from './channels';
import { showQuitHint } from './quit-hint';

/**
 * `window.opsConsoleDesktop`, the one thing a console page in the desktop app has that a browser tab lacks. The page
 * never sees Node or Electron.
 */
contextBridge.exposeInMainWorld('opsConsoleDesktop', {
  onOpen(listener: (path: string) => void): () => void {
    const handler = (_event: unknown, path: unknown) => {
      if (typeof path === 'string') listener(path);
    };
    ipcRenderer.on(OPEN_CHANNEL, handler);
    ipcRenderer.send(READY_CHANNEL, true);
    return () => {
      ipcRenderer.removeListener(OPEN_CHANNEL, handler);
      ipcRenderer.send(READY_CHANNEL, false);
    };
  },
  signIn(): void {
    ipcRenderer.send(SIGN_IN_CHANNEL);
  },
  retry(): void {
    ipcRenderer.send(RETRY_CHANNEL);
  },
  /** Settings › General › Confirmations › Quit shortcut: `hold`, `double-press` or `direct`. */
  getQuitShortcut(): Promise<string> {
    return ipcRenderer.invoke(QUIT_MODE_GET_CHANNEL);
  },
  setQuitShortcut(mode: string): Promise<string> {
    return ipcRenderer.invoke(QUIT_MODE_SET_CHANNEL, mode);
  },
});

// The hint is drawn here, so every page of the app has it, the Session pop-outs included.
ipcRenderer.on(QUIT_HINT_CHANNEL, (_event, hint: unknown) => {
  if (typeof hint !== 'object' || hint === null || !('state' in hint)) return;
  if (hint.state === 'up') showQuitHint(document, { state: 'up' });
  else if (hint.state === 'down' && 'mode' in hint && (hint.mode === 'hold' || hint.mode === 'double-press'))
    showQuitHint(document, { state: 'down', mode: hint.mode });
});
