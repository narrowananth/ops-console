import { contextBridge, ipcRenderer } from 'electron';
import { OPEN_CHANNEL, READY_CHANNEL, RETRY_CHANNEL, SIGN_IN_CHANNEL } from './channels';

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
});
