import { z } from 'zod';

export enum TabOpener {
  Operator = 'operator',
  Agent = 'agent',
}

export enum ProcessState {
  Running = 'running',
  Exited = 'exited',
  Stopped = 'stopped',
}

/** Where Google Chrome lives on macOS. */
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** The names Chrome and Chromium install under on Linux, Google's first. */
export const LINUX_CHROMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

/**
 * Where the Browser panel looks for Chrome when `OPS_CONSOLE_CHROME_PATH` names none: full paths on macOS and Windows,
 * program names on the PATH on Linux. The daemon and `ops-console browser setup` look in the same places.
 */
export function chromeCandidates(
  platform: string,
  env: Record<string, string | undefined>,
  join: (...parts: string[]) => string = (...parts) => parts.join(platform === 'win32' ? '\\' : '/'),
): { paths: string[]; onPath: string[] } {
  if (platform === 'linux') return { paths: [], onPath: LINUX_CHROMES };
  if (platform === 'win32') {
    // For every user, either Program Files, else for the user alone.
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(
      (root): root is string => !!root,
    );
    return { paths: roots.map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')), onPath: [] };
  }
  return { paths: [MAC_CHROME], onPath: [] };
}

export enum ChromeState {
  Ready = 'ready',
  Missing = 'missing',
}

export enum TabAction {
  Back = 'back',
  Forward = 'forward',
  Reload = 'reload',
  Stop = 'stop',
}

/** The console's usual ports: the installed app and the dev frontend and backend. The daemon adds the one it listens on. */
export const CONSOLE_PORTS = [4545, 4555, 4556] as const;

/** `width` and `height` null means the panel's own size. */
export const viewportSchema = z.object({
  preset: z.string().nullable(),
  width: z.number().int().min(240).max(3840).nullable(),
  height: z.number().int().min(240).max(3840).nullable(),
  scale: z.number().min(1).max(4),
  rotated: z.boolean(),
});
export type Viewport = z.infer<typeof viewportSchema>;

export const FILL_VIEWPORT: Viewport = { preset: null, width: null, height: null, scale: 1, rotated: false };

export const VIEWPORT_PRESETS: readonly { id: string; label: string; width: number; height: number; scale: number }[] =
  [
    { id: 'iphone-se', label: 'iPhone SE', width: 375, height: 667, scale: 2 },
    { id: 'iphone-14-pro-max', label: 'iPhone 14 Pro Max', width: 430, height: 932, scale: 3 },
    { id: 'pixel-7', label: 'Pixel 7', width: 412, height: 915, scale: 2.625 },
    { id: 'ipad-mini', label: 'iPad Mini', width: 768, height: 1024, scale: 2 },
    { id: 'laptop-1440x900', label: 'Desktop 1440×900', width: 1440, height: 900, scale: 1 },
    { id: 'desktop-1920x1080', label: 'Desktop 1920×1080', width: 1920, height: 1080, scale: 1 },
  ];

export const pageDialogSchema = z.object({
  kind: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']),
  message: z.string(),
  /** A prompt's text field as the page filled it. */
  default_value: z.string(),
});
export type PageDialog = z.infer<typeof pageDialogSchema>;

export const tabSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  url: z.string(),
  title: z.string(),
  favicon: z.string().nullable(),
  loading: z.boolean(),
  can_back: z.boolean(),
  can_forward: z.boolean(),
  viewport: viewportSchema,
  opened_by: z.enum(TabOpener),
  error: z.string().nullable(),
  /** Outside hosts the page called, for the operator to read. Nothing is blocked. */
  called_hosts: z.array(z.string()),
  /** True while an agent tool call is running on this tab. */
  agent_active: z.boolean(),
  /** Set while the page waits for the operator to pick a file. */
  file_chooser: z.object({ multiple: z.boolean() }).nullable(),
  /** The page's zoom: 1 is 100%. */
  zoom: z.number().default(1),
  /** The `prefers-color-scheme` the page sees: `system` leaves Chrome's own. */
  appearance: z.enum(['system', 'light', 'dark']).default('system'),
  /** A dialog the page raised, waiting for the operator or the agent to answer it. */
  dialog: pageDialogSchema.nullable().default(null),
  /** `operator` while the operator took the tab from the agent: the agent's tools leave it alone until handed back. */
  control: z.enum(['operator']).nullable().default(null),
  /** Set while the tab is being recorded. */
  recording: z.object({ started_at: z.string() }).nullable().default(null),
});
export type Tab = z.infer<typeof tabSchema>;

export const browserStateSchema = z.object({
  chrome: z.enum(ChromeState),
  tabs: z.array(tabSchema),
  /** The cookie jar the Session's Chrome uses: `session`, `incognito` or a named profile's id. */
  profile: z.string().default('session'),
});
export type BrowserState = z.infer<typeof browserStateSchema>;

export const chooseFilesBodySchema = z.object({ ids: z.array(z.string().min(1)).max(50) });

export const stagedFileSchema = z.object({ id: z.string(), name: z.string(), size: z.number().int() });
export type StagedFile = z.infer<typeof stagedFileSchema>;

export const createTabBodySchema = z.object({ url: z.string().min(1).max(2048).optional() });
export type CreateTabBody = z.infer<typeof createTabBodySchema>;

export const patchTabBodySchema = z.object({
  url: z.string().min(1).max(2048).optional(),
  action: z.enum(TabAction).optional(),
  viewport: viewportSchema.optional(),
  zoom: z.number().min(0.25).max(5).optional(),
  appearance: z.enum(['system', 'light', 'dark']).optional(),
  /** Answers the page's dialog: OK (with a prompt's text) or Cancel. */
  dialog: z.object({ accept: z.boolean(), prompt_text: z.string().max(10_000).optional() }).optional(),
  /** True takes the tab from the agent; false hands it back. */
  take_control: z.boolean().optional(),
});
export type PatchTabBody = z.infer<typeof patchTabBodySchema>;

export const sessionProcessSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  name: z.string(),
  command: z.string(),
  folder: z.string(),
  state: z.enum(ProcessState),
  exit_code: z.number().int().nullable(),
  started_at: z.string(),
  started_by: z.enum(TabOpener),
  /** The Action it runs (`script.<id>.run`); null for a terminal or another script. */
  action_id: z.string().nullable().default(null),
  /** `setup` or `settle` when the console started it for the worktree or a settle. */
  role: z.enum(['setup', 'settle']).nullable().default(null),
  /** Its Action's `previewUrl`, which the Browser panel opens. */
  preview_url: z.string().nullable().default(null),
  stop_on_settle: z.boolean().default(false),
  /**
   * The program a terminal's shell is running in front, as `vim` or `pnpm`, while it runs one; null while the shell waits
   * at its prompt, and for a process that is not running.
   */
  busy_with: z.string().nullable().default(null),
});
export type SessionProcess = z.infer<typeof sessionProcessSchema>;

const localServerSchema = z.object({
  port: z.number().int(),
  process: z.string(),
  folder: z.string(),
  /** Set when the server runs in this Session's folders or under one of its processes. */
  session_id: z.string().nullable(),
  process_id: z.string().nullable(),
});
export type LocalServer = z.infer<typeof localServerSchema>;

export const localServersSchema = z.object({ servers: z.array(localServerSchema) });

/** One thing a folder can run: a package script, a make or just recipe, or a toolchain's usual command. */
const scriptSchema = z.object({
  /** `source:name`, which the start of a process names. */
  id: z.string(),
  /** The tool that lists it: `package.json`, `Makefile`, `Cargo`, `Go` and so on. */
  source: z.string(),
  name: z.string(),
  /** The command line that runs it, as the terminal shows it: `pnpm run dev`, `make test`. */
  run: z.string(),
  /** What it does, when the project says: a script's body or a recipe's first line. */
  command: z.string(),
  /** An Action's icon (`play`, `test`…); absent for a script the folder's tools list. */
  icon: z.string().optional(),
});
export type Script = z.infer<typeof scriptSchema>;

export const scriptsSchema = z.object({
  scripts: z.array(scriptSchema),
  /** The Session Repo's `ops-console.json` cannot be read: why, and its scripts are left out. */
  action_error: z.string().optional(),
});
export type Scripts = z.infer<typeof scriptsSchema>;

/** `script` or `command`, not both; neither opens a shell. */
export const createProcessBodySchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    command: z.string().min(1).max(4000).optional(),
    script: z.string().min(1).max(200).optional(),
    folder: z.string().min(1).max(4096).optional(),
  })
  .refine((body) => !(body.command && body.script), { message: 'Give a command or a script, not both' });
export type CreateProcessBody = z.infer<typeof createProcessBodySchema>;

/**
 * `POST /processes/:id/open-file`: a file a terminal printed, in the order to try. A relative path is read from the
 * shell's current folder; the first that is a file opens in the editor at its line and column.
 */
export const openTerminalFileBodySchema = z.object({
  candidates: z
    .array(
      z.object({
        path: z.string().min(1).max(4096),
        line: z.number().int().min(1).optional(),
        column: z.number().int().min(1).optional(),
      }),
    )
    .min(1)
    .max(8),
});
export type OpenTerminalFileBody = z.infer<typeof openTerminalFileBodySchema>;

/** `POST /processes/:id/open-url`: what a terminal's `$BROWSER` opens in the Session's Browser panel. */
export const openTerminalUrlBodySchema = z.object({ url: z.string().min(1).max(2048) });

const modifiers = z.number().int().min(0).max(15);

/**
 * What an element pick takes from the page, for the operator's prompt. It never holds a typed value, a cookie, storage or
 * the page's full DOM; secret-looking text is redacted. `crop` is a base64 JPEG of the element, null when the element
 * holds something typed or is out of view.
 */
export const elementCaptureSchema = z.object({
  page_url: z.string(),
  page_title: z.string(),
  tag: z.string(),
  /** A CSS path from `body` that finds the element: an id or test id where one is unique, `:nth-of-type` otherwise. */
  selector: z.string(),
  id: z.string().nullable(),
  classes: z.array(z.string()),
  role: z.string().nullable(),
  /** The accessible name. */
  name: z.string(),
  /** The element's visible text, cut to a few hundred characters. */
  text: z.string(),
  attributes: z.record(z.string(), z.string()),
  /** The element's HTML with input values removed, cut to about 2 KB. */
  html: z.string(),
  /** The element's box in the page's CSS pixels. */
  box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  styles: z.record(z.string(), z.string()),
  crop: z.string().nullable(),
});
export type ElementCapture = z.infer<typeof elementCaptureSchema>;

export const MAX_PASTED_FILES = 10;
/** A pasted or dropped file's size limit, in bytes. */
export const MAX_PASTED_FILE_BYTES = 10_000_000;

const pastedFileSchema = z.object({
  name: z.string().max(255),
  type: z.string().max(100),
  /** Base64 of the file's bytes. */
  data: z.string().max(Math.ceil((MAX_PASTED_FILE_BYTES * 4) / 3) + 4),
});
export type PastedFile = z.infer<typeof pastedFileSchema>;

/** Browser panel to daemon, over `/browser/:tabId`. */
export const browserClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('mouse'),
    action: z.enum(['move', 'down', 'up', 'wheel']),
    x: z.number(),
    y: z.number(),
    button: z.enum(['left', 'middle', 'right', 'none']).default('none'),
    click_count: z.number().int().min(0).max(3).default(0),
    delta_x: z.number().default(0),
    delta_y: z.number().default(0),
    modifiers: modifiers.default(0),
  }),
  z.object({
    type: z.literal('key'),
    action: z.enum(['down', 'up']),
    key: z.string().max(40),
    code: z.string().max(40),
    text: z.string().max(8).optional(),
    modifiers: modifiers.default(0),
    /** Chrome editing commands the key stands for (`selectAll`, `moveWordLeft`, ...): what a Mac's key bindings do. */
    commands: z
      .array(z.string().regex(/^[a-zA-Z]{1,60}$/))
      .max(4)
      .optional(),
    /** A held key's repeat. */
    repeat: z.boolean().optional(),
  }),
  z.object({ type: z.literal('text'), text: z.string().max(100_000) }),
  /**
   * What the operator pasted or dropped: text goes in at the caret; files go to the page's focused file field, or to
   * what is at `x`, `y` (the page's CSS pixels) for a drop. Each file's bytes are base64.
   */
  z.object({
    type: z.literal('paste'),
    text: z.string().max(100_000).optional(),
    files: z.array(pastedFileSchema).max(MAX_PASTED_FILES).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  /** Text an input method composed (accents, CJK, emoji), to be inserted as typed. */
  z.object({ type: z.literal('compose'), text: z.string().max(1000) }),
  z.object({
    type: z.literal('resize'),
    width: z.number().int().min(100).max(3840),
    height: z.number().int().min(100).max(3840),
    /** The viewer's device pixels per CSS pixel: a Fill page is drawn at it, so a sharp screen gets sharp frames. */
    dpr: z.number().min(1).max(3).default(1),
  }),
  z.object({ type: z.literal('focus') }),
  /** Pick mode: `start` and `end` switch it for this viewer; `hover` and `click` carry a point in the page's CSS pixels. */
  z.object({
    type: z.literal('pick'),
    action: z.enum(['start', 'end', 'hover', 'click']),
    x: z.number().default(0),
    y: z.number().default(0),
  }),
  /** The option the operator chose in a page's `<select>` menu, by index; -1 closes it unchanged. */
  z.object({ type: z.literal('select_choose'), id: z.string().max(64), index: z.number().int().min(-1) }),
]);
export type BrowserClientMessage = z.infer<typeof browserClientMessageSchema>;

/**
 * Daemon to browser panel, as JSON text. A page frame is not here: it is a binary message, `FRAME_HEADER_BYTES` of the
 * page's CSS width and height (two big-endian uint32) and then the JPEG, which has that many pixels times the page's
 * device scale.
 */
export const browserServerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tab'), tab: tabSchema }),
  z.object({ type: z.literal('dialog'), kind: z.string(), message: z.string() }),
  z.object({ type: z.literal('closed') }),
  /** The element a `pick` click captured, for the viewer that clicked; pick mode stays on. */
  z.object({ type: z.literal('picked'), capture: elementCaptureSchema }),
  z.object({ type: z.literal('pick_failed'), message: z.string() }),
  /** The page's selection after the viewer's copy or cut, for the viewer to put on the operator's clipboard. */
  z.object({ type: z.literal('clipboard'), text: z.string() }),
  /** Where the agent acts on the page, in the page's CSS pixels, for the panel to draw its cursor. */
  z.object({
    type: z.literal('agent_cursor'),
    x: z.number(),
    y: z.number(),
    action: z.enum(['click', 'type', 'press', 'scroll', 'hover', 'select']),
  }),
  /** A `<select>` the operator opened: headless Chrome draws no menu, so the panel draws one and answers `select_choose`. */
  z.object({
    type: z.literal('select_menu'),
    id: z.string(),
    options: z.array(
      z.object({ label: z.string(), value: z.string(), disabled: z.boolean(), group: z.string().nullable() }),
    ),
    selected: z.number().int(),
    /** The select's box in the page's CSS pixels. */
    box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  }),
  /** The menu `id` closed on its own: the page navigated, or another viewer chose. */
  z.object({ type: z.literal('select_closed'), id: z.string() }),
  /** A recording ended on its own, at its size cap or with the tab: the file is in the Session's Output files. */
  z.object({ type: z.literal('recording_saved'), name: z.string(), size: z.number().int(), reason: z.string() }),
]);
export type BrowserServerMessage = z.infer<typeof browserServerMessageSchema>;

const FRAME_HEADER_BYTES = 8;

/** The CSS size of a frame's page, as the first bytes of its binary message. */
export function frameHeader(width: number, height: number): Uint8Array {
  const header = new Uint8Array(FRAME_HEADER_BYTES);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  return header;
}

/** The page size at the start of a binary frame message and where its JPEG begins. */
export function readFrameHeader(
  message: ArrayBuffer,
): { width: number; height: number; jpeg: Uint8Array<ArrayBuffer> } | null {
  if (message.byteLength <= FRAME_HEADER_BYTES) return null;
  const view = new DataView(message);
  return {
    width: view.getUint32(0),
    height: view.getUint32(4),
    jpeg: new Uint8Array(message, FRAME_HEADER_BYTES),
  };
}

/**
 * Process stream, over `/processes/:id`. A socket opened with `?observe` watches only: the daemon drops its input and
 * resizes.
 */
export const processClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), data: z.string().max(100_000) }),
  z.object({
    type: z.literal('resize'),
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(2).max(300),
  }),
  /** Clear: the daemon forgets the output it kept and tells every viewer to clear its screen. */
  z.object({ type: z.literal('clear') }),
]);
export type ProcessClientMessage = z.infer<typeof processClientMessageSchema>;

const processServerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('output'), data: z.string() }),
  z.object({ type: z.literal('exit'), code: z.number().int().nullable() }),
  /** Someone cleared the terminal: the viewer clears its screen and scrollback. */
  z.object({ type: z.literal('clear') }),
]);
export type ProcessServerMessage = z.infer<typeof processServerMessageSchema>;
