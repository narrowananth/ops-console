import type { MenuItemConstructorOptions } from 'electron';

export const DOCS_URL = 'https://opsconsole.org/docs/';
export const ISSUES_URL = 'https://github.com/narrowananth/ops-console/issues';

/** What the menus do beyond Electron's own roles. */
export type MenuActions = {
  /** Shows a page of the console in the main window, as a desktop link does. */
  openPage: (path: string) => void;
  checkForUpdates: () => void;
  openExternal: (url: string) => void;
  showDaemonLog: () => void;
  /** Opens a console another machine paired this app with. */
  openPairedConsole: (origin: string) => void;
};

/**
 * The app's menus: App (named File on Windows and Linux), Edit, View, Window and Help. Settings opens the console's
 * Settings page; Window lists the consoles on other machines this app paired with.
 */
export function menuTemplate(
  platform: NodeJS.Platform,
  actions: MenuActions,
  pairedConsoles: readonly string[],
): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin';
  const settings: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: () => actions.openPage('/settings'),
  };
  const checkForUpdates: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: () => actions.checkForUpdates(),
  };
  const app: MenuItemConstructorOptions = mac
    ? {
        label: 'Ops Console',
        submenu: [
          { role: 'about' },
          checkForUpdates,
          { type: 'separator' },
          settings,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }
    : { label: 'File', submenu: [settings, { type: 'separator' }, { role: 'quit' }] };
  const consoles: MenuItemConstructorOptions[] = pairedConsoles.map((origin) => ({
    label: `Open ${origin}`,
    click: () => actions.openPairedConsole(origin),
  }));
  return [
    app,
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        ...(mac ? [{ role: 'zoom' } as const] : []),
        ...(consoles.length > 0 ? [{ type: 'separator' } as const, ...consoles] : []),
        { type: 'separator' },
        ...(mac ? [{ role: 'front' } as const] : []),
        { role: 'close' },
      ],
    },
    {
      role: 'help',
      submenu: [
        { label: 'Ops Console Docs', click: () => actions.openExternal(DOCS_URL) },
        { label: 'Show the Daemon Log', click: () => actions.showDaemonLog() },
        { label: 'Report an Issue', click: () => actions.openExternal(ISSUES_URL) },
        ...(mac ? [] : [{ type: 'separator' } as const, checkForUpdates, { role: 'about' } as const]),
      ],
    },
  ];
}
