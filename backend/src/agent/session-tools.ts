import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { CONSOLE_TOOLS_SERVER } from './console-tools-bridge';

export { CONSOLE_TOOLS_SERVER };

const named = (name: string) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`;

const BROWSER_OPEN_TOOL = named('browser_open');
const BROWSER_SNAPSHOT_TOOL = named('browser_snapshot');
const BROWSER_SCREENSHOT_TOOL = named('browser_screenshot');
export const BROWSER_CLICK_TOOL = named('browser_click');
const BROWSER_TYPE_TOOL = named('browser_type');
const BROWSER_PRESS_TOOL = named('browser_press');
const BROWSER_SCROLL_TOOL = named('browser_scroll');
export const BROWSER_EVALUATE_TOOL = named('browser_evaluate');
const BROWSER_CONSOLE_TOOL = named('browser_console');
const BROWSER_NETWORK_TOOL = named('browser_network');
const BROWSER_WAIT_FOR_TOOL = named('browser_wait_for');
const BROWSER_STATUS_TOOL = named('browser_status');
const BROWSER_TABS_TOOL = named('browser_tabs');
const BROWSER_CLOSE_TAB_TOOL = named('browser_close_tab');
const BROWSER_DIALOG_TOOL = named('browser_dialog');
const BROWSER_RESIZE_TOOL = named('browser_resize');
const BROWSER_APPEARANCE_TOOL = named('browser_set_appearance');
const BROWSER_SELECT_TOOL = named('browser_select');
const BROWSER_SAVE_SCREENSHOT_TOOL = named('browser_save_screenshot');
const BROWSER_START_RECORDING_TOOL = named('browser_start_recording');
const BROWSER_STOP_RECORDING_TOOL = named('browser_stop_recording');
export const START_PROCESS_TOOL = named('start_process');
export const PROCESS_OUTPUT_TOOL = named('process_output');
export const STOP_PROCESS_TOOL = named('stop_process');

/** Every browser tool except `browser_evaluate`, whose Action Log row holds its script. Each call is logged. */
export const BROWSER_QUIET_TOOLS: ReadonlySet<string> = new Set([
  BROWSER_OPEN_TOOL,
  BROWSER_SNAPSHOT_TOOL,
  BROWSER_SCREENSHOT_TOOL,
  BROWSER_CLICK_TOOL,
  BROWSER_TYPE_TOOL,
  BROWSER_PRESS_TOOL,
  BROWSER_SCROLL_TOOL,
  BROWSER_CONSOLE_TOOL,
  BROWSER_NETWORK_TOOL,
  BROWSER_WAIT_FOR_TOOL,
  BROWSER_STATUS_TOOL,
  BROWSER_TABS_TOOL,
  BROWSER_CLOSE_TAB_TOOL,
  BROWSER_DIALOG_TOOL,
  BROWSER_RESIZE_TOOL,
  BROWSER_APPEARANCE_TOOL,
  BROWSER_SELECT_TOOL,
  BROWSER_SAVE_SCREENSHOT_TOOL,
  BROWSER_START_RECORDING_TOOL,
  BROWSER_STOP_RECORDING_TOOL,
]);

const tabId = z.string().min(1).optional();

const browserOpenInputSchema = z.object({ url: z.string().min(1), tab_id: tabId });
const browserTabInputSchema = z.object({ tab_id: tabId });
const browserClickInputSchema = z.object({ ref: z.string().min(1), tab_id: tabId });
const browserTypeInputSchema = z.object({
  ref: z.string().min(1),
  text: z.string(),
  submit: z.boolean().optional(),
  tab_id: tabId,
});
const browserPressInputSchema = z.object({ key: z.string().min(1).max(40), tab_id: tabId });
const browserScrollInputSchema = z.object({ dx: z.number().default(0), dy: z.number(), tab_id: tabId });
export const browserEvaluateInputSchema = z.object({ script: z.string().min(1).max(20_000), tab_id: tabId });
const browserEntriesInputSchema = z.object({
  count: z.number().int().min(1).max(200).default(50),
  tab_id: tabId,
});
const browserWaitForInputSchema = z.object({
  text: z.string().min(1).max(500).optional(),
  selector: z.string().min(1).max(500).optional(),
  url: z.string().min(1).max(2048).optional(),
  gone: z.boolean().optional(),
  timeout_ms: z.number().int().min(100).max(30_000).optional(),
  tab_id: tabId,
});
const browserCloseTabInputSchema = z.object({ tab_id: z.string().min(1) });
const browserDialogInputSchema = z.object({
  accept: z.boolean(),
  prompt_text: z.string().max(10_000).optional(),
  tab_id: tabId,
});
const browserResizeInputSchema = z.object({
  preset: z.string().min(1).max(60).optional(),
  width: z.number().int().min(240).max(3840).optional(),
  height: z.number().int().min(240).max(3840).optional(),
  fill: z.boolean().optional(),
  tab_id: tabId,
});
const browserAppearanceInputSchema = z.object({ appearance: z.enum(['system', 'light', 'dark']), tab_id: tabId });
const browserSelectInputSchema = z.object({
  ref: z.string().min(1),
  values: z.array(z.string()).min(1).max(50),
  tab_id: tabId,
});

export const startProcessInputSchema = z.object({
  /** A short name for the process, such as `api` or `web`. */
  name: z.string().trim().min(1).max(60),
  command: z.string().trim().min(1).max(4000),
  /** The folder to run in: the Session's own folder when left out, or an Opened Repo's. */
  folder: z.string().min(1).max(4096).optional(),
});
type StartProcessInput = z.infer<typeof startProcessInputSchema>;
const processOutputInputSchema = z.object({
  name: z.string().min(1),
  lines: z.number().int().min(1).max(500).default(100),
});
const stopProcessInputSchema = z.object({ name: z.string().min(1) });

/** What the browser tools call. The Browser module provides it. */
export interface BrowserTools {
  offers(sessionId: string): boolean;
  open(sessionId: string, url: string, tabId?: string): Promise<object>;
  snapshot(sessionId: string, tabId?: string): Promise<{ snapshot: string } & object>;
  screenshot(sessionId: string, tabId?: string): Promise<{ mimeType: 'image/jpeg'; base64: string }>;
  click(sessionId: string, ref: string, tabId?: string): Promise<object>;
  type(sessionId: string, ref: string, text: string, submit?: boolean, tabId?: string): Promise<object>;
  press(sessionId: string, key: string, tabId?: string): Promise<object>;
  scroll(sessionId: string, dx: number, dy: number, tabId?: string): Promise<object>;
  evaluate(sessionId: string, script: string, tabId?: string): Promise<string>;
  consoleEntries(sessionId: string, count: number, tabId?: string): Promise<object[]>;
  networkEntries(sessionId: string, count: number, tabId?: string): Promise<object[]>;
  waitFor(sessionId: string, target: z.infer<typeof browserWaitForInputSchema>, tabId?: string): Promise<object>;
  tabStatus(sessionId: string, tabId?: string): object;
  tabs(sessionId: string): object[];
  closeTab(sessionId: string, tabId: string): Promise<object>;
  dialog(sessionId: string, accept: boolean, promptText?: string, tabId?: string): Promise<object>;
  resize(sessionId: string, target: z.infer<typeof browserResizeInputSchema>, tabId?: string): Promise<object>;
  setAppearance(sessionId: string, appearance: 'system' | 'light' | 'dark', tabId?: string): Promise<object>;
  select(sessionId: string, ref: string, values: string[], tabId?: string): Promise<object>;
  saveScreenshot(sessionId: string, tabId?: string): Promise<{ name: string; size: number }>;
  startRecording(sessionId: string, tabId?: string): Promise<object>;
  stopRecording(sessionId: string, tabId?: string): Promise<{ name: string; size: number }>;
}

/** What the process tools call. The Processes module provides it. */
export interface ProcessTools {
  offers(sessionId: string): boolean;
  startForAgent(sessionId: string, input: StartProcessInput): Promise<{ name: string; state: string }>;
  outputOf(sessionId: string, name: string, lines: number): Promise<string>;
  stopByName(sessionId: string, name: string): Promise<{ name: string; state: string }>;
}

export type ToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
};

export const text = (value: unknown): ToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

/**
 * A Stop on the run ends the call: the tool answers at once with "Stopped by the operator." while the page's own work
 * finishes on its own. Two signals end it: the run's, and the one the MCP request carries when it is cancelled.
 */
export async function guarded(
  work: () => Promise<ToolResult>,
  failure: string,
  extra: unknown,
  runSignal: AbortSignal | undefined,
): Promise<ToolResult> {
  const signals = [runSignal, (extra as { signal?: AbortSignal } | undefined)?.signal].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  const stopped: ToolResult = { content: [{ type: 'text', text: 'Stopped by the operator.' }], isError: true };
  try {
    if (signals.some((signal) => signal.aborted)) return stopped;
    const ended = new Promise<ToolResult>((resolve) => {
      for (const signal of signals) signal.addEventListener('abort', () => resolve(stopped), { once: true });
    });
    return await Promise.race([work(), ended]);
  } catch (error) {
    const why = error instanceof ApiError ? error.message : failure;
    return { content: [{ type: 'text', text: why }], isError: true };
  }
}

/** The browser and process tools of one run. The runtime's PreToolUse hook logs each call. */
export function sessionTools(
  browser: BrowserTools | null,
  processes: ProcessTools | null,
  sessionId: string,
  runSignal?: AbortSignal,
) {
  const guard = (work: () => Promise<ToolResult>, failure: string, extra: unknown) =>
    guarded(work, failure, extra, runSignal);
  return [
    ...(browser
      ? [
          tool(
            'browser_open',
            "Opens a page in the Session's browser panel, which the operator watches. Loopback addresses only (localhost, 127.0.0.1, [::1]): a dev server this Session runs. Waits for the page to load. Start the server first with start_process, or ask the operator to.",
            browserOpenInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.open(sessionId, args.url, args.tab_id)),
                'The page did not open.',
                extra,
              ),
          ),
          tool(
            'browser_snapshot',
            'Returns the page as an accessibility tree. Each element has a ref such as e12; browser_click and browser_type take it. Read the page again after it changes.',
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(async () => text(await browser.snapshot(sessionId, args.tab_id)), 'No snapshot.', extra),
          ),
          tool(
            'browser_screenshot',
            'Takes a picture of the page. It is shown in the conversation and saved nowhere else; browser_save_screenshot keeps one.',
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const shot = await browser.screenshot(sessionId, args.tab_id);
                  return { content: [{ type: 'image' as const, data: shot.base64, mimeType: shot.mimeType }] };
                },
                'No screenshot.',
                extra,
              ),
          ),
          tool(
            'browser_click',
            'Clicks the element with this ref from the last browser_snapshot.',
            browserClickInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.click(sessionId, args.ref, args.tab_id)),
                'The click failed.',
                extra,
              ),
          ),
          tool(
            'browser_type',
            'Types text into the element with this ref, and presses Enter after it when submit is true.',
            browserTypeInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.type(sessionId, args.ref, args.text, args.submit ?? false, args.tab_id)),
                'The text was not typed.',
                extra,
              ),
          ),
          tool(
            'browser_press',
            'Presses one key on the page, such as Enter, Escape, Tab or ArrowDown.',
            browserPressInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.press(sessionId, args.key, args.tab_id)),
                'The key was not pressed.',
                extra,
              ),
          ),
          tool(
            'browser_scroll',
            'Scrolls the page by dx and dy pixels.',
            browserScrollInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.scroll(sessionId, args.dx, args.dy, args.tab_id)),
                'The page did not scroll.',
                extra,
              ),
          ),
          tool(
            'browser_evaluate',
            'Runs a script in the page and returns its result as JSON. Use browser_snapshot and browser_click first; use this for what they cannot read.',
            browserEvaluateInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.evaluate(sessionId, args.script, args.tab_id)),
                'The script failed.',
                extra,
              ),
          ),
          tool(
            'browser_console',
            "Returns the page's last console messages.",
            browserEntriesInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.consoleEntries(sessionId, args.count, args.tab_id)),
                'No console messages.',
                extra,
              ),
          ),
          tool(
            'browser_network',
            "Returns the page's last requests with their status.",
            browserEntriesInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.networkEntries(sessionId, args.count, args.tab_id)),
                'No requests.',
                extra,
              ),
          ),
          tool(
            'browser_wait_for',
            'Waits until the page shows the text, or an element matching the CSS selector, or its address contains url; with gone: true, until it no longer does. With none of them, waits for the page to finish loading. Default 10 s, at most 30 s.',
            browserWaitForInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const { tab_id, ...target } = args;
                  return text(await browser.waitFor(sessionId, target, tab_id));
                },
                'The wait failed.',
                extra,
              ),
          ),
          tool(
            'browser_status',
            "Returns a tab's address, title, load state, size, zoom, color scheme, whether it is recorded, and the dialog the page waits on, if any.",
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(async () => text(await browser.tabStatus(sessionId, args.tab_id)), 'No such tab.', extra),
          ),
          tool(
            'browser_tabs',
            "Lists the Session's browser tabs with their ids, addresses and who opened them. Pass a tab_id to the other browser tools to act on one.",
            {},
            (_args, extra) => guard(async () => text(await browser.tabs(sessionId)), 'No tabs.', extra),
          ),
          tool(
            'browser_close_tab',
            'Closes a browser tab by its id.',
            browserCloseTabInputSchema.shape,
            (args, extra) =>
              guard(async () => text(await browser.closeTab(sessionId, args.tab_id)), 'The tab did not close.', extra),
          ),
          tool(
            'browser_dialog',
            'Answers the alert, confirm or prompt the page waits on: accept true for OK (with prompt_text for a prompt), false for Cancel. The page does nothing else until it is answered.',
            browserDialogInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.dialog(sessionId, args.accept, args.prompt_text, args.tab_id)),
                'The dialog was not answered.',
                extra,
              ),
          ),
          tool(
            'browser_resize',
            "Sizes the page: a preset (iphone-se, iphone-14-pro-max, pixel-7, ipad-mini, laptop-1440x900, desktop-1920x1080), a width and height in CSS pixels, or fill: true for the panel's own size.",
            browserResizeInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const { tab_id, ...target } = args;
                  return text(await browser.resize(sessionId, target, tab_id));
                },
                'The page was not resized.',
                extra,
              ),
          ),
          tool(
            'browser_set_appearance',
            'Sets the color scheme the page sees (prefers-color-scheme): light, dark, or system.',
            browserAppearanceInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.setAppearance(sessionId, args.appearance, args.tab_id)),
                'The color scheme did not change.',
                extra,
              ),
          ),
          tool(
            'browser_select',
            'Picks options of the <select> with this ref from browser_snapshot, by value or by label.',
            browserSelectInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.select(sessionId, args.ref, args.values, args.tab_id)),
                'Nothing was selected.',
                extra,
              ),
          ),
          tool(
            'browser_save_screenshot',
            "Saves a picture of the page in the Session's Output files, where the operator can open it. Answers the file name.",
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const file = await browser.saveScreenshot(sessionId, args.tab_id);
                  return text(`Saved ${file.name} (${file.size} bytes) in the Session's Output files.`);
                },
                'No screenshot was saved.',
                extra,
              ),
          ),
          tool(
            'browser_start_recording',
            'Starts recording the tab to video. Stop it with browser_stop_recording; the video is saved in the Output files.',
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await browser.startRecording(sessionId, args.tab_id)),
                'The recording did not start.',
                extra,
              ),
          ),
          tool(
            'browser_stop_recording',
            "Stops the tab's recording and saves the video in the Session's Output files. Answers the file name.",
            browserTabInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const file = await browser.stopRecording(sessionId, args.tab_id);
                  return text(`Saved ${file.name} (${file.size} bytes) in the Session's Output files.`);
                },
                'The recording did not stop.',
                extra,
              ),
          ),
        ]
      : []),
    ...(processes
      ? [
          tool(
            'start_process',
            "Starts a long-running command, such as a dev server, in the Session's Terminals panel. It runs as the operator, with the Repo's environment, and keeps running after your turn. Give a short name and the command. Then read its output with process_output and open its address with browser_open.",
            startProcessInputSchema.shape,
            (args, extra) =>
              guard(
                async () => {
                  const started = await processes.startForAgent(sessionId, args);
                  return text(
                    `Started ${started.name} (${started.state}). Read its output with process_output; open its address with browser_open once it listens.`,
                  );
                },
                'The process did not start.',
                extra,
              ),
          ),
          tool(
            'process_output',
            "Returns the last lines of a Session process's output, such as the address a dev server listens on.",
            processOutputInputSchema.shape,
            (args, extra) =>
              guard(
                async () => text(await processes.outputOf(sessionId, args.name, args.lines)),
                'No such process.',
                extra,
              ),
          ),
          tool(
            'stop_process',
            'Stops a process of this Session by name.',
            stopProcessInputSchema.shape,
            (args, extra) =>
              guard(async () => text(await processes.stopByName(sessionId, args.name)), 'No such process.', extra),
          ),
        ]
      : []),
  ];
}
