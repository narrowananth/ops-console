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
  /** Stops and starts the daemon through the installed command. */
  restartDaemon: () => void;
  /** Opens a console another machine paired this app with. */
  openPairedConsole: (origin: string) => void;
  useCustomFrontend: () => void;
  restoreBundledFrontend: () => void;
  /** Paste as Text: the clipboard's plain text, as t3code's. */
  pasteAsText: () => void;
};

export type MenuState = {
  pairedConsoles: readonly string[];
  /** The Custom frontend saved on this device, as the View menu shows it; null when none is. */
  savedFrontend: string | null;
  /** False while the saved frontend is missing and the bundled UI shows. */
  savedFrontendAvailable: boolean;
};

/** Where File's Environment items land: Settings › Environments, with the Add dialog open for `add`. */
export const environmentsPage = (add?: 'ssh' | 'wsl' | 'console') =>
  `/settings?${new URLSearchParams(add ? { tab: 'environments', add } : { tab: 'environments' })}`;

/** A menu label shows `&` as a mnemonic marker; a path or URL keeps its own. */
const literal = (text: string) => text.replaceAll('&', '&&');

/**
 * The app's menus, as t3code's: App (macOS), File, Edit, View, Window and Help. Settings… opens the console's Settings
 * page; File links an SSH host, a WSL distribution (Windows) or another console, and lists the Environments; View holds the Custom frontend items, which work even when the custom page is blank; Window lists the consoles
 * on other machines this app paired with; Help restarts the daemon and shows its log.
 */
export function menuTemplate(
  platform: NodeJS.Platform,
  actions: MenuActions,
  state: MenuState,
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
  const app: MenuItemConstructorOptions[] = mac
    ? [
        {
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
        },
      ]
    : [];
  const environments: MenuItemConstructorOptions[] = [
    { label: 'Link SSH Host…', click: () => actions.openPage(environmentsPage('ssh')) },
    ...(platform === 'win32'
      ? [{ label: 'Link WSL Distribution…', click: () => actions.openPage(environmentsPage('wsl')) }]
      : []),
    { label: 'Link Another Console…', click: () => actions.openPage(environmentsPage('console')) },
    { label: 'Environments…', click: () => actions.openPage(environmentsPage()) },
    { type: 'separator' },
  ];
  const file: MenuItemConstructorOptions = {
    label: 'File',
    submenu: mac
      ? [...environments, { role: 'close', label: 'Close Window', accelerator: '' }]
      : [
          ...environments,
          settings,
          { type: 'separator' },
          { role: 'quit', label: platform === 'win32' ? 'Exit' : 'Quit' },
        ],
  };
  const frontendItems: MenuItemConstructorOptions[] = [
    { label: 'Use Custom Frontend…', click: () => actions.useCustomFrontend() },
    ...(state.savedFrontend === null
      ? []
      : [
          { label: literal(state.savedFrontend), enabled: false },
          ...(state.savedFrontendAvailable ? [] : [{ label: 'Saved frontend unavailable', enabled: false }]),
          { label: 'Restore Bundled Frontend', click: () => actions.restoreBundledFrontend() },
        ]),
  ];
  const speech: MenuItemConstructorOptions[] = mac
    ? [{ type: 'separator' }, { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] }]
    : [];
  const windowItems: MenuItemConstructorOptions[] = [{ role: 'minimize' }];
  if (mac) windowItems.push({ role: 'zoom' });
  const consoles: MenuItemConstructorOptions[] = state.pairedConsoles.map((origin) => ({
    label: `Open ${literal(origin)}`,
    click: () => actions.openPairedConsole(origin),
  }));
  return [
    ...app,
    file,
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { label: 'Paste as Text', accelerator: 'CmdOrCtrl+Shift+V', click: () => actions.pasteAsText() },
        { role: 'delete' },
        { role: 'selectAll' },
        ...speech,
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', accelerator: 'CmdOrCtrl+R' },
        { role: 'forceReload', accelerator: 'Shift+CmdOrCtrl+R' },
        { role: 'toggleDevTools', accelerator: mac ? 'Alt+Command+I' : 'Ctrl+Shift+I' },
        { type: 'separator' },
        ...frontendItems,
        { type: 'separator' },
        { role: 'resetZoom', accelerator: 'CmdOrCtrl+0' },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomOut', accelerator: 'CmdOrCtrl+-' },
        // Hidden aliases for the zoom keys on other layouts and the keypad.
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'resetZoom', accelerator: 'CmdOrCtrl+num0', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+numadd', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomOut', accelerator: 'CmdOrCtrl+numsub', visible: false, acceleratorWorksWhenHidden: true },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        ...windowItems,
        ...(consoles.length > 0 ? [{ type: 'separator' as const }, ...consoles] : []),
        ...(mac ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
      ],
    },
    {
      role: 'help',
      submenu: [
        { label: 'Ops Console Docs', click: () => actions.openExternal(DOCS_URL) },
        { label: 'Show the Daemon Log', click: () => actions.showDaemonLog() },
        { label: 'Restart the Daemon', click: () => actions.restartDaemon() },
        { label: 'Report an Issue', click: () => actions.openExternal(ISSUES_URL) },
        ...(mac ? [] : [{ type: 'separator' } as const, checkForUpdates, { role: 'about' } as const]),
      ],
    },
  ];
}
