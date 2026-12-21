import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, appendFile, lstat, mkdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { DesktopCliState } from '@ops-console/shared';

/** The line Add to PATH writes under, so it is found again and never written twice. */
export const PATH_MARK = '# Added by Ops Console';

export type CliCommandDeps = {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  /** The installed console's own command (`current/bin/ops-console`), whether or not it is installed. */
  command: string;
  /** The PATH a terminal opened now gets: the login shell's, or on Windows the registry's. */
  loginPath: () => Promise<string>;
  /** Windows: puts the folder on the user's PATH in the registry, as `install.ps1` does. */
  addWindowsPath?: (folder: string) => Promise<void>;
};

const exists = (file: string) =>
  access(file, constants.F_OK).then(
    () => true,
    () => false,
  );

/** The shell profile Add to PATH writes to, by the login shell; null for a shell it cannot handle. */
export function shellProfile(
  deps: Pick<CliCommandDeps, 'platform' | 'home' | 'env'>,
): { file: string; line: string } | null {
  const shell = path.basename(deps.env.SHELL ?? (deps.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'));
  if (shell === 'zsh') {
    return { file: path.join(deps.env.ZDOTDIR || deps.home, '.zshrc'), line: 'export PATH="$PATH:$HOME/.local/bin"' };
  }
  if (shell === 'bash' && deps.platform !== 'darwin') {
    return { file: path.join(deps.home, '.bashrc'), line: 'export PATH="$PATH:$HOME/.local/bin"' };
  }
  if (shell === 'fish') {
    return {
      file: path.join(deps.home, '.config', 'fish', 'config.fish'),
      line: 'fish_add_path --append --path $HOME/.local/bin',
    };
  }
  return null;
}

/**
 * Settings › About › ops-console command, as t3code's `t3` command row: a link to the installed console's command in
 * a folder of the user's own, Remove, and Add to PATH for a terminal that does not find it. A command another install
 * put first on PATH is left in place.
 */
export class CliCommand {
  private problem: string | null = null;

  constructor(private readonly deps: CliCommandDeps) {}

  /** Where the link goes: `~/.local/bin`, or on Windows the install's own `bin`, which holds its launcher. */
  get linkPath(): string {
    if (this.deps.platform === 'win32')
      return path.join(path.dirname(path.dirname(path.dirname(this.deps.command))), 'bin', 'ops-console.cmd');
    return path.join(this.deps.home, '.local', 'bin', 'ops-console');
  }

  private async ours(file: string): Promise<boolean> {
    if (this.deps.platform === 'win32') return file.toLowerCase() === this.linkPath.toLowerCase();
    try {
      const [left, right] = await Promise.all([realpath(file), realpath(this.deps.command)]);
      return left === right;
    } catch {
      return false;
    }
  }

  /** The first `ops-console` a terminal finds on `searchPath`. */
  private async first(searchPath: string): Promise<string | null> {
    const names =
      this.deps.platform === 'win32' ? ['ops-console.cmd', 'ops-console.exe', 'ops-console.ps1'] : ['ops-console'];
    for (const folder of searchPath.split(this.deps.platform === 'win32' ? ';' : ':')) {
      if (!folder) continue;
      for (const name of names) {
        const candidate = path.join(folder, name);
        if (await exists(candidate)) return candidate;
      }
    }
    return null;
  }

  async state(): Promise<DesktopCliState> {
    const installed = await exists(this.deps.command);
    const link = (await lstat(this.linkPath).catch(() => null)) ? this.linkPath : null;
    const searchPath = await this.deps.loginPath();
    const found = await this.first(searchPath);
    const onPath = found !== null && (await this.ours(found));
    const shadowedBy = found !== null && !onPath ? found : null;
    const folder = path.dirname(this.linkPath);
    const separator = this.deps.platform === 'win32' ? ';' : ':';
    const folderOnPath = searchPath.split(separator).some((one) => path.resolve(one) === path.resolve(folder));
    let pathSetup: DesktopCliState['path_setup'] = null;
    if (installed && link !== null && !onPath && shadowedBy === null && !folderOnPath) {
      if (this.deps.platform === 'win32') pathSetup = { file: 'your user PATH', added: false };
      else {
        const profile = shellProfile(this.deps);
        if (profile) {
          const text = await readFile(profile.file, 'utf8').catch(() => '');
          pathSetup = { file: profile.file, added: text.includes(profile.line) };
        }
      }
    }
    return {
      command: installed ? this.deps.command : null,
      link,
      on_path: onPath,
      shadowed_by: shadowedBy,
      path_setup: pathSetup,
      problem: this.problem,
    };
  }

  private async done(problem: string | null): Promise<DesktopCliState> {
    this.problem = problem;
    return this.state();
  }

  /** Links the command into `~/.local/bin`, replacing only a link of its own. */
  async install(): Promise<DesktopCliState> {
    if (!(await exists(this.deps.command))) return this.done('The ops-console command needs an installed console.');
    if (this.deps.platform === 'win32') return this.done(null);
    const existing = await lstat(this.linkPath).catch(() => null);
    if (existing && !(existing.isSymbolicLink() && (await this.ours(this.linkPath)))) {
      return this.done(`Another ops-console is already at ${this.linkPath}; Ops Console leaves it in place.`);
    }
    try {
      await mkdir(path.dirname(this.linkPath), { recursive: true });
      await rm(this.linkPath, { force: true });
      await symlink(this.deps.command, this.linkPath);
      return this.done(null);
    } catch (error) {
      return this.done(`Could not install ops-console: ${(error as Error).message}`);
    }
  }

  /** Removes the link it made; anything else at that place stays. */
  async remove(): Promise<DesktopCliState> {
    const existing = await lstat(this.linkPath).catch(() => null);
    if (!existing) return this.done(null);
    if (!existing.isSymbolicLink() || !(await this.ours(this.linkPath))) {
      return this.done(`${this.linkPath} is not a link Ops Console made; it stays.`);
    }
    await rm(this.linkPath, { force: true });
    return this.done(null);
  }

  /** Adds the link's folder to the PATH new terminals get: one marked line in the shell profile, or the registry. */
  async addToPath(): Promise<DesktopCliState> {
    const state = await this.state();
    if (state.command === null || state.link === null) return this.done('Install the ops-console command first.');
    if (state.shadowed_by) {
      return this.done(`Another ops-console at ${state.shadowed_by} runs first; Ops Console leaves it in place.`);
    }
    if (this.deps.platform === 'win32') {
      try {
        await this.deps.addWindowsPath?.(path.dirname(this.linkPath));
        return this.done(null);
      } catch {
        return this.done('Could not update your PATH.');
      }
    }
    const profile = shellProfile(this.deps);
    if (profile === null) return this.done("Ops Console cannot add ops-console to this shell's PATH.");
    try {
      const text = await readFile(profile.file, 'utf8').catch(() => '');
      if (!text.includes(profile.line)) {
        await mkdir(path.dirname(profile.file), { recursive: true });
        await appendFile(profile.file, `\n${PATH_MARK}\n${profile.line}\n`);
      }
      return this.done(null);
    } catch {
      return this.done('Could not update your PATH.');
    }
  }

  /**
   * The first launch links the command once, as t3code's: only when the console is installed, nothing is at the link's
   * place and no other `ops-console` is on PATH. It never tries again by itself, also after a Remove.
   */
  async firstLaunch(done: boolean, markDone: () => void): Promise<void> {
    if (done || this.deps.platform === 'win32') return;
    markDone();
    if (!(await exists(this.deps.command))) return;
    if (await lstat(this.linkPath).catch(() => null)) return;
    if ((await this.first(await this.deps.loginPath())) !== null) return;
    await this.install();
  }
}

/** Windows: appends a folder to the user's PATH in the registry, keeping its type, and tells running programs. */
export function addWindowsPath(folder: string): Promise<void> {
  const script = [
    "$key = Get-Item -LiteralPath 'HKCU:\\Environment'",
    "$path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
    "$entries = @($path -split ';' | Where-Object { $_ })",
    "if (-not ($entries | Where-Object { $_.TrimEnd('\\') -ieq $env:OPS_CONSOLE_BIN })) {",
    "  Set-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'Path' -Type ExpandString -Value (($entries + $env:OPS_CONSOLE_BIN) -join ';')",
    "  [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', '1', 'User')",
    "  [Environment]::SetEnvironmentVariable('OPS_CONSOLE_PATH_CHANGED', $null, 'User')",
    '}',
  ].join('\n');
  if (folder.includes(';')) return Promise.reject(new Error('a folder with ; cannot go on PATH'));
  return new Promise((resolve, reject) =>
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, OPS_CONSOLE_BIN: folder }, windowsHide: true },
      (error) => (error ? reject(error) : resolve()),
    ),
  );
}
