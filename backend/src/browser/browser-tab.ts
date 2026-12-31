import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  type BrowserClientMessage,
  type BrowserServerMessage,
  ErrorCode,
  FILL_VIEWPORT,
  frameHeader,
  MAX_ZOOM,
  MIN_ZOOM,
  type Tab,
  TabAction,
  type TabOpener,
  VIEWPORT_PRESETS,
  type Viewport,
} from '@ops-console/shared';
import type { BrowserContext, CDPSession, Dialog, FileChooser, Page, Request } from 'playwright-core';
import { WebSocket } from 'ws';
import { ApiError, validationFailed } from '../common/errors';
import { closedFrames, frameRefusal, isLoopbackHost, noteFrame, refusal } from './addresses';
import { ElementPicker } from './element-picker';
import { InspectorRelay } from './inspector-relay';
import { jpegSize } from './jpeg-size';
import { dropFiles, fillFocusedFileField, readSelection, stageFiles } from './page-transfer';
import type { SelectRequest } from './select-menus';
import { TabRecorder } from './tab-recorder';

const RING = 200;
const MAX_HOSTS = 50;
/** The panel's frames: small, since the page changes under them all the time. */
const FRAME_QUALITY = 60;
/** What the agent reads in a screenshot. */
const SHOT_QUALITY = 70;
/** A viewer this far behind misses frames instead of queueing them. */
const MAX_BUFFERED = 1_000_000;
/** A frame is acknowledged once its viewers took it, or after this long, so one stalled viewer cannot freeze the rest. */
const ACK_WAIT_MS = 250;
/** A screenshot Chrome does not answer must not hold the queue that sizes the page. */
const STILL_WAIT_MS = 3000;
/** A page whose script waits on a dialog does not say whose it is. */
const OWNER_WAIT_MS = 1000;
/** A page that is busy or crashed answers nothing, and must not hold the load that shows it. */
const PAGE_WAIT_MS = 3000;
/** After a size change, Chrome sends a frame of the new size within a few tens of ms; the next size waits this long for it. */
const FRAME_WAIT_MS = 100;
/** A page that sent no frame of its newest size this long after it was set gets a screenshot of it. */
const SETTLE_MS = 150;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not answer')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
/** Frames on their way to viewers at once, at most, on a fast line. */
const MAX_FRAME_WINDOW = 4;
/** A frame its viewers took this fast widens the window; one this slow closes it to one. */
const FAST_FRAME_MS = 30;
const SLOW_FRAME_MS = 120;

/** The frames that may be on their way at once after one took `ms` to go out. */
export function nextFrameWindow(window: number, ms: number): number {
  if (ms <= FAST_FRAME_MS) return Math.min(MAX_FRAME_WINDOW, window + 1);
  if (ms >= SLOW_FRAME_MS) return 1;
  return window;
}

/** A page that crashes again this soon after reloading by itself stays crashed. */
const CRASH_WINDOW_MS = 60_000;
/** Navigation events that arrive together are read once. */
const READ_WAIT_MS = 150;
type Fill = { width: number; height: number; dpr: number };
/** Until a viewer reports its size. */
const FILL_SIZE: Fill = { width: 1280, height: 800, dpr: 1 };

export type ConsoleEntry = { type: string; text: string };
export type NetworkEntry = { method: string; url: string; status: number | null };

export type TabHooks = {
  changed(sessionId: string): void;
  /** `requested` is false when the page closed itself or Chrome went away. */
  closed(tab: BrowserTab, requested: boolean): void;
  popup(opener: BrowserTab, page: Page): void;
};

type MouseMessage = Extract<BrowserClientMessage, { type: 'mouse' }>;
const CDP_BUTTONS = { none: 0, left: 1, right: 2, middle: 4 } as const;
const KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ' ': 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};
const MOUSE_TYPES = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' } as const;
const keyCode = (key: string): number => KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);

const push = <T>(ring: T[], item: T): void => {
  ring.push(item);
  if (ring.length > RING) ring.shift();
};

/** An argument of a console call as text, as Playwright writes it. */
function printed(arg: {
  type: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: { properties: { name: string; value?: string }[] };
}): string {
  if ('value' in arg) return String(arg.value);
  if (arg.description === 'Object' && arg.preview) {
    return `{${arg.preview.properties.map(({ name, value }) => `${name}: ${value}`).join(', ')}}`;
  }
  return arg.unserializableValue ?? arg.description ?? arg.type;
}

/** A history entry the operator can go to: the blank page a tab starts on is not one. */
const isPage = (entry: { url: string }): boolean => entry.url !== 'about:blank';

const MODIFIER_LABELS: [number, string][] = [
  [2, 'Ctrl'],
  [1, 'Alt'],
  [8, 'Shift'],
  [4, 'Cmd'],
];
const NAMED_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

/**
 * What a recording shows for a key press: a shortcut or a named key, such as `Cmd+K` or `Enter`. Plain typing shows
 * nothing, so a recording does not spell out what was typed.
 */
export function keyLabel(message: { key: string; modifiers: number }): string | null {
  const held = MODIFIER_LABELS.filter(([bit]) => message.modifiers & bit).map(([, name]) => name);
  const chord = held.some((name) => name !== 'Shift');
  if (!chord && !NAMED_KEYS.has(message.key)) return null;
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(message.key)) return null;
  const key = message.key.length === 1 ? message.key.toUpperCase() : message.key.replace(/^Arrow/, '');
  return [...held, key].join('+');
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the operator reads when a page fails to load; null for a navigation that was only replaced by another. */
function describeFailure(text: string, url: string): string | null {
  if (/ERR_ABORTED|interrupted by another navigation/.test(text)) return null;
  const address = URL.canParse(url) ? new URL(url) : null;
  if (/ERR_CONNECTION_REFUSED/.test(text)) {
    const port = address?.port || (address?.protocol === 'https:' ? '443' : '80');
    return `Nothing is listening on :${port}`;
  }
  if (/ERR_NAME_NOT_RESOLVED/.test(text)) return `Could not find ${address?.hostname ?? 'that host'}`;
  if (/Timeout/.test(text)) return 'The page took too long to load';
  return (
    /net::(ERR_[A-Z_]+)/.exec(text)?.[1] ?? text.replace(/^page\.\w+: /, '').split('\n')[0] ?? 'The page failed to load'
  );
}

const conflict = (message: string): ApiError => new ApiError(409, ErrorCode.InvalidState, message);

/**
 * The size, scale and touch mode a viewport asks for; `fill` is the panel's own size and pixel ratio. Zoom works as
 * Chrome's does: the page gets fewer CSS pixels, each drawn larger, so the frame keeps its device pixels.
 */
export function effective(viewport: Viewport, fill: Fill, zoom = 1) {
  const preset = VIEWPORT_PRESETS.find((p) => p.id === viewport.preset);
  const base =
    preset ??
    (viewport.width && viewport.height
      ? { width: viewport.width, height: viewport.height, scale: viewport.scale }
      : null);
  const zoomed = (width: number, height: number, scale: number, mobile: boolean) => ({
    width: Math.max(1, Math.round(width / zoom)),
    height: Math.max(1, Math.round(height / zoom)),
    scale: scale * zoom,
    mobile,
  });
  if (!base) return zoomed(fill.width, fill.height, fill.dpr, false);
  const [width, height] = viewport.rotated ? [base.height, base.width] : [base.width, base.height];
  return zoomed(width, height, base.scale, /^(iphone|pixel)/.test(viewport.preset ?? ''));
}

/** A viewport is a known preset, or a width and height, or neither (Fill). */
function checkViewport(viewport: Viewport): void {
  if (viewport.preset !== null) {
    if (!VIEWPORT_PRESETS.some((p) => p.id === viewport.preset)) throw validationFailed('unknown viewport preset');
  } else if ((viewport.width === null) !== (viewport.height === null)) {
    throw validationFailed('a custom viewport needs a width and a height');
  }
}

/** One page of a Session's Chrome: its state, what it logged, who watches it, and how input reaches it. */
export class BrowserTab {
  readonly id = randomUUID();
  readonly state: Tab;
  /** What the agent may read of the console and the requests: nothing an outside page or frame logged or asked for. */
  readonly consoleEntries: ConsoleEntry[] = [];
  readonly networkEntries: NetworkEntry[] = [];
  readonly viewers = new Set<WebSocket>();
  /** Inspector windows attached; each holds a CDP session of its own. */
  private readonly inspectors = new Set<InspectorRelay>();
  /** Set when the daemon closes the page, so its close event is not a script's `window.close()` or a crash. */
  closing = false;
  dead = false;
  private agentCalls = 0;
  private lastCrash = 0;
  /** Frames sent and not yet taken by every viewer, and how many may be. */
  private inFlight = 0;
  private frameWindow = 1;
  private buttons = 0;
  /** The page's CSS size and the device scale its frames are drawn at. */
  private size = { width: FILL_SIZE.width, height: FILL_SIZE.height, scale: FILL_SIZE.dpr };
  private fill = FILL_SIZE;
  /** Screenshots and size changes take turns: a screenshot restores the size it found when it finishes. */
  private sizing: Promise<unknown> = Promise.resolve();
  private lastInput: WebSocket | null = null;
  /** The size of a viewer that just took the tab, held until its first press, release, wheel or key has gone to the page it saw. */
  private takeover: Fill | null = null;
  private readonly viewerSizes = new Map<WebSocket, Fill>();
  private screencasting = false;
  /** Counts size changes; `framedSeq` is the one the newest frame sent to viewers was taken at, -1 since a crop. */
  private sizeSeq = 0;
  private framedSeq = 0;
  private settling: NodeJS.Timeout | undefined;
  /** An element pick took a crop, and no still has been taken since. */
  private cropped = false;
  private touch: boolean | null = null;
  /** Resolvers of the turns that wait for the next frame of the page's size. */
  private frameWaiters: (() => void)[] = [];
  /** The size turn that has not started yet, if any: it reads the newest size when it runs, so sizes asked meanwhile share it. */
  private metricsTurn: Promise<void> | null = null;
  private reading: NodeJS.Timeout | undefined;
  private inputQueue: Promise<void> = Promise.resolve();
  private moveQueued = false;
  /** The newest mouse move not yet sent: moves arriving while one is in flight replace each other. */
  private nextMove: MouseMessage | null = null;
  private blankOwner = '';
  /** The newest blank document the console itself put in the tab, as Chrome names it. */
  private ownBlank = '';
  /** Resolves once `liveUrl` is known for the blank page shown now. */
  blankRead: Promise<void> = Promise.resolve();
  private readonly requests = new WeakMap<Request, NetworkEntry>();
  private readonly picker: ElementPicker;

  private constructor(
    readonly page: Page,
    private readonly cdp: CDPSession,
    sessionId: string,
    openedBy: TabOpener,
    private readonly hooks: TabHooks,
  ) {
    this.state = {
      id: this.id,
      session_id: sessionId,
      url: '',
      title: '',
      favicon: null,
      loading: false,
      can_back: false,
      can_forward: false,
      viewport: { ...FILL_VIEWPORT },
      opened_by: openedBy,
      error: null,
      called_hosts: [],
      agent_active: false,
      file_chooser: null,
      zoom: 1,
      appearance: 'system',
      dialog: null,
      control: null,
      recording: null,
    };
    this.picker = new ElementPicker({
      cdp,
      size: () => this.size,
      turn: (work) => {
        this.cropped = true;
        this.framedSeq = -1;
        return this.turn(work).finally(() => this.settle());
      },
    });
    this.listen();
  }

  static async open(
    context: BrowserContext,
    page: Page,
    sessionId: string,
    openedBy: TabOpener,
    hooks: TabHooks,
    popup = false,
  ): Promise<BrowserTab> {
    const tab = new BrowserTab(page, await context.newCDPSession(page), sessionId, openedBy, hooks);
    await tab.applyMetrics();
    if (page.url() === 'about:blank') {
      // No page opened a tab the console has just made, so none can write in it.
      if (!popup) tab.ownBlank = (await tab.document()).loaderId;
      tab.readBlankOwner();
    } else {
      // A window a page opened may have loaded before the tab listened to it.
      if (!page.url().startsWith('chrome-error:')) tab.set({ url: page.url() });
      tab.refresh();
    }
    await tab.blankRead;
    return tab;
  }

  /** The address of the page shown now; for a blank page, the origin that can write in it, empty when none can. */
  get liveUrl(): string {
    const url = this.page.url();
    if (url === 'about:blank') return this.blankOwner;
    return url.startsWith('chrome-error:') ? '' : url;
  }

  /** Asks whose blank page this is. Pages can follow each other fast, so only the newest answer counts. */
  private readBlankOwner(): void {
    this.blankOwner = 'about:blank';
    const read = within(OWNER_WAIT_MS, this.whoseBlank()).then(
      (owner) => {
        if (this.blankRead === read) this.blankOwner = owner;
      },
      () => {},
    );
    this.blankRead = read;
  }

  /**
   * A page can write in a blank window it opened or emptied, so the window counts as that page's. A `data:` page names
   * no origin and can do the same: a blank page without one is free only when it is the console's own.
   */
  private async whoseBlank(): Promise<string> {
    const { id, loaderId } = await this.document();
    if (loaderId === this.ownBlank) return '';
    // Read in a world of its own, where the page's script cannot change the answer.
    const { executionContextId: contextId } = await this.cdp.send('Page.createIsolatedWorld', {
      frameId: id,
      worldName: 'ops-console',
    });
    const { result } = await this.cdp.send('Runtime.evaluate', { expression: 'String(origin)', contextId });
    return result.value === 'null' ? 'about:blank' : result.value;
  }

  /** The document the tab shows now, as Chrome names it. */
  private async document(): Promise<{ id: string; loaderId: string }> {
    return (await this.cdp.send('Page.getFrameTree')).frameTree.frame;
  }

  snapshot(): Tab {
    return { ...this.state, viewport: { ...this.state.viewport }, called_hosts: [...this.state.called_hosts] };
  }

  /** Applies a change and tells watchers when something differs. */
  private set(patch: Partial<Tab>): void {
    const differs = Object.entries(patch).some(([key, value]) => this.state[key as keyof Tab] !== value);
    if (!differs) return;
    Object.assign(this.state, patch);
    this.changed();
  }

  private changed(): void {
    this.send({ type: 'tab', tab: this.snapshot() });
    this.hooks.changed(this.state.session_id);
  }

  private listen(): void {
    const { page } = this;
    page.on('request', (request) => this.onRequest(request));
    page.on('response', (response) => {
      const entry = this.requests.get(response.request());
      if (entry) entry.status = response.status();
    });
    page.on('requestfailed', (request) => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      const message = describeFailure(request.failure()?.errorText ?? '', request.url());
      this.set({ loading: false, ...(message ? { url: request.url(), error: message } : {}) });
    });
    page.on('framenavigated', (frame) => {
      noteFrame(frame);
      if (frame !== page.mainFrame()) return;
      this.closeMenus();
      if (page.url().startsWith('chrome-error:')) return;
      this.set({ url: page.url() === 'about:blank' ? '' : page.url(), error: null });
      if (page.url() === 'about:blank') this.readBlankOwner();
      this.refresh();
    });
    page.on('domcontentloaded', () => this.refresh());
    page.on('load', () => {
      this.set({ loading: false });
      this.refresh();
    });
    // These two hear every frame and do not say which one spoke.
    page.on('console', (message) => this.log(false, message.type(), message.text()));
    page.on('pageerror', (error) => this.log(false, 'error', error.message));
    // An outside frame runs in a process of its own, and this session hears only the page's process.
    this.cdp.on('Runtime.consoleAPICalled', ({ type, args }) => this.log(true, type, args.map(printed).join(' ')));
    this.cdp.on('Runtime.exceptionThrown', ({ exceptionDetails: { exception, text } }) =>
      this.log(true, 'error', exception ? (printed(exception).split('\n    at ', 1)[0] ?? text) : text),
    );
    this.cdp.on('Log.entryAdded', ({ entry }) => this.log(true, entry.level, entry.text));
    for (const domain of ['Page.enable', 'Runtime.enable', 'Log.enable'] as const)
      void this.cdp.send(domain).catch(() => {});
    page.on('dialog', async (dialog) => {
      // The page's script waits on it, as in a browser, until the operator or the agent answers.
      const kind = dialog.type();
      // The page being left may raise more as its script runs on: the navigation would wait on them.
      if (this.leaving) {
        void dialog.dismiss().catch(() => {});
        return;
      }
      if (kind !== 'alert' && kind !== 'confirm' && kind !== 'prompt' && kind !== 'beforeunload') {
        void dialog.dismiss().catch(() => {});
        return;
      }
      this.pendingDialog = dialog;
      this.dialogRefusal = closedFrames(page).length > 0 ? await this.readDialogFrame() : null;
      if (this.pendingDialog !== dialog) return;
      this.set({ dialog: { kind, message: dialog.message(), default_value: dialog.defaultValue() } });
      for (const shown of this.dialogWaiters.splice(0)) shown();
    });
    page.on('filechooser', (chooser) => {
      this.chooser = chooser;
      this.set({ file_chooser: { multiple: chooser.isMultiple() } });
    });
    page.on('download', (download) =>
      this.send({ type: 'dialog', kind: 'download', message: `Download refused: ${download.suggestedFilename()}` }),
    );
    page.on('crash', () => this.onCrash());
    page.on('popup', (popup) => this.hooks.popup(this, popup));
    page.on('close', () => {
      this.closeMenus();
      this.pendingDialog = null;
      clearTimeout(this.reading);
      clearTimeout(this.settling);
      for (const dir of [...this.chosenDirs, ...(this.staged ? [this.staged.dir] : [])]) {
        void rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      this.hooks.closed(this, this.closing);
    });
    this.cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      // A screenshot with a clip, such as an element pick's crop, resizes the view while it is taken, and Chrome sends a
      // frame of that size. Drawn under the page's size it would show as the crop, magnified. The frame's own pixels
      // tell, since its metadata can lag the view on a slow machine: only a frame at the page's size goes out.
      // Chrome scales a frame by its own rounding, a few pixels off the page's size (1277 for 1280); a crop is far off.
      const pixels = jpegSize(data);
      const { width, height, scale } = this.size;
      const near = (got: number, want: number) => Math.abs(got - want) <= Math.max(2, want * 0.02);
      const ofPage = pixels === null || (near(pixels.width, width * scale) && near(pixels.height, height * scale));
      if (ofPage) {
        this.framedSeq = this.sizeSeq;
        for (const release of this.frameWaiters.splice(0)) release();
      }
      const ack = () => this.cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      if (!ofPage) {
        void ack();
        // Chrome counts it as the page's newest frame, so the still after a crop waits for it. One still per crop: the
        // frames of a still cannot ask for the next.
        if (this.cropped) {
          this.framedSeq = -1;
          this.settle();
        }
        return;
      }
      // Chrome sends the next frame after this ack, so a slow viewer slows the page down instead of queueing frames. On a
      // fast line a few frames may be on their way at once: the window grows while viewers take frames quickly and
      // drops to one when they lag.
      this.recorder?.frame(data, this.size);
      const sent = Date.now();
      this.inFlight += 1;
      const taken = this.sendFrame(data).then(() => {
        this.inFlight -= 1;
        this.frameWindow = nextFrameWindow(this.frameWindow, Date.now() - sent);
      });
      void (this.inFlight <= this.frameWindow ? Promise.resolve() : taken).then(ack);
    });
  }

  /** Keeps a console entry from one of the two sources: the page's own process while the page holds an outside frame. */
  private log(ownProcess: boolean, type: string, text: string): void {
    if (refusal(this.liveUrl) !== null || closedFrames(this.page).length > 0 !== ownProcess) return;
    push(this.consoleEntries, { type, text });
  }

  /** True for a load of an outside page, and for what an outside page or frame asks for. */
  private fromOutside(request: Request): boolean {
    const load = request.isNavigationRequest();
    if (load && refusal(request.url()) !== null) return true;
    if (load && request.frame() === this.page.mainFrame()) return false;
    return refusal(this.liveUrl) !== null || frameRefusal(request.frame()) !== null;
  }

  private onRequest(request: Request): void {
    const entry: NetworkEntry = { method: request.method(), url: request.url(), status: null };
    this.requests.set(request, entry);
    if (!this.fromOutside(request)) push(this.networkEntries, entry);
    if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) this.set({ loading: true });
    const host = URL.canParse(entry.url) ? new URL(entry.url) : null;
    if (!host || !/^https?:$/.test(host.protocol) || isLoopbackHost(host.hostname)) return;
    const { called_hosts: called } = this.state;
    if (called.length < MAX_HOSTS && !called.includes(host.hostname))
      this.set({ called_hosts: [...called, host.hostname] });
  }

  /** Reads title, icon and history after a navigation, once for the events that arrive together. */
  private refresh(): void {
    clearTimeout(this.reading);
    this.reading = setTimeout(() => void this.read().catch(() => {}), READ_WAIT_MS);
    this.reading.unref();
  }

  private async read(): Promise<void> {
    clearTimeout(this.reading);
    // The page's script waits on its dialog, and a title read would wait with it.
    if (this.pendingDialog) return;
    // Each read stands alone: a page that navigates under one of them must not lose the title.
    const [history, title, favicon] = await Promise.allSettled([
      this.cdp.send('Page.getNavigationHistory'),
      this.page.title(),
      this.page.evaluate<string | null>("document.querySelector('link[rel~=icon]')?.href ?? null"),
    ]);
    const failed = this.page.url().startsWith('chrome-error:');
    this.set({
      ...(history.status === 'fulfilled'
        ? {
            can_back: history.value.entries.slice(0, history.value.currentIndex).some(isPage),
            can_forward: history.value.currentIndex < history.value.entries.length - 1,
          }
        : {}),
      ...(failed || title.status !== 'fulfilled' ? {} : { title: title.value }),
      ...(failed || favicon.status !== 'fulfilled' ? {} : { favicon: favicon.value }),
    });
  }

  /**
   * A page can change its own title and icon, as a site does when its theme or a count changes; the service calls this
   * on a timer, so the tab follows.
   */
  async pollTitleAndIcon(): Promise<void> {
    if (this.dead || this.state.error || this.pendingDialog) return;
    const [title, favicon] = await Promise.all([
      this.page.title().catch(() => null),
      this.page
        .evaluate<string | null>("document.querySelector('link[rel~=icon]')?.href ?? null")
        .catch(() => undefined),
    ]);
    this.set({ ...(title === null ? {} : { title }), ...(favicon === undefined ? {} : { favicon }) });
  }

  /**
   * A crashed page reloads once by itself; a second crash within a minute stays on the error, for the operator's
   * Reload. A dialog it showed went with it.
   */
  private onCrash(): void {
    if (this.dead) return;
    void this.dropDialog();
    const now = Date.now();
    const again = now - this.lastCrash < CRASH_WINDOW_MS;
    this.lastCrash = now;
    if (again || !this.state.url) {
      this.set({ loading: false, error: 'The page crashed. Reload to try again.' });
      return;
    }
    void this.load(this.state.url);
  }

  // The page's dialogs

  private pendingDialog: Dialog | null = null;
  /** Why the agent may not read or answer the dialog shown now, or null when it may: an outside frame can raise one. */
  dialogRefusal: string | null = null;
  /** Loads that end when the page shows a dialog: the page's script waits on it, and so would the load. */
  private dialogWaiters: (() => void)[] = [];
  /** True from a load's start until its page commits: the old page's dialogs are dismissed meanwhile. */
  private leaving = false;

  /** Playwright does not say which frame raised a dialog; Chrome names it on this session right after. */
  private readDialogFrame(): Promise<string | null> {
    const named = new Promise<string>((resolve) =>
      this.cdp.once('Page.javascriptDialogOpening', ({ url }) => resolve(url)),
    );
    return within(OWNER_WAIT_MS, named).then(
      (url) => refusal(url, 'frame'),
      () => refusal('about:blank', 'frame'),
    );
  }

  /** Answers the dialog the page shows: OK, with a prompt's text, or Cancel. */
  async answerDialog(accept: boolean, promptText?: string): Promise<void> {
    const dialog = this.pendingDialog;
    if (!dialog) throw conflict('The page shows no dialog');
    this.pendingDialog = null;
    this.set({ dialog: null });
    await (accept ? dialog.accept(dialog.type() === 'prompt' ? promptText : undefined) : dialog.dismiss()).catch(
      () => {},
    );
  }

  /**
   * Resolves when the page shows a dialog, or at once when it shows one now: an agent action the dialog holds ends with
   * it. `cancel` stops waiting.
   */
  whenDialog(): { shown: Promise<void>; cancel: () => void } {
    if (this.pendingDialog) return { shown: Promise.resolve(), cancel: () => {} };
    let waiter = () => {};
    const shown = new Promise<void>((resolve) => {
      waiter = resolve;
      this.dialogWaiters.push(waiter);
    });
    return { shown, cancel: () => (this.dialogWaiters = this.dialogWaiters.filter((one) => one !== waiter)) };
  }

  /** A dialog the page no longer shows, after a crash or a navigation the operator started. Resolves once dismissed. */
  private async dropDialog(): Promise<void> {
    const dialog = this.pendingDialog;
    this.pendingDialog = null;
    if (this.state.dialog) this.set({ dialog: null });
    if (dialog) await within(PAGE_WAIT_MS, dialog.dismiss()).catch(() => {});
  }

  /** Navigates and answers the failure the operator reads, or null. Never throws. */
  async load(url: string, timeout = 30_000): Promise<string | null> {
    // A dialog holds the page's script, and a navigation under it would wait for its answer.
    this.leaving = this.pendingDialog !== null;
    // Navigating before the dismissal lands races it: Chrome may hold the navigation behind the dialog.
    await this.dropDialog();
    this.set({ url, error: null, loading: true });
    let shown = false;
    let waiter = () => {};
    const dialog = new Promise<void>((resolve) => {
      waiter = () => {
        shown = true;
        resolve();
      };
      this.dialogWaiters.push(waiter);
    });
    try {
      // The page is usable once its document is parsed; `loading` ends at the `load` event, which a slow image can hold.
      if (this.leaving) {
        const committed = this.committed(timeout);
        const left = () => {
          this.leaving = false;
        };
        void committed.then(left, left);
      }
      const loaded =
        url === 'about:blank' ? this.goBlank(timeout) : this.page.goto(url, { waitUntil: 'domcontentloaded', timeout });
      loaded.catch(() => {});
      await Promise.race([loaded, dialog]);
      await within(PAGE_WAIT_MS, this.read()).catch(() => {});
      return null;
    } catch (error) {
      if (shown) return null;
      const message = describeFailure(errorText(error), url);
      this.set({ loading: false, ...(message ? { error: message } : {}) });
      return message;
    } finally {
      this.leaving = false;
      this.dialogWaiters = this.dialogWaiters.filter((one) => one !== waiter);
    }
  }

  /** Puts a blank page of the console's own in the tab. Chrome answers which document that is; `goto` keeps it. */
  private async goBlank(timeout: number): Promise<void> {
    const committed = this.committed(timeout);
    committed.catch(() => {});
    const { loaderId, errorText } = await within(timeout, this.cdp.send('Page.navigate', { url: 'about:blank' }));
    if (errorText) throw new Error(errorText);
    this.ownBlank = loaderId ?? '';
    await committed;
    this.readBlankOwner();
  }

  /** Resolves when the tab shows its next page. */
  private committed(timeout: number): Promise<unknown> {
    return this.page.waitForEvent('framenavigated', {
      predicate: (frame) => frame === this.page.mainFrame(),
      timeout,
    });
  }

  // The page's file picker

  private chooser: FileChooser | null = null;
  private readonly chosenDirs: string[] = [];
  private staged: { dir: string; files: Map<string, { name: string; file: string }> } | null = null;

  /** Keeps one file the operator picked, until `chooseFiles` hands the set to the page. */
  async stageFile(name: string, body: Readable): Promise<{ id: string; name: string; size: number }> {
    if (!this.chooser) throw conflict('The page is not asking for a file');
    if (!this.staged) this.staged = { dir: await mkdtemp(path.join(tmpdir(), 'ops-console-pick-')), files: new Map() };
    const dir = this.staged;
    const id = randomUUID();
    const shown = path.basename(name) || 'file';
    const folder = path.join(dir.dir, id);
    await mkdir(folder);
    const file = path.join(folder, shown);
    await pipeline(body, createWriteStream(file));
    dir.files.set(id, { name: shown, file });
    return { id, name: shown, size: (await stat(file)).size };
  }

  /** Gives the page the staged files, or none to cancel; the page sees the names the operator picked. */
  async chooseFiles(ids: string[]): Promise<void> {
    const chooser = this.chooser;
    if (!chooser) throw conflict('The page is not asking for a file');
    const staged = this.staged;
    const files = ids.map((id) => {
      const found = staged?.files.get(id);
      if (!found) throw validationFailed('a file was not staged for this tab');
      return found.file;
    });
    this.chooser = null;
    this.staged = null;
    this.set({ file_chooser: null });
    // The page reads a chosen file when it wants it, so the copy stays until the tab closes.
    if (staged) this.chosenDirs.push(staged.dir);
    await chooser.setFiles(files);
  }

  async act(action: TabAction): Promise<void> {
    if (action !== TabAction.Stop) await this.dropDialog();
    if (action === TabAction.Reload) {
      if (this.state.url) void this.load(this.state.url);
    } else if (action === TabAction.Stop) {
      await this.cdp.send('Page.stopLoading');
      this.set({ loading: false });
    } else {
      const history = await this.cdp.send('Page.getNavigationHistory');
      const entry = history.entries[history.currentIndex + (action === TabAction.Back ? -1 : 1)];
      if (entry && isPage(entry)) await this.cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id });
    }
  }

  /** Runs `work` as an agent call: the panel shows "Agent is using this tab" until the last one ends. */
  async asAgent<T>(work: () => Promise<T>): Promise<T> {
    this.agentCalls += 1;
    this.set({ agent_active: true });
    try {
      return await work();
    } finally {
      this.agentCalls -= 1;
      if (this.agentCalls === 0) this.set({ agent_active: false });
    }
  }

  get agentBusy(): boolean {
    return this.agentCalls > 0;
  }

  /** True takes the tab from the agent, whose tools then leave it alone; false hands it back. */
  takeControl(take: boolean): void {
    this.set({ control: take ? 'operator' : null });
  }

  /** Tells the tab's viewers something that is not the tab's state. */
  announce(message: BrowserServerMessage): void {
    this.send(message);
  }

  markOpenedBy(opener: TabOpener): void {
    this.set({ opened_by: opener });
  }

  /** Chrome went away under this tab; it stays listed with the reason until the operator closes it. */
  die(message: string): void {
    this.dead = true;
    this.set({ loading: false, error: message });
  }

  // Viewport

  async setViewport(viewport: Viewport): Promise<void> {
    checkViewport(viewport);
    this.set({ viewport });
    await this.applyMetrics();
  }

  /** The page's zoom, 1 for 100%: the page lays out in fewer CSS pixels, each drawn larger. */
  async setZoom(zoom: number): Promise<void> {
    if (!(zoom >= MIN_ZOOM && zoom <= MAX_ZOOM)) throw validationFailed(`zoom is between ${MIN_ZOOM} and ${MAX_ZOOM}`);
    this.set({ zoom });
    await this.applyMetrics();
  }

  /** The `prefers-color-scheme` the page sees; `system` leaves Chrome's own. */
  async setAppearance(appearance: Tab['appearance']): Promise<void> {
    await this.cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: appearance === 'system' ? '' : appearance }],
    });
    this.set({ appearance });
  }

  private turn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.sizing.then(work, work);
    this.sizing = next.catch(() => {});
    return next;
  }

  /** Sizes arrive faster than Chrome applies them: a turn that waits in the queue takes the newest, so a burst is one turn. */
  private applyMetrics(): Promise<void> {
    if (this.metricsTurn) return this.metricsTurn;
    const turn = this.turn(() => {
      this.metricsTurn = null;
      return this.applyNow();
    });
    this.metricsTurn = turn;
    return turn;
  }

  private async applyNow(): Promise<void> {
    const { width, height, scale, mobile } = effective(this.state.viewport, this.fill, this.state.zoom);
    await Promise.all([
      this.cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: scale,
        mobile,
        screenWidth: width,
        screenHeight: height,
      }),
      this.touch === mobile
        ? Promise.resolve()
        : this.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 }),
    ]);
    this.touch = mobile;
    const resized = width !== this.size.width || height !== this.size.height || scale !== this.size.scale;
    this.size = { width, height, scale };
    if (!resized) return;
    this.sizeSeq += 1;
    // Frames are capped at the page's size in device pixels, so a new size needs a screencast that knows it. A screencast
    // does not send a frame for a page that has stopped changing, but a new one sends its first at once. The next size
    // waits for it, so Chrome gets one size per frame it can draw, however fast the viewer drags.
    if (this.screencasting) {
      await this.cdp.send('Page.stopScreencast').catch(() => {});
      const framed = new Promise<void>((resolve) => {
        this.frameWaiters.push(resolve);
        setTimeout(resolve, FRAME_WAIT_MS).unref();
      });
      await this.startScreencast();
      await framed;
    }
    this.settle();
  }

  private settle(): void {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => void this.refreshStill(), SETTLE_MS);
    this.settling.unref();
  }

  // Viewers

  private send(message: BrowserServerMessage, only?: WebSocket): void {
    const text = JSON.stringify(message);
    for (const viewer of only ? [only] : this.viewers) if (viewer.readyState === WebSocket.OPEN) viewer.send(text);
  }

  /** A frame is binary: the page's CSS size, then the JPEG. It resolves once the viewers it went to took it. */
  private async sendFrame(
    base64: string,
    size: { width: number; height: number } = this.size,
    only?: WebSocket,
  ): Promise<void> {
    const header = frameHeader(size.width, size.height);
    const jpeg = Buffer.from(base64, 'base64');
    const packet = Buffer.concat([header, jpeg]);
    const taken: Promise<void>[] = [];
    for (const viewer of only ? [only] : this.viewers) {
      if (viewer.readyState !== WebSocket.OPEN || viewer.bufferedAmount > MAX_BUFFERED) continue;
      taken.push(new Promise((resolve) => viewer.send(packet, { binary: true }, () => resolve())));
    }
    if (taken.length === 0) return;
    const timer = new Promise<void>((resolve) => setTimeout(resolve, ACK_WAIT_MS).unref());
    await Promise.race([Promise.all(taken), timer]);
  }

  /** `size` is the viewer's own, when it knows it at connect: the first frame is then taken at that size. */
  async attach(viewer: WebSocket, size?: Fill): Promise<void> {
    this.viewers.add(viewer);
    this.send({ type: 'tab', tab: this.snapshot() }, viewer);
    if (size) void this.resize(viewer, size);
    // A still page sends no screencast frame, so one screenshot shows it now. It goes out as soon as it is taken, in
    // turn with any size change, and does not wait for the screencast to start.
    const still = this.still().then(
      (shot) => this.sendFrame(shot.data, shot, viewer),
      () => {},
    );
    if (this.viewers.size === 1) await this.startScreencast();
    await still;
  }

  /**
   * A JPEG of the part of the page on show. It is always clipped: without a clip, Chrome scales the page while it takes
   * the screenshot, unless the page is at Chrome's own device scale of 2, and a click sent meanwhile lands off its point.
   */
  private async screenshot(quality: number, scale: number): Promise<string> {
    const { cssVisualViewport: view } = await this.cdp.send('Page.getLayoutMetrics');
    // A phone shows a page made for a desktop zoomed out, so the part on show is larger than its screen.
    const clip = {
      x: view.pageX,
      y: view.pageY,
      width: this.size.width / view.scale,
      height: this.size.height / view.scale,
      scale: view.scale * scale,
    };
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, clip });
    return data;
  }

  /** A JPEG of the page and the size it was taken at, read together inside the turn so they cannot disagree. */
  private still(): Promise<{ data: string; width: number; height: number }> {
    return this.turn(async () => ({
      data: await within(STILL_WAIT_MS, this.screenshot(FRAME_QUALITY, 1)),
      ...this.size,
    }));
  }

  /**
   * Chrome may send no frame of a page that has stopped changing after a size change or a crop: the viewers get one
   * screenshot, unless a frame came.
   */
  private async refreshStill(): Promise<void> {
    if (this.viewers.size === 0 || this.dead || this.framedSeq === this.sizeSeq) return;
    this.cropped = false;
    const seq = this.sizeSeq;
    const shot = await this.still().catch(() => null);
    // A size that came meanwhile has its own timer.
    if (shot && seq === this.sizeSeq) void this.sendFrame(shot.data, shot);
  }

  /**
   * The page as a base64 JPEG for the agent, at its CSS size whatever the viewer's screen, so the image does not grow
   * with a Retina panel. Through CDP because Playwright's own screenshot clears the size the panel set.
   */
  capture(): Promise<string> {
    return this.turn(() => this.screenshot(SHOT_QUALITY, 1 / this.size.scale));
  }

  async detach(viewer: WebSocket): Promise<void> {
    this.viewers.delete(viewer);
    this.viewerSizes.delete(viewer);
    await this.picker.end(viewer);
    if (this.lastInput === viewer) {
      this.lastInput = null;
      this.takeover = null;
    }
    if (this.viewers.size === 0) this.closeMenus();
    await this.stopScreencastIfUnused();
  }

  /** The screencast runs while someone watches or a recording takes its frames. */
  private async stopScreencastIfUnused(): Promise<void> {
    if (this.viewers.size === 0 && !this.recorder && this.screencasting && !this.dead) {
      this.screencasting = false;
      await this.cdp.send('Page.stopScreencast').catch(() => {});
    }
  }

  private async startScreencast(): Promise<void> {
    this.screencasting = true;
    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: FRAME_QUALITY,
      maxWidth: Math.round(this.size.width * this.size.scale),
      maxHeight: Math.round(this.size.height * this.size.scale),
      // Every frame: skipping any caps the page at 30 fps.
      everyNthFrame: 1,
    });
  }

  /** Tells viewers the tab is gone and hangs up on them, and on the Inspector windows. */
  closeViewers(): void {
    this.send({ type: 'closed' });
    for (const viewer of this.viewers) viewer.close(1000, 'tab_closed');
    for (const relay of [...this.inspectors]) relay.close(1000, 'tab_closed');
  }

  get inspectorCount(): number {
    return this.inspectors.size;
  }

  /** Gives an Inspector window a CDP session of its own on this page; the window's socket ends it. */
  inspect(socket: WebSocket): void {
    const relay = new InspectorRelay(this.page.context().newCDPSession(this.page), socket, (done) =>
      this.inspectors.delete(done),
    );
    this.inspectors.add(relay);
  }

  // The page's <select> menus

  private readonly menus = new Map<string, { viewer: WebSocket; answer: (index: number) => void }>();

  /**
   * A select the page asked to open: the viewer that sent input last draws the menu, and the page gets the index chosen,
   * or -1 when it closed unchanged. With no viewer, the select stays as it is.
   */
  selectMenu(request: SelectRequest): Promise<number> {
    const viewer =
      this.lastInput && this.viewers.has(this.lastInput) ? this.lastInput : this.viewers.values().next().value;
    if (!viewer) return Promise.resolve(-1);
    this.closeMenus();
    const id = randomUUID();
    return new Promise((answer) => {
      this.menus.set(id, { viewer, answer });
      this.send({ type: 'select_menu', id, ...request }, viewer);
    });
  }

  private chooseOption(viewer: WebSocket, id: string, index: number): void {
    const menu = this.menus.get(id);
    if (!menu || menu.viewer !== viewer) return;
    this.menus.delete(id);
    menu.answer(index);
  }

  /** Menus the page no longer waits on: it navigated, closed, or lost its viewers. */
  private closeMenus(): void {
    for (const [id, menu] of this.menus) {
      menu.answer(-1);
      this.send({ type: 'select_closed', id }, menu.viewer);
    }
    this.menus.clear();
  }

  // The agent's pointer and recording

  /** Shows viewers, and a recording, where the agent acts, in the page's CSS pixels. */
  pointAgent(x: number, y: number, action: Extract<BrowserServerMessage, { type: 'agent_cursor' }>['action']): void {
    this.send({ type: 'agent_cursor', x, y, action });
    this.recorder?.mark({ kind: 'agent', x, y });
  }

  private recorder: TabRecorder | null = null;

  get recording(): boolean {
    return this.recorder !== null;
  }

  /** Starts recording the page; `onFull` runs when the recording reaches its size cap. */
  async startRecording(options: { fps: number; showInput: boolean }, onFull: () => void): Promise<void> {
    if (this.recorder) throw conflict('This tab is already being recorded');
    const recorder = await TabRecorder.start(this.page.context(), options, onFull);
    this.recorder = recorder;
    this.set({ recording: { started_at: recorder.startedAt.toISOString() } });
    if (!this.screencasting) await this.startScreencast();
    // A still page sends no screencast frame: the recording starts from a screenshot.
    const shot = await this.still().catch(() => null);
    if (shot) recorder.frame(shot.data, shot);
  }

  /** Ends the recording and answers its WebM bytes. */
  async stopRecording(): Promise<Buffer> {
    const recorder = this.recorder;
    if (!recorder) throw conflict('This tab is not being recorded');
    this.recorder = null;
    this.set({ recording: null });
    await this.stopScreencastIfUnused();
    return recorder.stop();
  }

  // Input from a viewer

  async input(viewer: WebSocket, message: BrowserClientMessage): Promise<void> {
    if (message.type === 'resize')
      return this.resize(viewer, { width: message.width, height: message.height, dpr: message.dpr });
    if (message.type === 'select_choose') return this.chooseOption(viewer, message.id, message.index);
    this.takeInput(viewer);
    if (message.type === 'focus') return;
    if (message.type === 'pick') return this.pick(viewer, message);
    if (message.type === 'mouse' && message.action === 'move') {
      // Moves are many and only the newest matters: one turn in the queue reads the newest at its time.
      this.nextMove = message;
      if (this.moveQueued) return;
      this.moveQueued = true;
      return this.inOrder(async () => {
        this.moveQueued = false;
        await this.flushMove();
      });
    }
    if (message.type === 'mouse' && message.action === 'down')
      this.recorder?.mark({ kind: 'click', x: message.x, y: message.y });
    if (message.type === 'key' && message.action === 'down') {
      const label = keyLabel(message);
      if (label) this.recorder?.mark({ kind: 'key', label });
    }
    // Everything else goes one at a time in the order it came: a release never overtakes its press, nor a key its click.
    return this.inOrder(async () => {
      if (message.type === 'mouse') {
        await this.flushMove();
        await this.dispatchMouse(message);
      } else if (message.type === 'text' || message.type === 'compose') {
        await this.cdp.send('Input.insertText', { text: message.text });
      } else if (message.type === 'paste') {
        await this.paste(message);
      } else if (message.type === 'key') {
        await this.key(viewer, message);
      }
      // A press that is not yet released must not see the page change under it.
      if (!(message.type === 'mouse' && message.action === 'down')) this.applyTakeover();
    });
  }

  private async key(viewer: WebSocket, message: Extract<BrowserClientMessage, { type: 'key' }>): Promise<void> {
    const commands = message.action === 'down' ? (message.commands ?? []) : [];
    // A cut removes what it copies, so the selection is read first.
    const copies = commands.includes('copy') || commands.includes('cut');
    const selected = copies ? await readSelection(this.cdp).catch(() => '') : '';
    const text = message.text ?? (message.key === 'Enter' ? '\r' : undefined);
    const typed = message.action === 'down' && text !== undefined && (message.modifiers & 6) === 0;
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: message.action === 'up' ? 'keyUp' : typed ? 'keyDown' : 'rawKeyDown',
      key: message.key,
      code: message.code,
      modifiers: message.modifiers,
      windowsVirtualKeyCode: keyCode(message.key),
      ...(typed ? { text } : {}),
      ...(commands.length > 0 ? { commands } : {}),
      ...(message.repeat ? { autoRepeat: true } : {}),
    });
    // Headless Chrome has no clipboard of the operator's: the viewer writes what the page copied.
    if (selected !== '') this.send({ type: 'clipboard', text: selected }, viewer);
  }

  /** Text goes in at the caret. Files go to the page's focused file field, or are dropped where the viewer's drop was. */
  private async paste(message: Extract<BrowserClientMessage, { type: 'paste' }>): Promise<void> {
    if (message.text) await this.cdp.send('Input.insertText', { text: message.text });
    if (!message.files || message.files.length === 0) return;
    const staged = await stageFiles(message.files);
    // The page reads a file when it wants it, so the copy stays until the tab closes.
    this.chosenDirs.push(staged.dir);
    if (message.x !== undefined && message.y !== undefined)
      await dropFiles(this.cdp, staged.paths, message.x, message.y);
    else await fillFocusedFileField(this.cdp, staged.paths);
  }

  /** Pick mode: the point is the page's CSS pixels. The capture goes back to the viewer that clicked, and to no other. */
  private async pick(viewer: WebSocket, message: Extract<BrowserClientMessage, { type: 'pick' }>): Promise<void> {
    if (message.action === 'start') return this.picker.start(viewer);
    if (message.action === 'end') return this.picker.end(viewer);
    if (!this.picker.has(viewer)) return;
    if (message.action === 'hover') return this.picker.hover(message.x, message.y);
    try {
      const capture = await this.picker.click(message.x, message.y);
      if (capture) this.send({ type: 'picked', capture }, viewer);
      // The viewer took the tab at the size it was shown; the page takes that size now the point has been read.
      this.applyTakeover();
    } catch (error) {
      this.send({ type: 'pick_failed', message: errorText(error) }, viewer);
    }
  }

  private inOrder(action: () => Promise<void>): Promise<void> {
    const turn = this.inputQueue.then(action);
    this.inputQueue = turn.catch(() => {});
    return turn;
  }

  private async flushMove(): Promise<void> {
    const move = this.nextMove;
    this.nextMove = null;
    if (move) await this.dispatchMouse(move);
  }

  private async dispatchMouse(message: MouseMessage): Promise<void> {
    const bit = CDP_BUTTONS[message.button];
    if (message.action === 'down') this.buttons |= bit;
    if (message.action === 'up') this.buttons &= ~bit;
    const sent = this.cdp.send('Input.dispatchMouseEvent', {
      type: MOUSE_TYPES[message.action],
      x: message.x,
      y: message.y,
      button: message.action === 'wheel' ? 'none' : message.button,
      buttons: this.buttons,
      clickCount: message.click_count,
      deltaX: message.delta_x,
      deltaY: message.delta_y,
      modifiers: message.modifiers,
    });
    // Chrome answers a move or a wheel only after it draws a frame, about 17 ms. Waiting for each made 120 wheel events
    // of one trackpad swipe take 2 s, and the page kept scrolling after the fingers stopped. The events still reach
    // Chrome in the order sent; only a press, a release or a key waits, so none overtakes another.
    if (message.action === 'move' || message.action === 'wheel') {
      sent.catch(() => {});
      return;
    }
    await sent;
  }

  /**
   * The tab shows the size of the viewer that sent input last. A viewer that takes over aimed at the page it was shown,
   * so its first press and release go to that page and the page takes the viewer's size after them.
   */
  private takeInput(viewer: WebSocket): void {
    if (this.lastInput === viewer) return;
    this.lastInput = viewer;
    this.takeover = this.viewerSizes.get(viewer) ?? null;
  }

  private applyTakeover(): void {
    const size = this.takeover;
    this.takeover = null;
    if (size) void this.fillTo(size);
  }

  private async resize(viewer: WebSocket, size: Fill): Promise<void> {
    this.viewerSizes.set(viewer, size);
    if (this.lastInput === null) this.lastInput = viewer;
    if (this.lastInput === viewer) {
      this.takeover = null;
      await this.fillTo(size);
    }
  }

  private async fillTo(size: Fill): Promise<void> {
    this.fill = size;
    const { preset, width: custom } = this.state.viewport;
    if (preset === null && custom === null) await this.applyMetrics().catch(() => {});
  }
}
