import type { MenuItemConstructorOptions } from 'electron';
import { type DesktopStrings, desktopStrings, fill } from './strings';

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
  text: DesktopStrings = desktopStrings(null),
): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin';
  const settings: MenuItemConstructorOptions = {
    label: text.settings,
    accelerator: 'CmdOrCtrl+,',
    click: () => actions.openPage('/settings'),
  };
  const checkForUpdates: MenuItemConstructorOptions = {
    label: text.checkForUpdates,
    click: () => actions.checkForUpdates(),
  };
  const app: MenuItemConstructorOptions[] = mac
    ? [
        {
          label: 'Ops Console',
          submenu: [
            { role: 'about', label: text.about },
            checkForUpdates,
            { type: 'separator' },
            settings,
            { type: 'separator' },
            { role: 'services', label: text.services },
            { type: 'separator' },
            { role: 'hide', label: text.hide },
            { role: 'hideOthers', label: text.hideOthers },
            { role: 'unhide', label: text.showAll },
            { type: 'separator' },
            { role: 'quit', label: text.quit },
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
    label: text.file,
    submenu: mac
      ? [...environments, { role: 'close', label: text.closeWindow, accelerator: '' }]
      : [
          ...environments,
          settings,
          { type: 'separator' },
          { role: 'quit', label: platform === 'win32' ? text.exit : text.quitShort },
        ],
  };
  const frontendItems: MenuItemConstructorOptions[] = [
    { label: text.useCustomFrontend, click: () => actions.useCustomFrontend() },
    ...(state.savedFrontend === null
      ? []
      : [
          { label: literal(state.savedFrontend), enabled: false },
          ...(state.savedFrontendAvailable ? [] : [{ label: text.savedFrontendUnavailable, enabled: false }]),
          { label: text.restoreBundledFrontend, click: () => actions.restoreBundledFrontend() },
        ]),
  ];
  const speech: MenuItemConstructorOptions[] = mac
    ? [
        { type: 'separator' },
        {
          label: text.speech,
          submenu: [
            { role: 'startSpeaking', label: text.startSpeaking },
            { role: 'stopSpeaking', label: text.stopSpeaking },
          ],
        },
      ]
    : [];
  const windowItems: MenuItemConstructorOptions[] = [{ role: 'minimize', label: text.minimize }];
  if (mac) windowItems.push({ role: 'zoom', label: text.zoom });
  const consoles: MenuItemConstructorOptions[] = state.pairedConsoles.map((origin) => ({
    label: fill(text.openConsole, { origin: literal(origin) }),
    click: () => actions.openPairedConsole(origin),
  }));
  return [
    ...app,
    file,
    {
      label: text.edit,
      submenu: [
        { role: 'undo', label: text.undo },
        { role: 'redo', label: text.redo },
        { type: 'separator' },
        { role: 'cut', label: text.cut },
        { role: 'copy', label: text.copy },
        { role: 'paste', label: text.paste },
        { label: text.pasteAsText, accelerator: 'CmdOrCtrl+Shift+V', click: () => actions.pasteAsText() },
        { role: 'delete', label: text.delete },
        { role: 'selectAll', label: text.selectAll },
        ...speech,
      ],
    },
    {
      label: text.view,
      submenu: [
        { role: 'reload', label: text.reload, accelerator: 'CmdOrCtrl+R' },
        { role: 'forceReload', label: text.forceReload, accelerator: 'Shift+CmdOrCtrl+R' },
        { role: 'toggleDevTools', label: text.toggleDevTools, accelerator: mac ? 'Alt+Command+I' : 'Ctrl+Shift+I' },
        { type: 'separator' },
        ...frontendItems,
        { type: 'separator' },
        { role: 'resetZoom', label: text.actualSize, accelerator: 'CmdOrCtrl+0' },
        { role: 'zoomIn', label: text.zoomIn, accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomOut', label: text.zoomOut, accelerator: 'CmdOrCtrl+-' },
        // Hidden aliases for the zoom keys on other layouts and the keypad.
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'resetZoom', accelerator: 'CmdOrCtrl+num0', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+numadd', visible: false, acceleratorWorksWhenHidden: true },
        { role: 'zoomOut', accelerator: 'CmdOrCtrl+numsub', visible: false, acceleratorWorksWhenHidden: true },
        { type: 'separator' },
        { role: 'togglefullscreen', label: text.fullScreen },
      ],
    },
    {
      label: text.window,
      submenu: [
        ...windowItems,
        ...(consoles.length > 0 ? [{ type: 'separator' as const }, ...consoles] : []),
        ...(mac ? [{ type: 'separator' as const }, { role: 'front' as const, label: text.bringAllToFront }] : []),
      ],
    },
    {
      role: 'help',
      label: text.help,
      submenu: [
        { label: text.docs, click: () => actions.openExternal(DOCS_URL) },
        { label: text.showDaemonLog, click: () => actions.showDaemonLog() },
        { label: text.restartDaemon, click: () => actions.restartDaemon() },
        { label: text.reportIssue, click: () => actions.openExternal(ISSUES_URL) },
        ...(mac
          ? []
          : [{ type: 'separator' } as const, checkForUpdates, { role: 'about', label: text.about } as const]),
      ],
    },
  ];
}
