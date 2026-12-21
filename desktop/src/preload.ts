import { contextBridge, ipcRenderer } from 'electron';
import {
  CLI_CHANNEL,
  FRONTEND_CHANNEL,
  OPEN_CHANNEL,
  READY_CHANNEL,
  RESTART_DAEMON_CHANNEL,
  RETRY_CHANNEL,
  REVEAL_CHANNEL,
  SIGN_IN_CHANNEL,
  UPDATES_CHANNEL,
  UPDATES_STATE_CHANNEL,
  WEB_LINK_CHANNEL,
  WEB_LINK_READY_CHANNEL,
} from './channels';

/** Listens on `channel` for string payloads; returns the way to stop. */
function listen<T>(channel: string, accept: (value: unknown) => value is T, listener: (value: T) => void) {
  const handler = (_event: unknown, value: unknown) => {
    if (accept(value)) listener(value);
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * `window.opsConsoleDesktop`, the one thing a console page in the Desktop app has that a browser tab lacks. The page
 * never sees Node or Electron; the main process takes the calls only from the main window's own page.
 */
contextBridge.exposeInMainWorld('opsConsoleDesktop', {
  onOpen(listener: (path: string) => void): () => void {
    const stop = listen(OPEN_CHANNEL, isString, listener);
    ipcRenderer.send(READY_CHANNEL, true);
    return () => {
      stop();
      ipcRenderer.send(READY_CHANNEL, false);
    };
  },
  signIn(): void {
    ipcRenderer.send(SIGN_IN_CHANNEL);
  },
  retry(): void {
    ipcRenderer.send(RETRY_CHANNEL);
  },
  onWebLink(listener: (url: string) => void): () => void {
    const stop = listen(WEB_LINK_CHANNEL, isString, listener);
    ipcRenderer.send(WEB_LINK_READY_CHANNEL, true);
    return () => {
      stop();
      ipcRenderer.send(WEB_LINK_READY_CHANNEL, false);
    };
  },
  updates: {
    state: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'state'),
    onState: (listener: (state: object) => void) => listen(UPDATES_STATE_CHANNEL, isObject, listener),
    check: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'check'),
    download: () => ipcRenderer.invoke(UPDATES_CHANNEL, 'download'),
    install: () => void ipcRenderer.invoke(UPDATES_CHANNEL, 'install'),
    setChannel: (channel: string) => ipcRenderer.invoke(UPDATES_CHANNEL, 'channel', channel),
  },
  cli: {
    state: () => ipcRenderer.invoke(CLI_CHANNEL, 'state'),
    install: () => ipcRenderer.invoke(CLI_CHANNEL, 'install'),
    remove: () => ipcRenderer.invoke(CLI_CHANNEL, 'remove'),
    addToPath: () => ipcRenderer.invoke(CLI_CHANNEL, 'path'),
  },
  frontend: {
    state: () => ipcRenderer.invoke(FRONTEND_CHANNEL, 'state'),
    restoreBundled: () => void ipcRenderer.invoke(FRONTEND_CHANNEL, 'bundled'),
    choose: () => void ipcRenderer.invoke(FRONTEND_CHANNEL, 'choose'),
  },
  revealWindow(name: string): void {
    ipcRenderer.send(REVEAL_CHANNEL, name);
  },
  restartDaemon: () => ipcRenderer.invoke(RESTART_DAEMON_CHANNEL),
});
