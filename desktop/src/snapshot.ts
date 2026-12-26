import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SNAPSHOT_TEXT_LIMIT } from '@ops-console/shared';

/** Runs a program; answers its exit code and standard output. Never rejects: a missing program answers code -1. */
export type RunTool = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: Buffer }>;

export const runTool: RunTool = (file, args, timeoutMs) =>
  new Promise((resolve) =>
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        resolve({ code, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '') });
      },
    ),
  );

/** Linux's screenshot tools, in the order a SnapShot tries them. */
export const LINUX_TOOLS = ['gnome-screenshot', 'spectacle', 'grim', 'flameshot', 'scrot'] as const;
export type LinuxTool = (typeof LINUX_TOOLS)[number];

/** The first Linux tool on PATH; grim counts only with slurp, which picks its region. */
export function linuxTool(has: (program: string) => boolean): LinuxTool | null {
  for (const tool of LINUX_TOOLS) {
    if (tool === 'grim' ? has('grim') && has('slurp') : has(tool)) return tool;
  }
  return null;
}

/** How long the operator may take to pick a region or window. */
export const PICK_MS = 120_000;
/** Snipping Tool leaves its clip on the clipboard; a SnapShot waits this long for one, checking twice a second. */
export const CLIP_WAIT_MS = 60_000;
export const CLIP_POLL_MS = 500;
const TEXT_MS = 15_000;

/** System Events' text of the front window: every value, name and description it has, one per line. */
export const MAC_TEXT_SCRIPT = `tell application "System Events"
  set proc to first application process whose frontmost is true
  set out to {}
  try
    set w to front window of proc
  on error
    return ""
  end try
  repeat with e in (entire contents of w)
    try
      set v to value of e
      if v is not missing value and (class of v is text) and v is not "" then set end of out to v
    end try
    try
      set n to name of e
      if n is not missing value and n is not "" then set end of out to n
    end try
  end repeat
  set AppleScript's text item delimiters to linefeed
  return out as text
end tell`;

/** UI Automation's names and values of the foreground window's elements, one per line. */
export const WINDOWS_TEXT_SCRIPT = [
  'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes;',
  'Add-Type -Name W -Namespace S -MemberDefinition \'[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();\';',
  '$w=[System.Windows.Automation.AutomationElement]::FromHandle([S.W]::GetForegroundWindow());',
  'if(-not $w){exit 0};',
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
  '$all=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition);',
  'foreach($e in $all){$n=$e.Current.Name;if($n){$n};',
  '$p=$null;if($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$p)){$v=$p.Current.Value;if($v -and $v -ne $n){$v}}}',
].join('');

/** The window text, its lines once each in order, empty lines gone, cut at the limit. */
export function cleanText(raw: string): string | null {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    lines.push(trimmed);
  }
  const text = lines.join('\n');
  if (text === '') return null;
  return text.length > SNAPSHOT_TEXT_LIMIT ? text.slice(0, SNAPSHOT_TEXT_LIMIT) : text;
}

export type SnapShotDeps = {
  platform: NodeJS.Platform;
  run: RunTool;
  /** Whether `program` is on PATH (Linux). */
  has: (program: string) => boolean;
  /** macOS: whether the app may record the screen and read other apps' windows. */
  permissions: () => { screen: boolean; accessibility: boolean };
  /** Windows: the clipboard's image as PNG, or null; and opens Snipping Tool's clip. */
  clipboardImage: () => Promise<Buffer | null>;
  openClip: () => void;
  wait: (ms: number) => Promise<void>;
};

export type SnapShotResult =
  | { kind: 'captured'; image: Buffer; text: string | null }
  | { kind: 'permission'; screen: boolean; accessibility: boolean }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string };

export const NO_LINUX_TOOL =
  'No screenshot tool found. Install gnome-screenshot, spectacle, grim with slurp, flameshot or scrot.';

/**
 * A SnapShot: the window text first, while the window the operator was in is still in front, then the OS's own
 * screenshot tool for a region or a window. `withText` false takes the image alone, as Take without text does.
 */
export async function takeSnapShot(deps: SnapShotDeps, withText = true): Promise<SnapShotResult> {
  const mac = deps.platform === 'darwin';
  if (mac) {
    const granted = deps.permissions();
    if (!granted.screen || (withText && !granted.accessibility)) return { kind: 'permission', ...granted };
  }
  const text = withText ? await readWindowText(deps) : null;
  const image = await capture(deps);
  if (image === 'no-tool') return { kind: 'failed', message: NO_LINUX_TOOL };
  if (image === null) return { kind: 'cancelled' };
  return { kind: 'captured', image, text };
}

async function readWindowText(deps: SnapShotDeps): Promise<string | null> {
  if (deps.platform === 'darwin') {
    const answer = await deps.run('osascript', ['-e', MAC_TEXT_SCRIPT], TEXT_MS);
    return answer.code === 0 ? cleanText(answer.stdout.toString('utf8')) : null;
  }
  if (deps.platform === 'win32') {
    const answer = await deps.run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TEXT_SCRIPT],
      TEXT_MS,
    );
    return answer.code === 0 ? cleanText(answer.stdout.toString('utf8')) : null;
  }
  return null;
}

/**
 * The image a tool writes to the path `take` gets, or null when it left none (a cancelled capture). The path is in a
 * folder only the operator can open, gone afterwards.
 */
async function throughFile(take: (file: string) => Promise<unknown>): Promise<Buffer | null> {
  const folder = await mkdtemp(path.join(tmpdir(), 'ops-console-snapshot-'));
  try {
    const file = path.join(folder, 'shot.png');
    await take(file);
    const bytes = await readFile(file).catch(() => null);
    return bytes !== null && bytes.length > 0 ? bytes : null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function capture(deps: SnapShotDeps): Promise<Buffer | null | 'no-tool'> {
  if (deps.platform === 'win32') return clip(deps);
  if (deps.platform === 'darwin') {
    return throughFile((file) => deps.run('screencapture', ['-i', '-x', '-t', 'png', file], PICK_MS));
  }
  const tool = linuxTool(deps.has);
  if (tool === null) return 'no-tool';
  if (tool === 'flameshot') {
    const answer = await deps.run('flameshot', ['gui', '--raw'], PICK_MS);
    return answer.code === 0 && answer.stdout.length > 0 ? answer.stdout : null;
  }
  if (tool === 'grim') {
    const region = await deps.run('slurp', [], PICK_MS);
    const geometry = region.stdout.toString('utf8').trim();
    if (region.code !== 0 || geometry === '') return null;
    return throughFile((file) => deps.run('grim', ['-g', geometry, file], PICK_MS));
  }
  const args: Record<Exclude<LinuxTool, 'flameshot' | 'grim'>, string[]> = {
    'gnome-screenshot': ['-a', '-f'],
    spectacle: ['-r', '-b', '-n', '-o'],
    scrot: ['-s', '-o'],
  };
  return throughFile((file) => deps.run(tool, [...args[tool], file], PICK_MS));
}

/** Snipping Tool's clip: a new image on the clipboard; Escape leaves none, and the wait runs out. */
async function clip(deps: SnapShotDeps): Promise<Buffer | null> {
  const before = await deps.clipboardImage();
  deps.openClip();
  for (let waited = 0; waited < CLIP_WAIT_MS; waited += CLIP_POLL_MS) {
    await deps.wait(CLIP_POLL_MS);
    const now = await deps.clipboardImage();
    if (now !== null && (before === null || !now.equals(before))) return now;
  }
  return null;
}

/** The SnapShot shortcut as the OS writes it. */
export function shortcutLabel(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'Cmd+Shift+Option+S' : 'Ctrl+Shift+Alt+S';
}

/** System Settings at the pane for a SnapShot permission (macOS). */
export function permissionPane(pane: 'screen' | 'accessibility'): string {
  return `x-apple.systempreferences:com.apple.preference.security?${pane === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'}`;
}
