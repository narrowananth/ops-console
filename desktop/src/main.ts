import { execFile, spawn } from 'node:child_process';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { runningDaemon } from '@ops-console/cli/daemon';
import { cliPaths, LOG_FILE, PLATFORM } from '@ops-console/cli/paths';
import { readUpdatePolicy } from '@ops-console/cli/releases';
import {
  DEFAULT_QUIT_SHORTCUT_MODE,
  DESKTOP_SCHEME,
  DesktopAppAction,
  type DesktopUpdateState,
  quitShortcutModeSchema,
  ReleaseChannel,
  type Runtime,
  readDesktopLink,
  SNAPSHOT_ACCELERATOR,
  type SnapShotEvent,
  type SnapShotSettings,
} from '@ops-console/shared';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  screen,
  session,
  shell,
  systemPreferences,
  type WebContents,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { AltMenu } from './alt-menu';
import { AppReport } from './app-report';
import {
  type AttachProblem,
  attachDaemon,
  BUSY_MS,
  type InstalledCli,
  installedCli,
  loginShellPath,
  mergePaths,
  runStart,
} from './attach';
import {
  CLI_CHANNEL,
  DRAG_OUT_CHANNEL,
  FRONTEND_CHANNEL,
  LANGUAGE_CHANNEL,
  NOTIFICATION_BADGE_CHANNEL,
  OPEN_CHANNEL,
  PRIMARY_PASTE_CHANNEL,
  QUIT_HINT_CHANNEL,
  QUIT_MODE_GET_CHANNEL,
  QUIT_MODE_SET_CHANNEL,
  READY_CHANNEL,
  RESTART_DAEMON_CHANNEL,
  RETRY_CHANNEL,
  REVEAL_CHANNEL,
  SIGN_IN_CHANNEL,
  SNAPSHOT_CHANNEL,
  SNAPSHOT_EVENT_CHANNEL,
  SYSTEM_LOCALES_CHANNEL,
  TEXT_MENU_ACTION_CHANNEL,
  TEXT_MENU_CHANNEL,
  TUNNEL_OPEN_CHANNEL,
  TUNNEL_TICKET_CHANNEL,
  TUNNEL_TICKET_REPLY_CHANNEL,
  UPDATES_CHANNEL,
  UPDATES_STATE_CHANNEL,
  WEB_LINK_CHANNEL,
  WEB_LINK_READY_CHANNEL,
  WINDOW_BAR_THEME_CHANNEL,
} from './channels';
import { addWindowsPath, CliCommand } from './cli-command';
import { readChoice } from './custom-frontend';
import { dragOutFile } from './drag-out';
import { bringToFront } from './foreground';
import { FrontendHost, type TrustQuestion } from './frontend-host';
import { pickerAction, pickerPage } from './frontend-pages';
import {
  gnomeHourCycle,
  monitorPortal,
  primaryPasteEnabled,
  runSync,
  watchColorScheme,
  withHourCycle,
} from './linux-desktop';
import { menuTemplate } from './menu';
import { isMetered } from './metered';
import { applyNotificationBadge, type NotificationBadge, notificationBadgeSchema } from './notification-badge';
import { openTarget } from './open-policy';
import { PairedConsoles } from './paired-consoles';
import { CrashReloads, isPopOutName, popOutSize } from './popouts';
import { PreviewTunnels } from './preview-tunnels';
import { makeQuitShortcutHandler } from './quit-hold';
import { DesktopSettings } from './settings';
import { permissionPane, runTool, shortcutLabel, takeSnapShot } from './snapshot';
import { statusPage, statusText } from './status-page';
import { desktopStrings, fill } from './strings';
import { DaemonSupervisor, type RecoveryOffer, recoveryDetails, recoveryPage } from './supervisor';
import { readTextMenuAction, runTextMenuAction, spellLanguages, textMenuFacts } from './text-menu';
import { DesktopUpdates, RELEASES_URL, updateBlocker } from './updates';
import { isWebLink, isWebPageFile, WebLinks, webPageFileUrl } from './web-links';
import {
  BAR_COLORS,
  BAR_GRACE_MS,
  missingBarCss,
  WINDOW_BAR_ARG,
  WINDOW_BAR_HEIGHT,
  windowFrame,
} from './window-frame';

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
let updates: DesktopUpdates | null = null;
/** The Desktop app report to the daemon this app is signed in to, for other clients' Settings › About. */
let report: AppReport | null = null;
let frontend: FrontendHost | null = null;
let cli: CliCommand | null = null;
let supervisor: DaemonSupervisor | null = null;
let recovery: BrowserWindow | null = null;
let lastFailure: { reason: string; output: string } | null = null;
/** The windows the main page opened (Session windows), by the name it gave them. */
const popOuts = new Map<string, BrowserWindow>();
const crashes = new CrashReloads();

// Links can arrive before the app is ready: macOS sends the launch link to open-url first.
const early: string[] = [];
let handleLink: (raw: string) => void = (raw) => void early.push(raw);
const linksIn = (argv: readonly string[]) => argv.filter((arg) => arg.toLowerCase().startsWith(`${DESKTOP_SCHEME}://`));
const webLinks = new WebLinks(
  (url) => main?.webContents.send(WEB_LINK_CHANNEL, url),
  () => void revealMain(),
);
let handleWeb: (url: string) => void = (url) => void early.push(url);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (isWebLink(url)) handleWeb(url);
    else handleLink(url);
  });
  // An HTML file opened with the app, as with a browser.
  app.on('open-file', (event, file) => {
    if (!isWebPageFile(file)) return;
    event.preventDefault();
    handleWeb(webPageFileUrl(file));
  });
  app.on('second-instance', (_event, argv) => {
    const links = linksIn(argv);
    if (links.length === 0) revealMain();
    for (const link of links) handleLink(link);
  });
  for (const link of linksIn(process.argv)) early.push(link);
  void app.whenReady().then(start);
}

const userFile = (name: string) => path.join(app.getPath('userData'), name);

function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(readFileSync(userFile(name), 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(name: string, value: unknown): void {
  if (value === null) rmSync(userFile(name), { force: true });
  else writeFileSync(userFile(name), `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

function start(): void {
  // A development run passes its script, so the OS starts this Electron with it.
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(DESKTOP_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(DESKTOP_SCHEME);
  }
  app.setAboutPanelOptions({ applicationName: 'Ops Console', applicationVersion: app.getVersion() });
  paired = new PairedConsoles(userFile('paired-consoles.json'));
  settings = new DesktopSettings(userFile('settings.json'), app.getVersion());
  // Electron pins `navigator.languages` to the app's own locale; the page's System default language reads the OS's.
  // GNOME's 12h/24h clock rides in the regional locale, which the page formats times with.
  const hourCycle = gnomeHourCycle(process.platform, process.env, runSync);
  ipcMain.on(SYSTEM_LOCALES_CHANNEL, (event) => {
    event.returnValue = {
      languages: app.getPreferredSystemLanguages(),
      locale: withHourCycle(app.getSystemLocale(), hourCycle),
    };
  });
  // Read once, before any window: each page's preload asks it as it starts.
  const primaryPaste = primaryPasteEnabled(process.platform, process.env, runSync);
  ipcMain.on(PRIMARY_PASTE_CHANNEL, (event) => {
    event.returnValue = primaryPaste;
  });
  if (process.platform === 'linux') {
    const stop = watchColorScheme({
      run: runSync,
      monitor: monitorPortal,
      apply: (scheme) => {
        nativeTheme.themeSource = scheme ?? 'system';
      },
    });
    app.on('will-quit', stop);
  }
  ipcMain.handle(QUIT_MODE_GET_CHANNEL, () => settings?.quitShortcut());
  ipcMain.handle(QUIT_MODE_SET_CHANNEL, (_event, mode: unknown) => {
    const parsed = quitShortcutModeSchema.safeParse(mode);
    if (!parsed.success) throw new Error('Not a Quit shortcut setting');
    settings?.setQuitShortcut(parsed.data);
    return parsed.data;
  });
  applySpellLanguages();
  syncSnapShotShortcut();
  app.on('will-quit', () => globalShortcut.unregisterAll());
  frontend = new FrontendHost({
    settings,
    fetch: (input, init) => net.fetch(input as string, { ...init, bypassCustomProtocolHandlers: true }),
    changed: frontendChanged,
    log: (line) => console.error(line),
  });
  const paths = cliPaths(PLATFORM, homedir(), process.env);
  cli = new CliCommand({
    platform: process.platform,
    home: homedir(),
    env: process.env,
    command:
      PLATFORM === 'win32'
        ? path.join(paths.install, 'current', 'bin', 'ops-console.cmd')
        : path.join(paths.install, 'current', 'bin', 'ops-console'),
    loginPath: async () =>
      mergePaths(await loginShellPath(process.platform, process.env), process.env.PATH, path.delimiter),
    addWindowsPath,
  });
  const fresh = !settings.existed;
  void cli.firstLaunch(!fresh || settings.cliFirstLaunch, () => settings?.update({ cli_first_launch: true }));
  wireIpc();
  handleLink = (raw) => {
    const link = readDesktopLink(raw);
    if (link?.kind === 'page') showPage(link.path);
    else if (link?.kind === 'pair') void pair(link.url);
  };
  handleWeb = (url) => webLinks.receive(url);
  // The first page link picks the page the window opens on.
  for (const raw of early.splice(0)) {
    if (isWebLink(raw) || raw.startsWith('file:')) {
      webLinks.receive(raw);
      continue;
    }
    const link = readDesktopLink(raw);
    if (link?.kind === 'page') pendingPath = link.path;
    else handleLink(raw);
  }
  createMain();
  // The saved Custom frontend is checked while the daemon attaches; the menu follows once it is known.
  void frontend.start().finally(buildMenu);
  buildMenu();
  void attach(pendingPath);
  startUpdates();
  app.on('activate', () => {
    if (recovery && !recovery.isDestroyed()) recovery.show();
    else if (BrowserWindow.getAllWindows().length === 0) showPage('/');
  });
  app.on('window-all-closed', () => {
    // The daemon keeps running either way: the Service manager owns it.
    if (process.platform !== 'darwin') app.quit();
  });
}

/** The bridge's calls, each taken only from the main window's own page. */
function wireIpc(): void {
  wireTunnels();
  const fromMain = (event: IpcMainEvent | IpcMainInvokeEvent) => main !== null && event.sender === main.webContents;
  ipcMain.on(READY_CHANNEL, (event: IpcMainEvent, on: unknown) => {
    if (on === true) listening.add(event.sender.id);
    else listening.delete(event.sender.id);
  });
  ipcMain.on(SIGN_IN_CHANNEL, (event) => {
    if (fromMain(event)) void signInAgain();
  });
  ipcMain.on(RETRY_CHANNEL, (event) => {
    if (fromMain(event)) void attach(pendingPath);
  });
  ipcMain.on(WEB_LINK_READY_CHANNEL, (event, on: unknown) => {
    if (fromMain(event)) webLinks.setReady(on === true);
  });
  ipcMain.on(REVEAL_CHANNEL, (event, name: unknown) => {
    if (!fromMain(event) || typeof name !== 'string') return;
    const win = popOuts.get(name);
    if (!win || win.isDestroyed()) return;
    toFront(win);
  });
  ipcMain.handle(RESTART_DAEMON_CHANNEL, async (event) => {
    if (fromMain(event)) await restartDaemon();
  });
  ipcMain.handle(NOTIFICATION_BADGE_CHANNEL, (event, badge: unknown) => {
    const parsed = notificationBadgeSchema.safeParse(badge);
    if (!fromMain(event) || !parsed.success) return;
    if (parsed.data.count > 0 && BrowserWindow.getFocusedWindow()) clearNotificationBadge();
    else showNotificationBadge(parsed.data);
  });
  ipcMain.on(WINDOW_BAR_THEME_CHANNEL, (event, theme: unknown) => {
    if (fromMain(event)) drawsBar.add(event.sender.id);
    if (!fromMain(event) || (theme !== 'light' && theme !== 'dark') || process.platform === 'darwin') return;
    main?.setTitleBarOverlay({ ...BAR_COLORS[theme], height: WINDOW_BAR_HEIGHT });
  });
  app.on('browser-window-focus', clearNotificationBadge);
  app.on('before-quit', clearNotificationBadge);
  ipcMain.handle(UPDATES_CHANNEL, async (event, action: unknown, value: unknown) => {
    if (!fromMain(event) || !updates) return null;
    if (action === 'check') return updates.check(true);
    if (action === 'download') {
      await updates.download(true);
      return updates.current();
    }
    if (action === 'install') {
      updates.install();
      return updates.current();
    }
    if (action === 'channel' && (value === ReleaseChannel.Stable || value === ReleaseChannel.Nightly)) {
      return updates.setChannel(value);
    }
    return updates.current();
  });
  ipcMain.handle(CLI_CHANNEL, async (event, action: unknown) => {
    if (!fromMain(event) || !cli) return null;
    if (action === 'install') return cli.install();
    if (action === 'remove') return cli.remove();
    if (action === 'path') return cli.addToPath();
    return cli.state();
  });
  ipcMain.handle(FRONTEND_CHANNEL, async (event, action: unknown) => {
    if (!fromMain(event) || !frontend) return null;
    if (action === 'bundled') await restoreFrontend();
    if (action === 'choose') openPicker();
    return frontend.state();
  });
  ipcMain.handle(SNAPSHOT_CHANNEL, async (event, action: unknown, value: unknown) => {
    if (!fromMain(event)) return null;
    if (action === 'enable' && typeof value === 'boolean') {
      settings?.setSnapshot(value);
      syncSnapShotShortcut();
    }
    if (action === 'take') void snapShot(value !== false);
    if (action === 'settings' && (value === 'screen' || value === 'accessibility') && process.platform === 'darwin')
      await shell.openExternal(permissionPane(value));
    return snapShotSettings();
  });
  // The text-field menu and drag-out come from any page of the app's own console: the main window and its pop-outs.
  const ownPage = (sender: WebContents) =>
    sender === main?.webContents ||
    [...popOuts.values()].some((win) => !win.isDestroyed() && win.webContents === sender);
  ipcMain.on(TEXT_MENU_ACTION_CHANNEL, (event, value: unknown) => {
    const chosen = readTextMenuAction(value);
    if (!ownPage(event.sender) || chosen === null) return;
    const page = event.sender;
    runTextMenuAction(
      {
        replaceMisspelling: (word) => page.replaceMisspelling(word),
        learn: (word) => page.session.addWordToSpellCheckerDictionary(word),
        cut: () => page.cut(),
        copy: () => page.copy(),
        paste: () => page.paste(),
        selectAll: () => page.selectAll(),
        writeClipboard: (text) => clipboard.writeText(text),
      },
      chosen,
    );
  });
  ipcMain.on(DRAG_OUT_CHANNEL, (event, value: unknown) => {
    const file = dragOutFile(value, isRegularFile);
    if (!ownPage(event.sender) || file === null) return;
    const page = event.sender;
    void app
      .getFileIcon(file, { size: 'normal' })
      .catch(() => nativeImage.createFromPath(path.join(__dirname, '..', 'resources', 'icon.png')))
      .then((icon) => {
        if (!page.isDestroyed() && !icon.isEmpty()) page.startDrag({ file, icon });
      });
  });
  ipcMain.on(LANGUAGE_CHANNEL, (event, value: unknown) => {
    if (!fromMain(event) || typeof value !== 'string' || value.length > 20 || value === settings?.language) return;
    settings?.setLanguage(value);
    applySpellLanguages();
    buildMenu();
  });
}

/** The app's own text in the console's language, as the page last told it. */
const text = () => desktopStrings(settings?.language ?? null);

/** Outside macOS, Chromium's spell checker checks the console's language and the OS's, those with a dictionary. */
function applySpellLanguages(): void {
  if (process.platform === 'darwin') return;
  const spell = session.defaultSession;
  const chosen = spellLanguages(
    settings?.language ?? null,
    app.getPreferredSystemLanguages(),
    spell.availableSpellCheckerLanguages,
  );
  if (chosen.length > 0) spell.setSpellCheckerLanguages(chosen);
}

/** Whether the SnapShot shortcut is ours now: another app may own it. */
let snapShotRegistered = false;

function snapShotSettings(): SnapShotSettings {
  return {
    enabled: settings?.snapshot ?? true,
    shortcut: shortcutLabel(process.platform),
    registered: snapShotRegistered,
  };
}

/** Registers the SnapShot shortcut while the switch is on, and lets it go when off. */
function syncSnapShotShortcut(): void {
  const on = settings?.snapshot ?? true;
  if (on && !snapShotRegistered) {
    try {
      snapShotRegistered = globalShortcut.register(SNAPSHOT_ACCELERATOR, () => void snapShot(true));
    } catch {
      snapShotRegistered = false;
    }
  } else if (!on && snapShotRegistered) {
    globalShortcut.unregister(SNAPSHOT_ACCELERATOR);
    snapShotRegistered = false;
  }
}

let snapping = false;

/** Takes a SnapShot with the OS's own tool and hands it to the main window's page, which puts it in the Draft. */
async function snapShot(withText: boolean): Promise<void> {
  if (snapping) return;
  snapping = true;
  try {
    const shot = await takeSnapShot(
      {
        platform: process.platform,
        run: runTool,
        has: (program) =>
          (process.env.PATH ?? '')
            .split(path.delimiter)
            .some((dir) => dir !== '' && isRegularFile(path.join(dir, program))),
        tempFile: () => path.join(tmpdir(), `ops-console-snapshot-${process.pid}-${Date.now()}.png`),
        takeFile: (file) => {
          try {
            const bytes = readFileSync(file);
            return bytes.length > 0 ? bytes : null;
          } catch {
            return null;
          } finally {
            rmSync(file, { force: true });
          }
        },
        permissions: () => ({
          screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
          accessibility: systemPreferences.isTrustedAccessibilityClient(false),
        }),
        clipboardImage: async () => {
          const items = await clipboard.read().catch(() => []);
          const png = items.find((item) => item.types.includes('image/png'));
          if (!png) return null;
          const blob = await png.getType('image/png');
          return Buffer.from(await blob.arrayBuffer());
        },
        openClip: () => {
          spawn('explorer.exe', ['ms-screenclip:'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        },
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      withText,
    );
    if (shot.kind === 'cancelled') return;
    const event: SnapShotEvent =
      shot.kind === 'captured' ? { kind: 'captured', image: shot.image.toString('base64'), text: shot.text } : shot;
    const win = revealMain();
    win.webContents.send(SNAPSHOT_EVENT_CHANNEL, event);
  } catch (error) {
    main?.webContents.send(SNAPSHOT_EVENT_CHANNEL, {
      kind: 'failed',
      message: error instanceof Error ? error.message : String(error),
    } satisfies SnapShotEvent);
  } finally {
    snapping = false;
  }
}

function isRegularFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The app's touches on a console page: the text-field menu the page draws from a right click's facts, and on Windows
 * and Linux the menu bar Alt alone opens.
 */
function nativeTouches(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const facts = textMenuFacts(params);
    if (facts !== null) win.webContents.send(TEXT_MENU_CHANNEL, facts);
  });
  if (process.platform === 'darwin') return;
  const alt = new AltMenu();
  win.webContents.on('before-input-event', (_event, input) => {
    if (alt.key(input)) Menu.getApplicationMenu()?.popup({ window: win, x: 0, y: 0 });
  });
  win.webContents.on('before-mouse-event', () => alt.pointer());
}

/** Shows the count of Sessions with an unread notification on the dock, or as the taskbar overlay on Windows. */
function showNotificationBadge(badge: NotificationBadge): void {
  try {
    applyNotificationBadge(
      {
        platform: process.platform,
        focused: () => BrowserWindow.getFocusedWindow() !== null,
        setBadgeCount: (count) => app.setBadgeCount(count),
        setOverlay: (image, description) => {
          const overlay = image ? nativeImage.createFromDataURL(image) : null;
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.setOverlayIcon(overlay?.isEmpty() ? null : overlay, description);
          }
        },
      },
      badge,
    );
  } catch (error) {
    console.error('Could not update the notification badge', error);
  }
}

/** Clears the badge, and tells each page, which forgets its unread notifications. */
function clearNotificationBadge(): void {
  showNotificationBadge({ count: 0, image: null });
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(NOTIFICATION_BADGE_CHANNEL);
  }
}

const secure = { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true } as const;

/**
 * The window icon a run from source gives Windows and Linux, whose taskbars otherwise show Electron's. A packaged app
 * carries its own (builder-config.ts), and on macOS the bundle `scripts/electron-runtime.mjs` makes does.
 */
const SOURCE_ICON =
  !app.isPackaged && process.platform !== 'darwin' ? { icon: path.join(__dirname, '..', 'resources', 'icon.png') } : {};
const MAIN_MIN = { width: 960, height: 640 };

/** The main windows whose page said it draws the title bar since it last loaded. */
const drawsBar = new Set<number>();

/**
 * A page that draws no bar, as an older console's, gets room for one: the system's title bar area keeps every click
 * on it, so whatever the page draws there could not be clicked.
 */
function roomForBar(win: BrowserWindow): void {
  const id = win.webContents.id;
  drawsBar.delete(id);
  setTimeout(async () => {
    if (win.isDestroyed() || drawsBar.has(id)) return;
    const page = await win.webContents
      .executeJavaScript(
        "({ marked: document.documentElement.hasAttribute('data-window-bar'), zoom: Number(getComputedStyle(document.documentElement).zoom) || 1 })",
        true,
      )
      .catch(() => ({ marked: true, zoom: 1 }));
    if (!page.marked && !win.isDestroyed())
      await win.webContents.insertCSS(missingBarCss(page.zoom)).catch(() => undefined);
  }, BAR_GRACE_MS);
}

function createMain(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: MAIN_MIN.width,
    minHeight: MAIN_MIN.height,
    title: 'Ops Console',
    show: false,
    ...SOURCE_ICON,
    // The page draws the title bar: it drags the window and leaves room for the window's own buttons.
    ...windowFrame(process.platform, nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    webPreferences: {
      ...secure,
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [`${WINDOW_BAR_ARG}${process.platform}`],
    },
  });
  main = win;
  const id = win.webContents.id;
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => roomForBar(win));
  win.on('closed', () => {
    drawsBar.delete(id);
    listening.delete(id);
    webLinks.setReady(false);
    // The window is gone by now: let go of it before anything reads it.
    if (main === win) main = null;
    closePopOuts();
  });
  win.webContents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    listening.delete(id);
    webLinks.setReady(false);
    // Session windows belong to the page that opened them.
    closePopOuts();
  });
  win.webContents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    // -3 is a load this app replaced with another; anything else from the console means the daemon went away.
    if (!isMainFrame || code === -3 || consoleAt === null || !url.startsWith(consoleAt.origin)) return;
    void attach(pagePath(url));
  });
  // A crashed page reloads after half a second, three times a minute at most, as t3code's.
  win.webContents.on('render-process-gone', (_event, details) => {
    webLinks.setReady(false);
    if (!['crashed', 'oom', 'killed', 'abnormal-exit'].includes(details.reason)) return;
    closePopOuts();
    const wait = crashes.next(Date.now());
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    }, wait);
  });
  guard(win, () => consoleAt?.origin ?? null, true);
  holdToQuit(win);
  nativeTouches(win);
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

function closePopOuts(): void {
  for (const win of popOuts.values()) if (!win.isDestroyed()) win.destroy();
  popOuts.clear();
  if (main && !main.isDestroyed()) main.webContents.setBackgroundThrottling(true);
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
 * Keeps a window on its console: pages of the same console open as windows of the app (a Session window at its own
 * size, kept until the main page leaves), web pages in the operator's browser, and nothing else opens or navigates.
 */
function guard(win: BrowserWindow, origin: () => string | null, isMain: boolean): void {
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const at = origin();
    const target = at === null ? 'nowhere' : openTarget(url, at);
    if (target === 'browser') void shell.openExternal(url);
    if (target !== 'app') return { action: 'deny' };
    if (isMain && isPopOutName(frameName)) {
      const area = screen.getDisplayMatching(win.getBounds()).workAreaSize;
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...popOutSize(area, MAIN_MIN),
          autoHideMenuBar: true,
          webPreferences: { ...secure, preload: path.join(__dirname, 'preload.cjs') },
        },
      };
    }
    return { action: 'allow' };
  });
  win.webContents.on('will-navigate', (event) => {
    const at = origin();
    const target = at === null ? 'nowhere' : openTarget(event.url, at);
    if (target === 'app') return;
    event.preventDefault();
    if (target === 'browser') void shell.openExternal(event.url);
  });
  win.webContents.on('did-create-window', (child, details) => {
    if (isMain && isPopOutName(details.frameName)) {
      popOuts.set(details.frameName, child);
      nativeTouches(child);
      // A covered main window keeps drawing while a Session sits in its own window.
      win.webContents.setBackgroundThrottling(false);
      child.on('closed', () => {
        if (popOuts.get(details.frameName) === child) popOuts.delete(details.frameName);
        if (popOuts.size === 0 && !win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
      });
      // A Session window stays on its Session: links go to the window that opened it, or to the browser.
      child.webContents.on('will-navigate', (event) => {
        event.preventDefault();
        const at = origin();
        if (at !== null && openTarget(event.url, at) === 'browser') void shell.openExternal(event.url);
      });
    }
    guard(child, origin, false);
  });
}

function toFront(win: BrowserWindow): void {
  bringToFront(win, process.platform, () => app.focus({ steal: true }));
}

function revealMain(): BrowserWindow {
  const win = main ?? createMain();
  toFront(win);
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
  void win.loadURL(statusPage(statusText(state, process.platform, text())));
}

function startEnv(): Promise<NodeJS.ProcessEnv> {
  return loginShellPath(process.platform, process.env).then((loginPath) => ({
    ...process.env,
    PATH: mergePaths(loginPath, process.env.PATH, path.delimiter),
  }));
}

function installed(): InstalledCli | null {
  const paths = cliPaths(PLATFORM, homedir(), process.env);
  return installedCli({ node: paths.node, entry: paths.entry });
}

/** Attaches to the daemon, starting it through the installed CLI when none runs, then loads `page` signed in. */
function attach(page: string): Promise<void> {
  pendingPath = page;
  if (attaching) return attaching;
  attaching = (async () => {
    showStatus({ kind: 'starting' });
    const env = await startEnv();
    const attached = await attachDaemon({
      running: runningDaemon,
      cli: installed(),
      dev: DEV_UI !== null,
      start: (cliFound) => runStart(cliFound, env),
    });
    if (!attached.ok) {
      consoleAt = null;
      showProblem(attached.problem);
      return;
    }
    daemonUp(attached.runtime, pendingPath);
    pendingPath = '/';
  })().finally(() => {
    attaching = null;
  });
  return attaching;
}

/** The daemon answers: sign the main window in, close the recovery window, and watch it from now on. */
function daemonUp(runtime: Runtime, page?: string): void {
  const next = { origin: DEV_UI ?? `http://127.0.0.1:${runtime.port}`, token: runtime.token };
  const moved = consoleAt?.origin !== next.origin;
  consoleAt = next;
  if (moved) syncInterception();
  const win = main ?? createMain();
  load(win, next, page ?? pagePath(win.webContents.getURL()));
  if (recovery && !recovery.isDestroyed()) recovery.close();
  recovery = null;
  lastFailure = null;
  ensureSupervisor().watch(runtime);
}

function ensureSupervisor(): DaemonSupervisor {
  supervisor ??= new DaemonSupervisor({
    running: () => runningDaemon(),
    start: async () => {
      const found = installed();
      if (found === null) return { code: 1, output: 'Ops Console is not installed.' };
      return runStart(found, await startEnv());
    },
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    up: (runtime) => daemonUp(runtime),
    failing: (failure) => showRecovery(failure.reason, failure.output),
    log: (line) => console.error(line),
  });
  return supervisor;
}

function showProblem(problem: AttachProblem): void {
  showStatus(problem);
  // A start that failed keeps being tried in the background; the recovery window says so.
  if (problem.kind === 'start_failed' && DEV_UI === null) {
    ensureSupervisor().failedAtLaunch('ops-console start did not bring the daemon up.', problem.output);
  }
}

/** What the recovery window offers: the desktop app's own update when one may fix it, else the releases page. */
function recoveryOffer(state: DesktopUpdateState | null): RecoveryOffer {
  if (state?.managed && state.status === 'disabled') return { kind: 'managed' };
  if (state?.available_version && state.status === 'downloaded')
    return { kind: 'update', version: state.available_version };
  if (state?.available_version && state.status === 'downloading') {
    return { kind: 'downloading', version: state.available_version, progress: state.progress ?? 0 };
  }
  if (state?.available_version && state.status === 'available')
    return { kind: 'update', version: state.available_version };
  if (state?.status === 'checking') return { kind: 'checking' };
  return { kind: 'releases' };
}

/** The recovery window, from the third failed start on: why, what may fix it, and that the app keeps trying. */
function showRecovery(reason: string, output: string): void {
  const firstTime = lastFailure === null;
  lastFailure = { reason, output };
  if (firstTime) void updates?.check(false);
  const html = recoveryPage({
    reason,
    output,
    offer: recoveryOffer(updates?.current() ?? null),
    version: app.getVersion(),
    logFile: LOG_FILE,
  });
  if (!recovery || recovery.isDestroyed()) {
    recovery = new BrowserWindow({
      width: 640,
      height: 480,
      minWidth: 420,
      minHeight: 320,
      title: 'Ops Console could not start',
      webPreferences: { ...secure, javascript: false },
    });
    recovery.webContents.on('will-navigate', (event) => {
      event.preventDefault();
      const action = /^https:\/\/startup-recovery\.invalid\/(\w+)$/.exec(event.url)?.[1];
      if (action === 'retry') void supervisor?.restart();
      else if (action === 'copy' && lastFailure) {
        clipboard.writeText(
          recoveryDetails(app.getVersion(), process.platform, process.arch, lastFailure.reason, lastFailure.output),
        );
      } else if (action === 'quit') app.quit();
      else if (action === 'releases') void shell.openExternal(RELEASES_URL);
      else if (action === 'update' && updates) {
        if (updates.current().status === 'downloaded') updates.install();
        else void updates.download(true).then(() => updates?.install());
      }
    });
    recovery.on('closed', () => {
      recovery = null;
    });
  }
  void recovery.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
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
  daemonUp(running, page);
}

/** Help › Restart the Daemon: `ops-console stop`, then `start`, through the installed command. */
async function restartDaemon(): Promise<void> {
  const found = installed();
  if (found === null || DEV_UI !== null) return;
  const env = await startEnv();
  await new Promise<void>((resolve) => execFile(found.node, [found.entry, 'stop'], { env }, () => resolve()));
  const started = await runStart(found, env);
  const running = started.code === 0 ? await runningDaemon(BUSY_MS) : null;
  if (running) daemonUp(running);
  else showRecovery(`ops-console start exited ${started.code}.`, started.output);
}

/** Opens another machine's Pair page in a window of its own, once the operator confirms the address. */
async function pair(url: string): Promise<void> {
  const origin = new URL(url).origin;
  if (pairedThisRun.has(url)) {
    openConsoleWindow(origin, `${origin}/`);
    return;
  }
  const plain = origin.startsWith('http:');
  const lines = text();
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: fill(lines.pairQuestion, { origin }),
    detail: plain ? lines.pairPlainHttp : lines.pairSafe,
    buttons: [lines.pair, lines.cancel],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;
  pairedThisRun.add(url);
  if (paired?.add(origin)) buildMenu();
  openConsoleWindow(origin, url);
}

/** The paired consoles' windows, by their page, with the console's origin: only they open Preview tunnels. */
const consoleWindows = new Map<number, string>();
const previewTunnels = new PreviewTunnels();
let ticketAsks = 0;
const ticketWaits = new Map<number, (ticket: string | null) => void>();
const TICKET_WAIT_MS = 10_000;

/**
 * Another machine's console in a window: no desktop bridge but the Preview tunnel, and the same rule for links as the
 * main window. Its tunnels close with it.
 */
function openConsoleWindow(origin: string, url: string): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    webPreferences: { ...secure, preload: path.join(__dirname, 'tunnel-preload.cjs') },
  });
  const id = win.webContents.id;
  consoleWindows.set(id, origin);
  win.on('closed', () => {
    consoleWindows.delete(id);
    if (![...consoleWindows.values()].includes(origin)) previewTunnels.closeOrigin(origin);
  });
  guard(win, () => origin, false);
  void win.loadURL(url);
}

/** Asks a paired console's page for one Socket ticket; null when it has none or does not answer in time. */
function askTicket(sender: Electron.WebContents): Promise<string | null> {
  if (sender.isDestroyed()) return Promise.resolve(null);
  const id = ++ticketAsks;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ticketWaits.delete(id);
      resolve(null);
    }, TICKET_WAIT_MS);
    ticketWaits.set(id, (ticket) => {
      clearTimeout(timer);
      ticketWaits.delete(id);
      resolve(ticket);
    });
    sender.send(TUNNEL_TICKET_CHANNEL, id);
  });
}

/** A paired console's page opens a Preview tunnel to its machine's `port`; it opens the local address itself. */
function wireTunnels(): void {
  ipcMain.handle(TUNNEL_OPEN_CHANNEL, async (event, port: unknown) => {
    const origin = consoleWindows.get(event.sender.id);
    if (origin === undefined || new URL(event.senderFrame?.url ?? 'about:blank').origin !== origin) return null;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535)
      return { error: 'No such port.' };
    try {
      const local = await previewTunnels.open(origin, port, () => askTicket(event.sender));
      return { url: `http://localhost:${local}` };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.on(TUNNEL_TICKET_REPLY_CHANNEL, (event, id: unknown, ticket: unknown) => {
    if (!consoleWindows.has(event.sender.id) || typeof id !== 'number') return;
    ticketWaits.get(id)?.(typeof ticket === 'string' ? ticket : null);
  });
  app.on('before-quit', () => previewTunnels.closeAll());
}

let intercepting = false;

/**
 * While a Custom frontend is in use, the main window's session answers requests to the console's address itself: the
 * UI's files from the Custom frontend, everything else (the API, sockets, other hosts) from the network as before.
 */
function syncInterception(): void {
  const custom = frontend !== null && frontend.state().active.kind !== 'bundled';
  if (custom && !intercepting) {
    session.defaultSession.protocol.handle('http', async (request) => {
      const at = consoleAt;
      if (at !== null && frontend !== null && new URL(request.url).origin === at.origin) {
        const answer = await frontend.handle(request);
        if (answer !== null) return answer;
      }
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    });
    intercepting = true;
  } else if (!custom && intercepting) {
    session.defaultSession.protocol.unhandle('http');
    intercepting = false;
  }
}

/** The source changed, appeared or came back: the window reloads on it, and the View menu follows. */
function frontendChanged(): void {
  syncInterception();
  buildMenu();
  if (main && consoleAt !== null && !main.isDestroyed()) main.webContents.reloadIgnoringCache();
}

async function restoreFrontend(): Promise<void> {
  const problem = await frontend?.restore();
  if (problem) await dialog.showMessageBox({ type: 'warning', message: problem, buttons: [text().ok] });
}

/** View › Use Custom Frontend…: a small window of its own, modal to the main one, that runs no script. */
function openPicker(): void {
  const saved = frontend ? settings?.customFrontend : null;
  const initial = saved ? (saved.kind === 'folder' ? saved.path : saved.url) : '';
  const picker = new BrowserWindow({
    width: 560,
    height: 355,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: text().pickerTitle,
    ...(main ? { parent: main, modal: true } : {}),
    webPreferences: { ...secure, javascript: false },
  });
  const render = (value: string, error: string | null) =>
    void picker.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(pickerPage(value, error, text()))}`);
  picker.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') picker.close();
  });
  picker.webContents.on('will-navigate', (event) => {
    const asked = pickerAction(event.url);
    event.preventDefault();
    if (asked === null) {
      if (/^https:\/\//.test(event.url)) void shell.openExternal(event.url);
      return;
    }
    if (asked.action === 'cancel') {
      picker.close();
      return;
    }
    if (asked.action === 'browse') {
      void dialog.showOpenDialog(picker, { properties: ['openDirectory'] }).then((chosen) => {
        render(chosen.filePaths[0] ?? asked.value, null);
      });
      return;
    }
    void frontend
      ?.use(readChoice(asked.value), (question) => trust(picker, question))
      .then((used) => {
        if (used) picker.close();
      })
      .catch((error: Error) => render(asked.value, error.message));
  });
  render(initial, null);
}

async function trust(parent: BrowserWindow, question: TrustQuestion): Promise<boolean> {
  const strings = text();
  const lines = [
    question.url,
    ...(question.plainHttp ? [strings.trustPlainHttp] : []),
    strings.trustCompare,
    question.fingerprint,
  ];
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning',
    message: question.changed ? strings.trustChanged : strings.trustQuestion,
    detail: lines.join('\n\n'),
    buttons: [strings.cancel, strings.trustAndUse],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

function buildMenu(): void {
  const saved = settings?.customFrontend ?? null;
  const template = menuTemplate(
    process.platform,
    {
      openPage: showPage,
      checkForUpdates: checkByOperator,
      openExternal: (url) => void shell.openExternal(url),
      showDaemonLog: () => shell.showItemInFolder(LOG_FILE),
      restartDaemon: () => void restartDaemon(),
      openPairedConsole: (origin) => openConsoleWindow(origin, `${origin}/`),
      useCustomFrontend: openPicker,
      restoreBundledFrontend: () => void restoreFrontend(),
      pasteAsText: () => {
        const focused = BrowserWindow.getFocusedWindow();
        void Promise.resolve(clipboard.readText()).then((text) => focused?.webContents.insertText(String(text)));
      },
    },
    {
      pairedConsoles: paired?.list() ?? [],
      savedFrontend: saved === null ? null : saved.kind === 'folder' ? saved.path : saved.url,
      savedFrontendAvailable: frontend?.savedAvailable() ?? true,
    },
    text(),
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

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
  const policy = readUpdatePolicy();
  const blocker = updateBlocker({
    packaged: app.isPackaged,
    platform: process.platform,
    disabledByEnv: Boolean(process.env.OPS_CONSOLE_DISABLE_AUTO_UPDATE?.trim()),
    appImage: process.env.APPIMAGE,
    signed: builtSigned(),
    policy,
  });
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  let onProgress: ((percent: number) => void) | null = null;
  autoUpdater.on('download-progress', (progress) => onProgress?.(progress.percent));
  updates = new DesktopUpdates({
    updater: {
      configure: ({ channel, allowDowngrade, feedUrl }) => {
        const nightly = channel === ReleaseChannel.Nightly;
        if (feedUrl)
          autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl, channel: nightly ? 'nightly' : 'latest' });
        autoUpdater.channel = nightly ? 'nightly' : 'latest';
        autoUpdater.allowPrerelease = nightly;
        autoUpdater.allowDowngrade = allowDowngrade;
        autoUpdater.fullChangelog = nightly;
      },
      check: async () => {
        const result = await autoUpdater.checkForUpdates();
        if (!result?.isUpdateAvailable) return null;
        const notes = result.updateInfo.releaseNotes;
        return {
          version: result.updateInfo.version,
          notes:
            typeof notes === 'string'
              ? notes
              : Array.isArray(notes)
                ? notes.map((one) => one.note ?? '').join('\n\n')
                : null,
        };
      },
      download: async (progress) => {
        onProgress = progress;
        try {
          await autoUpdater.downloadUpdate();
        } finally {
          onProgress = null;
        }
      },
      install: () => autoUpdater.quitAndInstall(true, true),
    },
    version: app.getVersion(),
    blocker,
    policy,
    channel: {
      get: () => settings?.channel ?? ReleaseChannel.Stable,
      set: (channel) => settings?.update({ update_channel: channel }),
    },
    records: {
      install: {
        read: () => readJson('desktop-update-install.json'),
        write: (r) => writeJson('desktop-update-install.json', r),
      },
      download: {
        read: () => readJson('desktop-update-download.json'),
        write: (r) => writeJson('desktop-update-download.json', r),
      },
    },
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    metered: () => isMetered(process.platform),
    onState: (state) => {
      main?.webContents.send(UPDATES_STATE_CHANNEL, state);
      void report?.send();
      if (lastFailure) showRecovery(lastFailure.reason, lastFailure.output);
    },
    log: (line) => console.error(line),
  });
  updates.start();
  powerMonitor.on('resume', () => updates?.wake());
  report = new AppReport({
    console: () => consoleAt,
    fetch: (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
    state: () => updates?.current() ?? null,
    act: (action) => {
      if (action === DesktopAppAction.Check) void updates?.check(true);
      else if (action === DesktopAppAction.Download) void updates?.download(true);
      else updates?.install();
    },
    setInterval: (run, ms) => setInterval(run, ms),
    clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
    log: (line) => console.error(line),
  });
  report.start();
}

/** Where Check for Updates… shows the check: Settings › About, at the Desktop app's own version. */
const UPDATES_PAGE = '/settings?tab=about#desktop-app';

/**
 * Check for Updates…: always checks, and shows what it found in the console's own Settings › About, which follows the
 * check as it runs and offers Download or Restart.
 */
function checkByOperator(): void {
  if (!updates) return;
  showPage(UPDATES_PAGE);
  void updates.check(true);
}
