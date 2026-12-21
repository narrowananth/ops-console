import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { runningDaemon } from '@ops-console/cli/daemon';
import { cliPaths, LOG_FILE, PLATFORM } from '@ops-console/cli/paths';
import {
  DEFAULT_QUIT_SHORTCUT_MODE,
  DESKTOP_SCHEME,
  quitShortcutModeSchema,
  readDesktopLink,
} from '@ops-console/shared';
import { app, BrowserWindow, dialog, type IpcMainEvent, ipcMain, Menu, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import {
  type AttachProblem,
  attachDaemon,
  BUSY_MS,
  installedCli,
  loginShellPath,
  mergePaths,
  runStart,
} from './attach';
import {
  OPEN_CHANNEL,
  QUIT_HINT_CHANNEL,
  QUIT_MODE_GET_CHANNEL,
  QUIT_MODE_SET_CHANNEL,
  READY_CHANNEL,
  RETRY_CHANNEL,
  SIGN_IN_CHANNEL,
} from './channels';
import { DesktopSettings } from './desktop-settings';
import { menuTemplate } from './menu';
import { openTarget } from './open-policy';
import { PairedConsoles } from './paired-consoles';
import { makeQuitShortcutHandler } from './quit-hold';
import { statusPage, statusText } from './status-page';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, RELEASES_URL, updateBlocker, updateFlow } from './updates';

/**
 * A development run against `pnpm dev`: the UI comes from Vite at this address and the app attaches to the dev backend
 * named by OPS_CONSOLE_DATA_DIR, never starting a daemon.
 */
const DEV_UI = process.env.OPS_CONSOLE_DESKTOP_UI?.trim() || null;

app.setName('Ops Console');
// Its own folder, apart from the daemon's data folder and from a development run's.
app.setPath(
  'userData',
  path.join(app.getPath('appData'), app.isPackaged ? 'ops-console-desktop' : 'ops-console-desktop-dev'),
);

/** The console the main window shows: its origin and the session token it was last signed in with. */
let consoleAt: { origin: string; token: string } | null = null;
let main: BrowserWindow | null = null;
/** The page the main window shows once the daemon answers. */
let pendingPath = '/';
let attaching: Promise<void> | null = null;
/** Pages that listen for OPEN_CHANNEL, by their WebContents id. */
const listening = new Set<number>();
/** Pairing links already confirmed this run: the code in each works once. */
const pairedThisRun = new Set<string>();
let paired: PairedConsoles | null = null;
let settings: DesktopSettings | null = null;

// Links can arrive before the app is ready: macOS sends the launch link to open-url first.
const early: string[] = [];
let handleLink = (raw: string) => void early.push(raw);
const linksIn = (argv: readonly string[]) => argv.filter((arg) => arg.toLowerCase().startsWith(`${DESKTOP_SCHEME}://`));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleLink(url);
  });
  app.on('second-instance', (_event, argv) => {
    const links = linksIn(argv);
    if (links.length === 0) revealMain();
    for (const link of links) handleLink(link);
  });
  for (const link of linksIn(process.argv)) early.push(link);
  void app.whenReady().then(start);
}

function start(): void {
  // A development run passes its script, so the OS starts this Electron with it.
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(DESKTOP_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(DESKTOP_SCHEME);
  }
  app.setAboutPanelOptions({ applicationName: 'Ops Console', applicationVersion: app.getVersion() });
  paired = new PairedConsoles(path.join(app.getPath('userData'), 'paired-consoles.json'));
  settings = new DesktopSettings(path.join(app.getPath('userData'), 'desktop-settings.json'));
  ipcMain.handle(QUIT_MODE_GET_CHANNEL, () => settings?.quitShortcut());
  ipcMain.handle(QUIT_MODE_SET_CHANNEL, (_event, mode: unknown) => {
    const parsed = quitShortcutModeSchema.safeParse(mode);
    if (!parsed.success) throw new Error('Not a Quit shortcut setting');
    settings?.setQuitShortcut(parsed.data);
    return parsed.data;
  });
  ipcMain.on(READY_CHANNEL, (event: IpcMainEvent, on: unknown) => {
    if (on === true) listening.add(event.sender.id);
    else listening.delete(event.sender.id);
  });
  ipcMain.on(SIGN_IN_CHANNEL, (event) => {
    if (main && event.sender === main.webContents) void signInAgain();
  });
  ipcMain.on(RETRY_CHANNEL, (event) => {
    if (main && event.sender === main.webContents) void attach(pendingPath);
  });
  buildMenu();
  handleLink = (raw) => {
    const link = readDesktopLink(raw);
    if (link?.kind === 'page') showPage(link.path);
    else if (link?.kind === 'pair') void pair(link.url);
  };
  // The first page link picks the page the window opens on.
  for (const raw of early.splice(0)) {
    const link = readDesktopLink(raw);
    if (link?.kind === 'page') pendingPath = link.path;
    else handleLink(raw);
  }
  createMain();
  void attach(pendingPath);
  startUpdates();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) showPage('/');
  });
  app.on('window-all-closed', () => {
    // The daemon keeps running either way: the Service manager owns it.
    if (process.platform !== 'darwin') app.quit();
  });
}

const secure = { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true } as const;

function createMain(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    title: 'Ops Console',
    show: false,
    webPreferences: { ...secure, preload: path.join(__dirname, 'preload.cjs') },
  });
  main = win;
  const id = win.webContents.id;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    listening.delete(id);
    if (main === win) main = null;
  });
  win.webContents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) listening.delete(id);
  });
  win.webContents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    // -3 is a load this app replaced with another; anything else from the console means the daemon went away.
    if (!isMainFrame || code === -3 || consoleAt === null || !url.startsWith(consoleAt.origin)) return;
    void attach(pagePath(url));
  });
  guard(win, () => consoleAt?.origin ?? null);
  holdToQuit(win);
  return win;
}

/** Hides a window while the quit keys are still down, so their last repeats never reach the next app. */
function conceal(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isFullScreen()) win.setFullScreen(false);
  // Linux has no window opacity: there the window stays until the keys come up.
  win.setOpacity(0);
}

/**
 * Cmd+Q or Ctrl+Q in the main window and the windows its page opens (Session pop-outs) follows the Quit shortcut
 * setting. The menu's Quit never comes here, so it always quits at once.
 */
function holdToQuit(win: BrowserWindow): void {
  const children = new Set<BrowserWindow>();
  const handler = makeQuitShortcutHandler({
    platform: process.platform,
    getMode: async () => settings?.quitShortcut() ?? DEFAULT_QUIT_SHORTCUT_MODE,
    notify: (hint) => {
      if (!win.isDestroyed()) win.webContents.send(QUIT_HINT_CHANNEL, hint);
      for (const child of children) if (!child.isDestroyed()) child.webContents.send(QUIT_HINT_CHANNEL, hint);
    },
    concealWindow: () => {
      conceal(win);
      for (const child of children) conceal(child);
    },
    quit: () => app.quit(),
  });
  win.webContents.on('before-input-event', handler);
  win.webContents.on('did-create-window', (child) => {
    children.add(child);
    // A focused pop-out must not let the quit keys skip the setting.
    child.webContents.on('before-input-event', handler);
    child.once('closed', () => children.delete(child));
  });
}

/** A console page's path, query and nothing else: the token never rides along. */
function pagePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return '/';
  }
}

/**
 * Keeps a window on its console: pages of the same console open as windows of the app, web pages in the operator's
 * browser, and nothing else opens or navigates. Windows the page opens get the same rule.
 */
function guard(win: BrowserWindow, origin: () => string | null): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const at = origin();
    const target = at === null ? 'nowhere' : openTarget(url, at);
    if (target === 'app') return { action: 'allow' };
    if (target === 'browser') void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    const at = origin();
    const target = at === null ? 'nowhere' : openTarget(event.url, at);
    if (target === 'app') return;
    event.preventDefault();
    if (target === 'browser') void shell.openExternal(event.url);
  });
  win.webContents.on('did-create-window', (child) => guard(child, origin));
}

function revealMain(): BrowserWindow {
  const win = main ?? createMain();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function load(win: BrowserWindow, at: { origin: string; token: string }, page: string): void {
  // The token rides in the fragment, which never reaches the server; the page moves it into its storage as it starts.
  const url = `${at.origin}${page}#token=${encodeURIComponent(at.token)}`;
  // On the page it already shows, only the fragment changes and the page does not start again: reload it.
  const samePage = win.webContents.getURL().split('#')[0] === url.split('#')[0];
  void win.loadURL(url).then(() => {
    if (samePage) win.webContents.reload();
  });
}

/** Shows a console page in the main window: through the page's own router when it listens, else by loading it. */
function showPage(page: string): void {
  const fresh = main === null;
  const win = revealMain();
  if (consoleAt === null) {
    pendingPath = page;
    if (attaching === null) void attach(page);
    return;
  }
  if (!fresh && listening.has(win.webContents.id)) win.webContents.send(OPEN_CHANNEL, page);
  else load(win, consoleAt, page);
}

function showStatus(state: Parameters<typeof statusText>[0]): void {
  const win = main ?? createMain();
  void win.loadURL(statusPage(statusText(state, process.platform)));
}

/** Attaches to the daemon, starting it through the installed CLI when none runs, then loads `page` signed in. */
function attach(page: string): Promise<void> {
  pendingPath = page;
  if (attaching) return attaching;
  attaching = (async () => {
    showStatus({ kind: 'starting' });
    const loginPath = await loginShellPath(process.platform, process.env);
    const env = { ...process.env, PATH: mergePaths(loginPath, process.env.PATH, path.delimiter) };
    const paths = cliPaths(PLATFORM, homedir(), process.env);
    const attached = await attachDaemon({
      running: runningDaemon,
      cli: installedCli({ node: paths.node, entry: paths.entry }),
      dev: DEV_UI !== null,
      start: (cli) => runStart(cli, env),
    });
    if (!attached.ok) {
      consoleAt = null;
      showProblem(attached.problem);
      return;
    }
    consoleAt = { origin: DEV_UI ?? `http://127.0.0.1:${attached.runtime.port}`, token: attached.runtime.token };
    load(main ?? createMain(), consoleAt, pendingPath);
    pendingPath = '/';
  })().finally(() => {
    attaching = null;
  });
  return attaching;
}

function showProblem(problem: AttachProblem): void {
  showStatus(problem);
}

/**
 * The page lost its token: the daemon restarted with a new one, as after an update. Load it with the new token; with
 * the same token nothing would change, so the page keeps saying how to sign in.
 */
async function signInAgain(): Promise<void> {
  const running = await runningDaemon(BUSY_MS);
  const win = main;
  if (win === null) return;
  const page = pagePath(win.webContents.getURL());
  if (running === null) {
    await attach(page);
    return;
  }
  if (consoleAt !== null && running.token === consoleAt.token) return;
  consoleAt = { origin: DEV_UI ?? `http://127.0.0.1:${running.port}`, token: running.token };
  load(win, consoleAt, page);
}

/** Opens another machine's Pair page in a window of its own, once the operator confirms the address. */
async function pair(url: string): Promise<void> {
  const origin = new URL(url).origin;
  if (pairedThisRun.has(url)) {
    openConsoleWindow(origin, `${origin}/`);
    return;
  }
  const plain = origin.startsWith('http:');
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: `Pair with the console at ${origin}?`,
    detail: plain
      ? 'This address is plain HTTP: anyone on the network between you can read the pairing code and the token it gives. Pair only with a console you run.'
      : 'Pair only with a console you run. It gets a window of its own here.',
    buttons: ['Pair', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;
  pairedThisRun.add(url);
  if (paired?.add(origin)) buildMenu();
  openConsoleWindow(origin, url);
}

/** Another machine's console in a window: no desktop bridge, and the same rule for links as the main window. */
function openConsoleWindow(origin: string, url: string): void {
  const win = new BrowserWindow({ width: 1280, height: 860, minWidth: 720, minHeight: 480, webPreferences: secure });
  guard(win, () => origin);
  void win.loadURL(url);
}

function buildMenu(): void {
  const template = menuTemplate(
    process.platform,
    {
      openPage: showPage,
      checkForUpdates: () => void updates?.check(true),
      openExternal: (url) => void shell.openExternal(url),
      showDaemonLog: () => shell.showItemInFolder(LOG_FILE),
      openPairedConsole: (origin) => openConsoleWindow(origin, `${origin}/`),
    },
    paired?.list() ?? [],
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let updates: ReturnType<typeof updateFlow> | null = null;

/** Whether the packaged build was signed: the release writes it into the app's package.json. */
function builtSigned(): boolean {
  try {
    const meta: unknown = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
    return (
      typeof meta === 'object' && meta !== null && (meta as { opsConsoleSigned?: unknown }).opsConsoleSigned === true
    );
  } catch {
    return false;
  }
}

function startUpdates(): void {
  const blocker = updateBlocker({
    packaged: app.isPackaged,
    platform: process.platform,
    disabledByEnv: Boolean(process.env.OPS_CONSOLE_DISABLE_AUTO_UPDATE?.trim()),
    appImage: process.env.APPIMAGE,
    signed: builtSigned(),
  });
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  updates = updateFlow(blocker, {
    updater: {
      checkForUpdates: () => autoUpdater.checkForUpdates(),
      downloadUpdate: () => autoUpdater.downloadUpdate(),
      quitAndInstall: () => autoUpdater.quitAndInstall(),
    },
    ask: async (message, detail, buttons) => {
      const options = { message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 };
      return (main ? await dialog.showMessageBox(main, options) : await dialog.showMessageBox(options)).response;
    },
    openReleases: () => void shell.openExternal(RELEASES_URL),
    currentVersion: app.getVersion(),
    log: (line) => console.error(line),
  });
  if (blocker !== null) return;
  setTimeout(() => void updates?.check(false), FIRST_CHECK_MS);
  setInterval(() => void updates?.check(false), CHECK_EVERY_MS);
}
