import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, FILL_VIEWPORT, type OutputFile, type Tab, TabOpener, VIEWPORT_PRESETS } from '@ops-console/shared';
import type { Locator, Page } from 'playwright-core';
import { redact } from '../action-log/redact';
import { AgentRuntime } from '../agent/runtime';
import { ApiError, validationFailed } from '../common/errors';
import { agentMayOpen, isConsolePort, isLoopbackHost } from './addresses';
import { BrowserService } from './browser.service';
import type { BrowserTab } from './browser-tab';

const MAX_ENTRIES = 200;
/** Cap on text handed back to the agent: a script result or a page snapshot. */
const MAX_RESULT = 100_000;
const ACTION_TIMEOUT = 10_000;
const LOAD_TIMEOUT = 30_000;
const MAX_WAIT = 30_000;

/** What a tool answers about the tab it acted on; `dialog` is set while the page waits on one. */
export type PageStatus = {
  tab_id: string;
  url: string;
  title: string;
  dialog?: { kind: string; message: string; default_value: string };
};

/** One of the Session's tabs, as `browser_tabs` lists it. */
export type TabSummary = PageStatus & {
  opened_by: string;
  loading: boolean;
  error: string | null;
  /** True while the operator holds the tab: the agent's tools leave it alone. */
  operator_control: boolean;
};

/** `browser_status`: the tab and how it is shown. */
export type TabStatus = TabSummary & {
  viewport: Tab['viewport'];
  zoom: number;
  appearance: Tab['appearance'];
  recording: boolean;
};

/** What `browser_wait_for` waits on: text on the page, an element, an address, or the page settling. */
export type WaitTarget = { text?: string; selector?: string; url?: string; gone?: boolean; timeout_ms?: number };
/** `browser_resize`: a preset id, a size, or the panel's own size. */
export type ResizeTarget = { preset?: string; width?: number; height?: number; fill?: boolean };

const cap = (text: string): string => (text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[truncated]` : text);

/** Why the agent may not touch this address, or null when it may. Blank tabs are fine. */
function refusal(address: string): string | null {
  if (!address) return null;
  if (agentMayOpen(address)) return null;
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url && isLoopbackHost(url.hostname) && isConsolePort(Number(url.port))) {
    return `This tab is on the console's own port :${url.port}. Agent tools do not work on the console.`;
  }
  return `This tab is on ${url?.hostname || address}. Agent tools work on loopback pages.`;
}

/**
 * What the agent's browser tools call. Each takes the Session id, acts on one of the Session's tabs (the agent's own,
 * else the first) and works only on a loopback page that is not one of the console's own.
 */
@Injectable()
export class BrowserToolsService {
  constructor(
    @Inject(BrowserService) private readonly browser: BrowserService,
    @Inject(AgentRuntime) runtime: AgentRuntime,
  ) {
    runtime.setBrowserTools(this);
  }

  /** True when the Session has a browser and Chrome is installed: the lead registers the tools only then. */
  offers(sessionId: string): boolean {
    return this.browser.offers(sessionId);
  }

  /** Opens a loopback address in the given tab, else the agent's tab, else a new one; waits for the page to load. */
  async open(sessionId: string, url: string, tabId?: string): Promise<PageStatus & { error: string | null }> {
    if (!agentMayOpen(url)) {
      throw new ApiError(
        422,
        ErrorCode.UrlNotAllowed,
        "The agent opens only http or https pages on localhost, 127.0.0.1 or [::1], and not the console's own ports (4545, 4555, 4556).",
      );
    }
    const tab = tabId ? this.tab(sessionId, tabId) : await this.agentTab(sessionId);
    this.check(tab);
    tab.markOpenedBy(TabOpener.Agent);
    if (tab.state.control) throw controlled();
    // A load ends when the page shows a dialog; the answer names it.
    const error = await this.acting(tab, () => tab.load(url, LOAD_TIMEOUT), false);
    await this.leaveIfRefused(tab);
    return { ...this.status(tab), error };
  }

  /** The page as an accessibility tree: one line per element, a `[ref=eN]` on each one that can be acted on. */
  async snapshot(sessionId: string, tabId?: string): Promise<PageStatus & { snapshot: string }> {
    return this.run(sessionId, tabId, async (tab, page) => ({
      ...this.status(tab),
      snapshot: cap(await page.ariaSnapshot({ mode: 'ai' })),
    }));
  }

  async screenshot(sessionId: string, tabId?: string): Promise<{ mimeType: 'image/jpeg'; base64: string }> {
    return this.run(sessionId, tabId, async (tab) => ({
      mimeType: 'image/jpeg' as const,
      base64: await tab.capture(),
    }));
  }

  async click(sessionId: string, ref: string, tabId?: string): Promise<PageStatus> {
    return this.run(sessionId, tabId, async (tab, page) => {
      const element = page.locator(`aria-ref=${checkRef(ref)}`);
      await this.point(tab, element, 'click');
      await element.click({ timeout: ACTION_TIMEOUT });
      return this.status(tab);
    });
  }

  async type(sessionId: string, ref: string, text: string, submit = false, tabId?: string): Promise<PageStatus> {
    return this.run(sessionId, tabId, async (tab, page) => {
      const element = page.locator(`aria-ref=${checkRef(ref)}`);
      await this.point(tab, element, 'type');
      await element.fill(text, { timeout: ACTION_TIMEOUT });
      if (submit) await element.press('Enter', { timeout: ACTION_TIMEOUT });
      return this.status(tab);
    });
  }

  async press(sessionId: string, key: string, tabId?: string): Promise<PageStatus> {
    return this.run(sessionId, tabId, async (tab, page) => {
      await page.keyboard.press(key);
      return this.status(tab);
    });
  }

  async scroll(sessionId: string, dx: number, dy: number, tabId?: string): Promise<PageStatus> {
    return this.run(sessionId, tabId, async (tab, page) => {
      const size = page.viewportSize();
      if (size) tab.pointAgent(size.width / 2, size.height / 2, 'scroll');
      await page.mouse.wheel(dx, dy);
      return this.status(tab);
    });
  }

  /** Runs an expression or function in the page; answers its JSON, cut at 100 KB. */
  async evaluate(sessionId: string, script: string, tabId?: string): Promise<string> {
    return this.run(sessionId, tabId, async (_tab, page) =>
      cap(JSON.stringify(await page.evaluate(script)) ?? 'undefined'),
    );
  }

  async consoleEntries(sessionId: string, n: number, tabId?: string): Promise<{ type: string; text: string }[]> {
    return this.run(sessionId, tabId, async (tab) =>
      tab.consoleEntries.slice(-count(n)).map((entry) => ({ type: entry.type, text: redact(entry.text) })),
    );
  }

  async networkEntries(
    sessionId: string,
    n: number,
    tabId?: string,
  ): Promise<{ method: string; url: string; status: number | null }[]> {
    return this.run(sessionId, tabId, async (tab) =>
      tab.networkEntries.slice(-count(n)).map((entry) => ({ ...entry, url: redact(entry.url) })),
    );
  }

  /** Waits until the page shows `text` or an element matching `selector`, its address holds `url`, or none of them is shown. */
  async waitFor(sessionId: string, target: WaitTarget, tabId?: string): Promise<PageStatus & { waited_ms: number }> {
    const timeout = Math.max(100, Math.min(MAX_WAIT, target.timeout_ms ?? ACTION_TIMEOUT));
    const started = Date.now();
    return this.run(sessionId, tabId, async (tab, page) => {
      const state = target.gone ? 'hidden' : 'visible';
      const failed = (what: string) =>
        new ApiError(408, ErrorCode.InvalidState, `${what} after ${Math.round(timeout / 1000)} s.`);
      try {
        if (target.text !== undefined) await page.getByText(target.text).first().waitFor({ state, timeout });
        else if (target.selector !== undefined) await page.locator(target.selector).first().waitFor({ state, timeout });
        else if (target.url !== undefined) {
          const part = target.url;
          await page.waitForURL((url) => url.href.includes(part) !== target.gone, { timeout, waitUntil: 'commit' });
        } else await page.waitForLoadState('load', { timeout });
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
          const what =
            target.text !== undefined
              ? `The text "${target.text}" was ${target.gone ? 'still shown' : 'not shown'}`
              : target.selector !== undefined
                ? `${target.selector} was ${target.gone ? 'still shown' : 'not shown'}`
                : target.url !== undefined
                  ? `The address ${target.gone ? 'still held' : 'did not hold'} ${target.url}`
                  : 'The page did not finish loading';
          throw failed(what);
        }
        throw error;
      }
      return { ...this.status(tab), waited_ms: Date.now() - started };
    });
  }

  /** The Session's tabs, the agent's own first. */
  tabs(sessionId: string): TabSummary[] {
    return this.browser
      .tabsOf(sessionId)
      .filter((tab) => !tab.dead)
      .sort((a, b) => Number(b.state.opened_by === TabOpener.Agent) - Number(a.state.opened_by === TabOpener.Agent))
      .map((tab) => this.summary(tab));
  }

  /** The tab, how it is shown and the dialog it waits on; works while the operator holds it. */
  tabStatus(sessionId: string, tabId?: string): TabStatus {
    const tab = this.pick(sessionId, tabId);
    const { viewport, zoom, appearance, recording } = tab.state;
    return { ...this.summary(tab), viewport, zoom, appearance, recording: recording !== null };
  }

  async closeTab(sessionId: string, tabId: string): Promise<{ closed: string }> {
    const tab = this.tab(sessionId, tabId);
    if (tab.state.control) throw controlled();
    await this.browser.close(tab.id);
    return { closed: tab.id };
  }

  /** Answers the dialog the page waits on: OK (with a prompt's text) or Cancel. */
  async dialog(sessionId: string, accept: boolean, promptText?: string, tabId?: string): Promise<PageStatus> {
    const tab = this.pick(sessionId, tabId);
    this.check(tab);
    if (tab.state.control) throw controlled();
    if (!tab.state.dialog) throw new ApiError(409, ErrorCode.InvalidState, 'The page shows no dialog.');
    await tab.answerDialog(accept, promptText);
    // The page's script runs on: it may show the next dialog, or navigate.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return this.status(tab);
  }

  async resize(sessionId: string, target: ResizeTarget, tabId?: string): Promise<TabStatus> {
    const tab = this.pick(sessionId, tabId);
    this.check(tab);
    if (tab.state.control) throw controlled();
    if (target.fill) await tab.setViewport(FILL_VIEWPORT);
    else if (target.preset !== undefined) {
      const preset = VIEWPORT_PRESETS.find((one) => one.id === target.preset);
      if (!preset) {
        throw validationFailed(`preset is one of ${VIEWPORT_PRESETS.map((one) => one.id).join(', ')}`);
      }
      await tab.setViewport({
        preset: preset.id,
        width: preset.width,
        height: preset.height,
        scale: preset.scale,
        rotated: false,
      });
    } else if (target.width !== undefined && target.height !== undefined) {
      await tab.setViewport({ preset: null, width: target.width, height: target.height, scale: 1, rotated: false });
    } else throw validationFailed('Give a preset, a width and height, or fill');
    return this.tabStatus(sessionId, tab.id);
  }

  async setAppearance(sessionId: string, appearance: Tab['appearance'], tabId?: string): Promise<TabStatus> {
    const tab = this.pick(sessionId, tabId);
    this.check(tab);
    if (tab.state.control) throw controlled();
    await tab.setAppearance(appearance);
    return this.tabStatus(sessionId, tab.id);
  }

  /** Picks options of the `<select>` with this ref, by value or label. */
  async select(
    sessionId: string,
    ref: string,
    values: string[],
    tabId?: string,
  ): Promise<PageStatus & { selected: string[] }> {
    return this.run(sessionId, tabId, async (tab, page) => {
      const element = page.locator(`aria-ref=${checkRef(ref)}`);
      await this.point(tab, element, 'select');
      const byValue = await element.selectOption(values, { timeout: ACTION_TIMEOUT }).catch(() => null);
      const selected =
        byValue ??
        (await element.selectOption(
          values.map((label) => ({ label })),
          { timeout: ACTION_TIMEOUT },
        ));
      return { ...this.status(tab), selected };
    });
  }

  /** Keeps a screenshot in the Session's Output files, where the operator opens it. */
  async saveScreenshot(sessionId: string, tabId?: string): Promise<OutputFile> {
    return this.run(sessionId, tabId, (tab) => this.browser.saveScreenshot(tab.id));
  }

  async startRecording(sessionId: string, tabId?: string): Promise<PageStatus & { recording: true }> {
    return this.run(sessionId, tabId, async (tab) => {
      await this.browser.startRecording(tab.id);
      return { ...this.status(tab), recording: true as const };
    });
  }

  /** Ends the tab's recording; the video is kept in the Session's Output files. */
  async stopRecording(sessionId: string, tabId?: string): Promise<OutputFile> {
    const tab = this.pickRecording(sessionId, tabId);
    return this.browser.stopRecording(tab.id);
  }

  private pickRecording(sessionId: string, tabId: string | undefined): BrowserTab {
    if (tabId) return this.tab(sessionId, tabId);
    const tab = this.browser.tabsOf(sessionId).find((one) => one.recording);
    if (!tab) throw new ApiError(409, ErrorCode.InvalidState, 'No tab is being recorded.');
    return tab;
  }

  /** Shows the operator where the agent acts: the middle of the element, in the page's CSS pixels. */
  private async point(tab: BrowserTab, element: Locator, action: AgentCursorAction): Promise<void> {
    const box = await element.boundingBox({ timeout: ACTION_TIMEOUT }).catch(() => null);
    if (box) tab.pointAgent(box.x + box.width / 2, box.y + box.height / 2, action);
  }

  private summary(tab: BrowserTab): TabSummary {
    return {
      ...this.status(tab),
      opened_by: tab.state.opened_by,
      loading: tab.state.loading,
      error: tab.state.error,
      operator_control: tab.state.control === 'operator',
    };
  }

  // Tab choice and the loopback check

  private tab(sessionId: string, tabId: string): BrowserTab {
    const tab = this.browser.tab(tabId);
    if (tab.state.session_id !== sessionId) throw new ApiError(404, ErrorCode.NotFound, 'no such tab');
    return tab;
  }

  /** The agent's own tab, else a new one. */
  private async agentTab(sessionId: string): Promise<BrowserTab> {
    const own = this.browser.tabsOf(sessionId).find((t) => t.state.opened_by === TabOpener.Agent && !t.dead);
    return own && refusal(own.state.url) === null ? own : this.browser.openTab(sessionId, TabOpener.Agent);
  }

  private pick(sessionId: string, tabId: string | undefined): BrowserTab {
    if (tabId) return this.tab(sessionId, tabId);
    const tabs = this.browser.tabsOf(sessionId).filter((t) => !t.dead);
    const tab = tabs.find((t) => t.state.opened_by === TabOpener.Agent) ?? tabs[0];
    if (!tab) throw new ApiError(404, ErrorCode.NotFound, 'No tab is open. Open one with browser_open first.');
    return tab;
  }

  private check(tab: BrowserTab): void {
    if (tab.dead) throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'Chrome stopped. Open the page again.');
    const reason = refusal(tab.state.url);
    if (reason) throw new ApiError(422, ErrorCode.UrlNotAllowed, reason);
  }

  private status(tab: BrowserTab): PageStatus {
    const { dialog } = tab.state;
    return { tab_id: tab.id, url: tab.state.url, title: tab.state.title, ...(dialog ? { dialog } : {}) };
  }

  /**
   * Runs the agent's work on the tab. A dialog the page shows meanwhile holds the page's script, and the work with it:
   * the call ends then, and its answer names the dialog for `browser_dialog`.
   */
  private async acting<T>(tab: BrowserTab, work: () => Promise<T>, endOnDialog = true): Promise<T> {
    this.browser.activity(tab.state.session_id);
    const dialog = endOnDialog ? tab.whenDialog() : { shown: new Promise<void>(() => {}), cancel: () => {} };
    try {
      const done = await tab.asAgent(() =>
        Promise.race([
          work(),
          dialog.shown.then(() => {
            throw dialogOpen(tab);
          }),
        ]),
      );
      await this.leaveIfRefused(tab);
      return done;
    } finally {
      dialog.cancel();
      this.browser.activity(tab.state.session_id);
    }
  }

  /** A loopback page may redirect or link off loopback; the agent is told and the tab goes blank (Behavior 22). */
  private async leaveIfRefused(tab: BrowserTab): Promise<void> {
    const reason = refusal(tab.state.url);
    if (!reason) return;
    await tab.page.goto('about:blank').catch(() => {});
    throw new ApiError(422, ErrorCode.UrlNotAllowed, reason);
  }

  private run<T>(
    sessionId: string,
    tabId: string | undefined,
    work: (tab: BrowserTab, page: Page) => Promise<T>,
  ): Promise<T> {
    const tab = this.pick(sessionId, tabId);
    this.check(tab);
    if (tab.state.control) throw controlled();
    if (tab.state.dialog) throw dialogOpen(tab);
    return this.acting(tab, () => work(tab, tab.page));
  }
}

type AgentCursorAction = 'click' | 'type' | 'press' | 'scroll' | 'hover' | 'select';

const controlled = (): ApiError =>
  new ApiError(
    409,
    ErrorCode.TabControlled,
    'The operator took control of this tab. Wait for them to hand it back, or open another tab.',
  );

const dialogOpen = (tab: BrowserTab): ApiError => {
  const dialog = tab.state.dialog;
  const what = dialog ? `a ${dialog.kind} dialog: "${dialog.message}"` : 'a dialog';
  return new ApiError(409, ErrorCode.DialogOpen, `The page shows ${what}. Answer it with browser_dialog first.`);
};

const count = (n: number): number => Math.max(1, Math.min(MAX_ENTRIES, Math.trunc(n)));

function checkRef(ref: string): string {
  if (!/^[a-z]*\d+(e\d+)?$/i.test(ref)) throw validationFailed('ref is not one from browser_snapshot');
  return ref;
}
