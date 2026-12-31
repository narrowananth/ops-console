import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  addressOrSearch,
  type BrowserClientMessage,
  type BrowserProfile,
  type BrowserState,
  ChromeState,
  type CookieSource,
  ErrorCode,
  type FindBody,
  type FindResult,
  type ImportCookiesBody,
  INCOGNITO_PROFILE,
  type OutputFile,
  type PatchTabBody,
  SESSION_PROFILE,
  SessionKind,
  type StagedFile,
  TabOpener,
} from '@ops-console/shared';
import type { BrowserContext, Cookie, Page } from 'playwright-core';
import type { WebSocket } from 'ws';
import { OutputFiles } from '../agent/output-files';
import { SessionsService } from '../agent/sessions.service';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { STORE, type Store } from '../db/store';
import { normalizeAddress } from './addresses';
import {
  BROWSER_OPTIONS,
  type BrowserOptions,
  chromeFrameworkMissing,
  chromeSandbox,
  DEFAULT_IDLE_MS,
  disableFeatures,
  dropOldChromes,
  findChrome,
  missingLibrary,
  openInDefaultBrowser,
  ownChrome,
  runningChromeVersions,
  runningProcesses,
  startFailure,
  stopCopies,
} from './browser-options';
import { BrowserProfiles, cookieKey } from './browser-profiles';
import { BrowserTab, type TabHooks } from './browser-tab';
import { CookieImporter, type ImportedCookie } from './cookie-import';
import { killOrphanChromes } from './orphans';
import { findInPage } from './page-find';
import { SELECT_BINDING, SELECT_MENU_SCRIPT, selectRequestSchema } from './select-menus';

const TITLE_POLL_MS = 2000;
/** A Chrome on a named profile hands its cookie changes to the profile's jar this often, and when it closes. */
const JAR_SYNC_MS = 15_000;

/** The start of a named profile's folder names. Its id is cut short because Windows limits the length of a path. */
const namedPrefix = (profileId: string): string => `named-${profileId.slice(0, 8)}-`;

/** The folder, under `browser/`, a Session's Chrome uses with this choice. */
function profileFolder(sessionId: string, choice: string): string {
  if (choice === SESSION_PROFILE) return sessionId;
  return choice === INCOGNITO_PROFILE ? `incognito-${sessionId}` : `${namedPrefix(choice)}${sessionId}`;
}

/** A cookie as a jar keeps it. */
const jarCookie = (cookie: Cookie): ImportedCookie => ({
  name: cookie.name,
  value: cookie.value,
  domain: cookie.domain,
  path: cookie.path,
  expires: cookie.expires,
  httpOnly: cookie.httpOnly,
  secure: cookie.secure,
  sameSite: cookie.sameSite,
});

/** A file name stamped with the time, as `recording-2026-12-22-14-05-09.webm`. */
const stamped = (prefix: string, extension: string, at = new Date()): string =>
  `${prefix}-${at.toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${extension}`;
/** Inspector windows one tab takes at once. */
const MAX_INSPECTORS = 3;
/**
 * Chrome with nothing the console shows: no updates, sync or background requests. Extensions stay on: Chrome's PDF
 * viewer is one, and without it a PDF link showed nothing.
 */
const LAUNCH_ARGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-default-apps',
  disableFeatures(),
  '--password-store=basic',
  // A headless screen is 1x and screencast frames never exceed it; 2x lets a Retina panel get 2x frames.
  '--force-device-scale-factor=2',
];
const CHROME_STOPPED = 'Chrome stopped. Close this tab and open a new one.';
const UPDATE_WAITING = 'Google Chrome has an update waiting. Relaunch Chrome, then try again.';

type Slot = {
  sessionId: string;
  /** Chrome's profile folder. */
  profile: string;
  /** The cookie jar: `session`, `incognito` or a named profile's id, as it was when the slot was made. */
  choice: string;
  /** What the jar of a named profile was last told, by cookie key; and the timer that tells it more. */
  seen: Map<string, string>;
  jarSync: NodeJS.Timeout | undefined;
  /** The launch in flight or done; null when no Chrome runs. */
  context: Promise<BrowserContext> | null;
  /** The page Chrome opens with, kept for the first tab. */
  spare: Page | undefined;
  tabs: BrowserTab[];
  /** Tabs being opened: not in `tabs` yet, and Chrome must not idle out under them. */
  opening: number;
  idle: NodeJS.Timeout | undefined;
  titles: NodeJS.Timeout | undefined;
  /** Set while the daemon closes this Chrome; the slot leaves the map when it is done. */
  stopping: Promise<void> | null;
  /** Chrome exited without being asked to. */
  crashed: boolean;
};

/** A Session's Chrome and tabs: one Chrome per Session, started on its first tab and closed after the idle time. */
@Injectable()
export class BrowserService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('browser');
  private readonly slots = new Map<string, Slot>();
  private readonly byId = new Map<string, BrowserTab>();
  private readonly idleMs: number;
  /** The Chrome that died for a missing library, and the versions running then: it is not tried again until they change. */
  private refusedWith: { executable: string; versions: string } | null = null;
  /** The sweep for Chromes an earlier daemon left behind. A Chrome starts after it, on a profile nothing holds. */
  private orphansEnded: Promise<unknown> = Promise.resolve();
  private readonly importer: CookieImporter;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(BROWSER_OPTIONS) private readonly options: BrowserOptions,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(BrowserProfiles) readonly profiles: BrowserProfiles,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
  ) {
    this.importer = new CookieImporter(options.cookieImport);
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  }

  onModuleInit(): void {
    this.sessions.onRemoved((id) => {
      this.profiles.forget(id);
      return this.dropSession(id);
    });
    // Not awaited: Windows lists its processes through PowerShell, and the port would open that much later.
    const chrome = findChrome(this.options.chromePath);
    this.orphansEnded = killOrphanChromes(this.dataDir)
      .then(() => dropOldChromes(chrome, this.dataDir))
      .catch((error: unknown) => this.logger.warn(`could not delete an old copy of Chrome: ${String(error)}`));
    // Begins the copy now, so it is ready by the time a tab opens.
    if (chrome !== null) void this.orphansEnded.then(() => ownChrome(chrome, this.dataDir));
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...[...this.slots.values()].map((slot) => this.stop(slot)), stopCopies(this.dataDir)]);
  }

  chrome(): ChromeState {
    return findChrome(this.options.chromePath) ? ChromeState.Ready : ChromeState.Missing;
  }

  /** The Session kinds that have a browser. */
  /** The agent's browser tools: a Session with a browser, Chrome installed, and Settings › Browser letting the agent in. */
  offers(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    const kind = session.kind;
    if (kind !== SessionKind.Repo && kind !== SessionKind.Anonymous) return false;
    return this.chrome() === ChromeState.Ready && this.profiles.agentAccess(session.repoId ?? null);
  }

  state(sessionId: string): BrowserState {
    this.requireKind(sessionId);
    return {
      chrome: this.chrome(),
      tabs: (this.slots.get(sessionId)?.tabs ?? []).map((tab) => tab.snapshot()),
      profile: this.profiles.choiceOf(sessionId),
    };
  }

  private requireKind(sessionId: string): void {
    const { kind } = this.sessions.get(sessionId);
    if (kind !== SessionKind.Repo && kind !== SessionKind.Anonymous) {
      throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'This Session has no browser');
    }
  }

  /** A tab by id, for a caller that holds only the id. Throws for an unknown one. */
  tab(tabId: string): BrowserTab {
    const tab = this.byId.get(tabId);
    if (!tab) throw new ApiError(404, ErrorCode.NotFound, 'no such tab');
    return tab;
  }

  known(tabId: string): boolean {
    return this.byId.has(tabId);
  }

  /** The Session's tabs in the order they opened. */
  tabsOf(sessionId: string): BrowserTab[] {
    return [...(this.slots.get(sessionId)?.tabs ?? [])];
  }

  private live(tabId: string): BrowserTab {
    const tab = this.tab(tabId);
    if (tab.dead)
      throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'Chrome stopped. Close this tab and open a new one.');
    this.touch(this.slotOf(tab));
    return tab;
  }

  private slotOf(tab: BrowserTab): Slot {
    const slot = this.slots.get(tab.state.session_id);
    if (!slot) throw new ApiError(404, ErrorCode.NotFound, 'no such tab');
    return slot;
  }

  /** What the address field typed, as an address: an http or https one, else a search with the picked engine. */
  private address(input: string): string {
    const address = normalizeAddress(addressOrSearch(input, this.profiles.setting()));
    if (address === null) throw new ApiError(422, ErrorCode.UrlNotAllowed, 'Only http and https addresses open here');
    return address;
  }

  /** The tab as the operator's address field would open it: any http or https address, or a search. */
  async openAddress(sessionId: string, input: string | undefined): Promise<BrowserTab> {
    const address = input === undefined ? null : this.address(input);
    const tab = await this.openTab(sessionId, TabOpener.Operator);
    if (address) void tab.load(address);
    return tab;
  }

  /** A new blank tab, starting the Session's Chrome when none runs. */
  async openTab(sessionId: string, openedBy: TabOpener): Promise<BrowserTab> {
    this.requireKind(sessionId);
    if (this.chrome() === ChromeState.Missing) {
      throw new ApiError(
        503,
        ErrorCode.ChromeMissing,
        'Google Chrome is needed. Install it, or set OPS_CONSOLE_CHROME_PATH.',
      );
    }
    const slot = await this.slotFor(sessionId);
    if (!slot.context) await this.refuseWhileUpdateWaits();
    slot.opening += 1;
    try {
      slot.context ??= this.launch(slot);
      const context = await slot.context;
      const page = slot.spare ?? (await context.newPage());
      slot.spare = undefined;
      return await this.adopt(slot, context, page, openedBy);
    } finally {
      slot.opening -= 1;
    }
  }

  private async slotFor(sessionId: string): Promise<Slot> {
    let slot = this.slots.get(sessionId);
    // A Chrome on its way out still holds the profile folder.
    while (slot?.stopping) {
      await slot.stopping;
      slot = this.slots.get(sessionId);
    }
    if (slot) return slot;
    const choice = this.profiles.choiceOf(sessionId);
    const fresh: Slot = {
      sessionId,
      // Incognito keeps nothing: its folder is made for the launch and deleted when Chrome closes.
      profile: path.join(this.dataDir, 'browser', profileFolder(sessionId, choice)),
      choice,
      seen: new Map(),
      jarSync: undefined,
      context: null,
      spare: undefined,
      tabs: [],
      opening: 0,
      idle: undefined,
      titles: undefined,
      stopping: null,
      crashed: false,
    };
    this.slots.set(sessionId, fresh);
    return fresh;
  }

  /**
   * Throws while Chrome has an update waiting: its app names a framework that is not on disk, or a launch died for a
   * missing library and the versions the running Chromes load have not changed since: Chrome was not relaunched. When the
   * original died, the console's copy still gets its try once it is ready.
   */
  private async refuseWhileUpdateWaits(): Promise<void> {
    const executable = findChrome(this.options.chromePath);
    if (executable === null) return;
    const waiting =
      (await chromeFrameworkMissing(executable)) ||
      (this.refusedWith !== null &&
        this.refusedWith.executable === (await ownChrome(executable, this.dataDir)) &&
        this.refusedWith.versions === (await this.chromes(executable)));
    if (waiting) throw new ApiError(503, ErrorCode.ChromeUpdateWaiting, UPDATE_WAITING);
    this.refusedWith = null;
  }

  /** The versions the operator's Chromes of this app run, the console's own headless ones left out. */
  private async chromes(executable: string): Promise<string> {
    // Only a macOS Chrome app names its framework versions; elsewhere there is nothing to compare.
    if (process.platform !== 'darwin') return '';
    const processes = await (this.options.processes ?? runningProcesses)().catch(() => []);
    const profiles = path.join(this.dataDir, 'browser');
    return runningChromeVersions(
      executable,
      processes,
      (command) => command.includes('--headless') || command.includes(profiles),
    );
  }

  /** Playwright loads with the first tab: its code takes over 100 ms of the daemon's thread to read. */
  private launch(slot: Slot): Promise<BrowserContext> {
    const fresh = this.orphansEnded.then(() =>
      slot.choice === INCOGNITO_PROFILE ? rm(slot.profile, { recursive: true, force: true }) : undefined,
    );
    const found = findChrome(this.options.chromePath);
    const started = fresh.then(() => (found === null ? undefined : ownChrome(found, this.dataDir)));
    return Promise.all([import('playwright-core'), started])
      .then(([{ chromium }, executablePath]) =>
        chromium.launchPersistentContext(slot.profile, {
          executablePath,
          headless: true,
          chromiumSandbox: chromeSandbox(),
          acceptDownloads: false,
          viewport: null,
          args: LAUNCH_ARGS,
        }),
      )
      .then(async (context) => {
        slot.crashed = false;
        slot.spare = context.pages()[0];
        context.on('close', () => this.onChromeExit(slot));
        await this.prepare(slot, context);
        return context;
      })
      .catch(async (error: unknown) => {
        slot.context = null;
        if (slot.tabs.length === 0) this.slots.delete(slot.sessionId);
        const message = error instanceof Error ? error.message : String(error);
        const executable = await started.catch(() => undefined);
        if (missingLibrary(message) && found !== null && executable !== undefined) {
          this.refusedWith = { executable, versions: await this.chromes(found) };
          throw new ApiError(503, ErrorCode.ChromeUpdateWaiting, UPDATE_WAITING);
        }
        throw new ApiError(503, ErrorCode.ChromeMissing, startFailure(error));
      });
  }

  /** What every page of the Session's Chrome gets: the select menus, and a named profile's cookies. */
  private async prepare(slot: Slot, context: BrowserContext): Promise<void> {
    await context.exposeBinding(SELECT_BINDING, async ({ page }, raw: unknown) => {
      const tab = slot.tabs.find((one) => one.page === page);
      const request = selectRequestSchema.safeParse(raw);
      return tab && request.success ? tab.selectMenu(request.data) : -1;
    });
    await context.addInitScript(SELECT_MENU_SCRIPT);
    if (slot.choice === SESSION_PROFILE || slot.choice === INCOGNITO_PROFILE) return;
    // A named profile's jar is the truth: what this folder kept from the last time is dropped.
    await context.clearCookies();
    const jar = await this.profiles.readJar(slot.choice);
    if (jar.length > 0) await context.addCookies(jar).catch(() => {});
    slot.seen = new Map(
      (await context.cookies()).map((cookie) => [cookieKey(cookie), JSON.stringify(jarCookie(cookie))]),
    );
    slot.jarSync = setInterval(() => void this.syncJar(slot).catch(() => {}), JAR_SYNC_MS);
    slot.jarSync.unref();
  }

  /** Hands the jar what this Chrome changed since it last looked, and takes what other Sessions put there meanwhile. */
  private async syncJar(slot: Slot): Promise<void> {
    if (slot.choice === SESSION_PROFILE || slot.choice === INCOGNITO_PROFILE) return;
    const context = await slot.context?.catch(() => null);
    if (!context) return;
    const now = (await context.cookies()).map(jarCookie);
    const keyed = new Map(now.map((cookie) => [cookieKey(cookie), JSON.stringify(cookie)]));
    const removed = [...slot.seen.keys()].filter((key) => !keyed.has(key));
    const changed = now.filter((cookie) => slot.seen.get(cookieKey(cookie)) !== keyed.get(cookieKey(cookie)));
    if (removed.length > 0 || changed.length > 0) await this.profiles.changeJar(slot.choice, removed, changed);
    const others = (await this.profiles.readJar(slot.choice)).filter(
      (cookie) => keyed.get(cookieKey(cookie)) !== JSON.stringify(cookie),
    );
    if (others.length > 0) await context.addCookies(others).catch(() => {});
    slot.seen = new Map(
      [...keyed, ...others.map((cookie) => [cookieKey(cookie), JSON.stringify(cookie)] as const)].map(([k, v]) => [
        k,
        v,
      ]),
    );
  }

  private readonly hooks: TabHooks = {
    changed: (sessionId) => this.store.emit('browser.tabs_changed', { session_id: sessionId }),
    closed: (tab, requested) => {
      // A recording ends with its tab: what it has is saved.
      if (tab.recording) void this.finishRecording(tab, 'The tab closed').catch(() => {});
      // Chrome announces its pages closing, then itself; wait for the second to tell a crash from `window.close()`.
      if (requested) this.remove(tab);
      else
        setImmediate(() =>
          this.slots.get(tab.state.session_id)?.crashed ? tab.die(CHROME_STOPPED) : this.remove(tab),
        );
    },
    popup: (opener, page) => {
      const slot = this.slots.get(opener.state.session_id);
      const context = page.context();
      // A popup that closes before it is adopted needs no tab.
      if (slot) void this.adopt(slot, context, page, TabOpener.Operator, true).catch(() => {});
    },
  };

  private async adopt(
    slot: Slot,
    context: BrowserContext,
    page: Page,
    openedBy: TabOpener,
    popup = false,
  ): Promise<BrowserTab> {
    const tab = await BrowserTab.open(context, page, slot.sessionId, openedBy, this.hooks, popup);
    // A new tab starts at Settings › Browser's size, zoom and color scheme.
    const setting = this.profiles.setting();
    const { preset, width } = setting.default_viewport;
    if (preset !== null || width !== null) await tab.setViewport(setting.default_viewport).catch(() => {});
    if (setting.default_zoom !== 1) await tab.setZoom(setting.default_zoom).catch(() => {});
    if (setting.default_appearance !== 'system') await tab.setAppearance(setting.default_appearance).catch(() => {});
    slot.tabs.push(tab);
    this.byId.set(tab.id, tab);
    this.touch(slot);
    this.hooks.changed(slot.sessionId);
    return tab;
  }

  private remove(tab: BrowserTab): void {
    const slot = this.slots.get(tab.state.session_id);
    if (!this.byId.delete(tab.id) || !slot) return;
    slot.tabs = slot.tabs.filter((t) => t !== tab);
    tab.closeViewers();
    this.hooks.changed(slot.sessionId);
    // Chrome stays for the next tab until the idle time ends it.
    if (slot.tabs.length === 0 && !slot.stopping) this.touch(slot);
    this.pollTitles(slot);
  }

  /**
   * A page can change its own title and icon, and nothing announces it: tabs are read on a timer while a viewer is
   * attached.
   */
  private pollTitles(slot: Slot): void {
    const watched = slot.tabs.some((tab) => tab.viewers.size > 0);
    if (watched && !slot.titles) {
      slot.titles = setInterval(() => {
        for (const tab of slot.tabs) void tab.pollTitleAndIcon();
      }, TITLE_POLL_MS);
      slot.titles.unref();
    } else if (!watched && slot.titles) {
      clearInterval(slot.titles);
      slot.titles = undefined;
    }
  }

  private onChromeExit(slot: Slot): void {
    if (slot.stopping) return;
    slot.crashed = true;
    slot.context = null;
    slot.spare = undefined;
    clearInterval(slot.titles);
    slot.titles = undefined;
    for (const tab of slot.tabs) tab.die(CHROME_STOPPED);
  }

  /** Closes the Session's Chrome and drops its tabs; the profile folder stays while the Session still uses it. */
  private stop(slot: Slot): Promise<void> {
    slot.stopping ??= (async () => {
      clearTimeout(slot.idle);
      clearInterval(slot.titles);
      clearInterval(slot.jarSync);
      for (const tab of slot.tabs) tab.closing = true;
      try {
        for (const tab of slot.tabs)
          if (tab.recording) await this.finishRecording(tab, 'Chrome closed').catch(() => {});
        await this.syncJar(slot).catch(() => {});
        const context = await slot.context?.catch(() => null);
        await context?.close().catch(() => {});
      } finally {
        for (const tab of [...slot.tabs]) this.remove(tab);
        this.slots.delete(slot.sessionId);
        if (slot.choice === INCOGNITO_PROFILE) await rm(slot.profile, { recursive: true, force: true }).catch(() => {});
        await this.dropUnused(slot.sessionId).catch(this.logKept);
      }
    })();
    return slot.stopping;
  }

  /** A folder Windows still holds stays until the Session's Chrome closes again; the change that dropped it stands. */
  private readonly logKept = (error: unknown): void => {
    this.logger.warn(`a cookie profile's folder could not be deleted: ${String(error)}`);
  };

  /** Deletes the Session's folders of named profiles it does not use now, and the cookies in them. */
  private dropUnused(sessionId: string): Promise<void> {
    const used = profileFolder(sessionId, this.profiles.choiceOf(sessionId));
    return this.dropFolders((name) => name.startsWith('named-') && name.endsWith(sessionId) && name !== used);
  }

  private async dropFolders(gone: (name: string) => boolean): Promise<void> {
    const root = path.join(this.dataDir, 'browser');
    const names = (await readdir(root).catch(() => [])).filter(gone);
    await Promise.all(names.map((name) => rm(path.join(root, name), { recursive: true, force: true, maxRetries: 3 })));
  }

  /** Counts as activity: restarts the idle clock. */
  private touch(slot: Slot): void {
    clearTimeout(slot.idle);
    slot.idle = setTimeout(() => {
      const watched =
        slot.opening > 0 ||
        slot.tabs.some((tab) => tab.viewers.size > 0 || tab.inspectorCount > 0 || tab.agentBusy || tab.recording);
      if (watched) this.touch(slot);
      else void this.stop(slot);
    }, this.idleMs);
    slot.idle.unref();
  }

  /** Marks activity on a Session's Chrome, for the agent's calls. */
  activity(sessionId: string): void {
    const slot = this.slots.get(sessionId);
    if (slot) this.touch(slot);
  }

  // REST

  async patch(tabId: string, body: PatchTabBody): Promise<BrowserTab> {
    const tab = this.live(tabId);
    if (body.dialog) await tab.answerDialog(body.dialog.accept, body.dialog.prompt_text);
    if (body.take_control !== undefined) tab.takeControl(body.take_control);
    if (body.viewport) await tab.setViewport(body.viewport);
    if (body.zoom !== undefined) await tab.setZoom(body.zoom);
    if (body.appearance) await tab.setAppearance(body.appearance);
    if (body.url !== undefined) void tab.load(this.address(body.url));
    if (body.action) await tab.act(body.action);
    return tab;
  }

  /** Finds text in the page and marks each match; null clears the marks. */
  async find(tabId: string, body: FindBody | null): Promise<FindResult> {
    const tab = this.live(tabId);
    if (tab.state.dialog) throw new ApiError(409, ErrorCode.DialogOpen, 'Answer the page’s dialog first');
    return findInPage(tab.page, body);
  }

  /** The page as a JPEG at its CSS size, as the agent sees it. */
  async screenshot(tabId: string): Promise<Buffer> {
    const tab = this.live(tabId);
    return Buffer.from(await tab.capture(), 'base64');
  }

  /** Keeps a picture of the page, as given or as the page is now, in the Session's Output files. */
  async saveScreenshot(tabId: string, image?: { bytes: Buffer; type: 'png' | 'jpeg' }): Promise<OutputFile> {
    const tab = this.live(tabId);
    const bytes = image?.bytes ?? Buffer.from(await tab.capture(), 'base64');
    const name = stamped('screenshot', image?.type === 'png' ? 'png' : 'jpg');
    return this.saveFile(tab.state.session_id, name, bytes);
  }

  private async saveFile(sessionId: string, name: string, bytes: Uint8Array): Promise<OutputFile> {
    const file = await this.outputs.write(sessionId, name, bytes);
    this.store.emit('browser.file_saved', { session_id: sessionId, name });
    return file;
  }

  async startRecording(tabId: string): Promise<void> {
    const tab = this.live(tabId);
    const setting = this.profiles.setting();
    await tab.startRecording({ fps: setting.recording_fps, showInput: setting.recording_show_input }, () => {
      void this.finishRecording(tab, 'The recording reached 50 MB').catch(() => {});
    });
  }

  /** Ends the tab's recording and keeps it in the Session's Output files. */
  async stopRecording(tabId: string): Promise<OutputFile> {
    return this.finishRecording(this.tab(tabId), null);
  }

  /** `reason` is set when the recording ended on its own; the viewers are told where it went. */
  private async finishRecording(tab: BrowserTab, reason: string | null): Promise<OutputFile> {
    const startedAt = tab.state.recording?.started_at;
    const bytes = await tab.stopRecording();
    const file = await this.saveFile(
      tab.state.session_id,
      stamped('recording', 'webm', startedAt ? new Date(startedAt) : new Date()),
      bytes,
    );
    if (reason) tab.announce({ type: 'recording_saved', name: file.name, size: file.size, reason });
    return file;
  }

  // Cookie profiles

  /**
   * Moves the Session to another cookie jar. Its Chrome closes with its tabs, so the next tab starts on the new jar;
   * a recording running then is saved first. The cookies of a named profile it leaves go with that profile's folder.
   */
  async chooseProfile(sessionId: string, choice: string): Promise<void> {
    this.requireKind(sessionId);
    if (this.profiles.choiceOf(sessionId) === choice) return;
    this.profiles.choose(sessionId, choice);
    const slot = this.slots.get(sessionId);
    if (slot) await this.stop(slot);
    await this.dropUnused(sessionId).catch(this.logKept);
    this.store.emit('browser.tabs_changed', { session_id: sessionId });
  }

  listProfiles(): Promise<BrowserProfile[]> {
    return this.profiles.list();
  }

  /** Deletes a named profile: the Sessions on it close their Chrome and go back to their own cookies. */
  async removeProfile(profileId: string): Promise<void> {
    const moved = await this.profiles.remove(profileId);
    // A Session that only follows the default has no choice of its own, but its Chrome may run on the profile.
    const running = [...this.slots.values()].filter((slot) => slot.choice === profileId).map((slot) => slot.sessionId);
    for (const sessionId of new Set([...moved, ...running])) {
      const slot = this.slots.get(sessionId);
      if (slot) await this.stop(slot);
      this.store.emit('browser.tabs_changed', { session_id: sessionId });
    }
    await this.dropFolders((name) => name.startsWith(namedPrefix(profileId))).catch(this.logKept);
  }

  /** Empties a named profile's jar, and the Chromes that use it now. */
  async clearProfile(profileId: string): Promise<void> {
    this.profiles.require(profileId);
    for (const slot of this.slots.values()) {
      if (slot.choice !== profileId) continue;
      const context = await slot.context?.catch(() => null);
      await context?.clearCookies().catch(() => {});
      slot.seen = new Map();
    }
    await this.profiles.saveJar(profileId, []);
  }

  cookieSources(): Promise<CookieSource[]> {
    return this.importer.sources();
  }

  /** Copies a browser's cookies on this machine into a named profile, and into the Chromes that use it now. */
  async importCookies(profileId: string, body: ImportCookiesBody): Promise<{ imported: number }> {
    this.profiles.require(profileId);
    const cookies = await this.importer.read(body.source, body.domains);
    await this.profiles.addToJar(profileId, cookies);
    for (const slot of this.slots.values()) {
      if (slot.choice !== profileId) continue;
      const context = await slot.context?.catch(() => null);
      await context?.addCookies(cookies).catch(() => {});
    }
    return { imported: cookies.length };
  }

  async stageFile(tabId: string, name: string, body: Readable): Promise<StagedFile> {
    return this.live(tabId).stageFile(name, body);
  }

  async chooseFiles(tabId: string, ids: string[]): Promise<void> {
    await this.live(tabId).chooseFiles(ids);
  }

  async close(tabId: string): Promise<void> {
    const tab = this.tab(tabId);
    if (tab.dead) return this.remove(tab);
    tab.closing = true;
    await tab.page.close();
  }

  async openExternal(tabId: string): Promise<void> {
    const { url } = this.tab(tabId).state;
    if (!url) throw new ApiError(409, ErrorCode.NothingLoaded, 'This tab has no page loaded');
    if (!/^https?:\/\//.test(url))
      throw new ApiError(422, ErrorCode.UrlNotAllowed, 'Only http and https addresses open outside');
    await (this.options.openExternal ?? openInDefaultBrowser)(url);
  }

  /** Closes the Session's Chrome and deletes its cookies and storage, and empties the named profile it uses. */
  async clear(sessionId: string): Promise<void> {
    this.requireKind(sessionId);
    const choice = this.profiles.choiceOf(sessionId);
    await this.dropSession(sessionId);
    if (choice !== SESSION_PROFILE && choice !== INCOGNITO_PROFILE) await this.clearProfile(choice);
  }

  private async dropSession(sessionId: string): Promise<void> {
    const slot = this.slots.get(sessionId);
    if (slot) await this.stop(slot);
    await this.dropFolders((name) => name.endsWith(sessionId));
  }

  // Stream

  async attach(tabId: string, viewer: WebSocket, size?: { width: number; height: number; dpr: number }): Promise<void> {
    const tab = this.live(tabId);
    const slot = this.slotOf(tab);
    // The viewer joins the tab at once; the title poll must not wait for the first frame to be taken.
    const attaching = tab.attach(viewer, size);
    this.pollTitles(slot);
    await attaching;
  }

  async detach(tabId: string, viewer: WebSocket): Promise<void> {
    const tab = this.byId.get(tabId);
    if (!tab) return;
    await tab.detach(viewer);
    const slot = this.slots.get(tab.state.session_id);
    if (slot) {
      this.touch(slot);
      this.pollTitles(slot);
    }
  }

  /** The status that refuses an Inspector window's attach, or null when it may attach. */
  inspectorRefusal(tabId: string): 404 | 409 | 429 | null {
    const tab = this.byId.get(tabId);
    if (!tab) return 404;
    if (tab.dead) return 409;
    return tab.inspectorCount >= MAX_INSPECTORS ? 429 : null;
  }

  /** Opens an Inspector window's line to the tab: DevTools' protocol, through a session of its own. */
  inspect(tabId: string, window: WebSocket): void {
    this.live(tabId).inspect(window);
  }

  async input(tabId: string, viewer: WebSocket, message: BrowserClientMessage): Promise<void> {
    await this.live(tabId).input(viewer, message);
  }
}
