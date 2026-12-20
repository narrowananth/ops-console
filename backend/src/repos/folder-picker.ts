import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { findOnPath } from '../common/platform';
import { powershellEnv } from '../processes/powershell';

const exec = promisify(execFile);

export const FOLDER_PICKER = Symbol('FOLDER_PICKER');

/** The operating system's own folder dialog, opened on this machine. Tests replace it. */
export interface FolderPicker {
  /** The chosen folders, one or more; empty when the operator closes the dialog. */
  pick(options?: PickOptions): Promise<string[]>;
}

/** The dialog asks for several git repositories unless told otherwise. */
export type PickOptions = { prompt?: string; multiple?: boolean };

const DEFAULT_PROMPT = 'Choose one or more git repositories';
/** The operator may leave the dialog open a while. */
const DIALOG_MS = 10 * 60_000;
/** The Windows dialog reads its title from here, so no text from a request reaches the script. */
const PROMPT_VAR = 'OPS_CONSOLE_PICK_PROMPT';

/** Runs a dialog program and answers what it printed; rejects with `code` (its exit code) and `stderr` when it fails. */
export type DialogRun = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;

const runDialog: DialogRun = async (file, args, env) =>
  (await exec(file, args, { env, timeout: DIALOG_MS, windowsHide: true })).stdout;

/** One folder path per line: a path can hold any character but a line break. */
const appleScript = ({ prompt = DEFAULT_PROMPT, multiple = true }: PickOptions) => [
  'tell application "System Events" to activate',
  `set picked to choose folder with prompt ${JSON.stringify(prompt)}${multiple ? ' with multiple selections allowed' : ''}`,
  'set out to ""',
  'if class of picked is not list then set picked to {picked}',
  'repeat with folder_ in picked',
  'set out to out & POSIX path of folder_ & linefeed',
  'end repeat',
  'return out',
];

/** Windows' folder dialog from a fixed script: one folder, printed as UTF-8; nothing when closed. */
const WINDOWS_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  `$dialog.Description = $env:${PROMPT_VAR}`,
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
  'if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }',
].join('; ');

const exitCode = (error: unknown): unknown => (error as { code?: unknown }).code;
const failed = (tool: string) => new ApiError(502, ErrorCode.UpstreamFailed, `The folder dialog (${tool}) failed`);

/**
 * The OS's own folder dialog: the Finder's through `osascript` on macOS, `zenity` or `kdialog` on a Linux desktop, the
 * PowerShell folder dialog on Windows. The daemon is local-only (ADR 0003), so the dialog is on the operator's screen.
 */
export class SystemFolderPicker implements FolderPicker {
  constructor(
    private readonly platform: string = process.platform,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly run: DialogRun = runDialog,
  ) {}

  async pick(options: PickOptions = {}): Promise<string[]> {
    if (this.platform === 'darwin') return this.mac(options);
    if (this.platform === 'win32') return this.windows(options);
    return this.linux(options);
  }

  private async mac(options: PickOptions): Promise<string[]> {
    try {
      const out = await this.run(
        'osascript',
        appleScript(options).flatMap((line) => ['-e', line]),
        this.env,
      );
      return paths(out);
    } catch (error) {
      // -128 is "User canceled".
      if (String((error as { stderr?: unknown }).stderr).includes('-128')) return [];
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'The folder dialog failed');
    }
  }

  /** zenity first, then kdialog; exit code 1 is the operator closing either one. */
  private async linux({ prompt = DEFAULT_PROMPT, multiple = true }: PickOptions): Promise<string[]> {
    if (!this.env.DISPLAY && !this.env.WAYLAND_DISPLAY) {
      throw new ApiError(409, ErrorCode.InvalidState, 'No desktop to show the folder dialog on: type the path instead');
    }
    const zenity = findOnPath('zenity', this.platform, this.env);
    const kdialog = zenity === null ? findOnPath('kdialog', this.platform, this.env) : null;
    if (zenity === null && kdialog === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The folder dialog needs zenity or kdialog, and neither is installed: type the path instead',
      );
    }
    const [bin, args, tool] =
      zenity !== null
        ? [
            zenity,
            [
              '--file-selection',
              '--directory',
              `--title=${prompt}`,
              ...(multiple ? ['--multiple', '--separator=\n'] : []),
            ],
            'zenity',
          ]
        : [kdialog as string, ['--getexistingdirectory', os.homedir(), '--title', prompt], 'kdialog'];
    try {
      return paths(await this.run(bin, args, this.env));
    } catch (error) {
      if (exitCode(error) === 1) return [];
      throw failed(tool);
    }
  }

  /** One folder: Windows' dialog picks no more. */
  private async windows({ prompt = DEFAULT_PROMPT }: PickOptions): Promise<string[]> {
    try {
      const out = await this.run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_SCRIPT],
        { ...powershellEnv(this.env), [PROMPT_VAR]: prompt },
      );
      return paths(out);
    } catch {
      throw failed('PowerShell');
    }
  }
}

/** One path a line, with no trailing separator but on a root. */
function paths(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/(.)[\\/]$/, (match, kept: string) => (kept === ':' ? match : kept)))
    .filter(Boolean);
}
