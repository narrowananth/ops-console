import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { ClaudeAgentSdk } from '../src/agent/agent-sdk';
import { CodexAppServer, codexBinary, pinnedCodex } from '../src/agent/drivers/codex-app-server';
import { cliEnv } from '../src/agent/integration-cli';
import { setupInstructions } from '../src/agent/setup-tools';
import { chromeSandbox, findChrome, missingLibrary } from '../src/browser/browser-options';
import {
  defaultShell,
  execProgram,
  findOnPath,
  launchCommand,
  openExternal,
  programCommand,
  withoutCmd,
} from '../src/common/platform';
import { pathWithUsualFolders } from '../src/machine/local-tools';
import { ServiceStartAtLogin } from '../src/machine/start-at-login';
import { defaultLauncher, helperArgv, launcherArgv, unwrapLauncher } from '../src/mcp/launcher';
import { LoginEnv } from '../src/processes/login-env';
import { commandLines } from '../src/processes/process-tree';
import { shellArgs } from '../src/processes/processes.service';
import { SystemFolderPicker } from '../src/repos/folder-picker';
import { streamProcess } from '../src/repos/stream-process';
import { tempDir } from './helpers';

const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
});

/**
 * These tests pass the OS in and run POSIX scripts as that OS's programs, on PATHs split on `:`. A Windows host runs no
 * such script and its drive letters hold `:`, so the ones that start or look up a script run on macOS and Linux only;
 * Windows' own cases are covered with the OS passed in.
 */
const POSIX_HOST = process.platform !== 'win32';

/** An executable script in `dir`; on a Windows name it still runs here, as a POSIX script. */
async function program(dir: string, name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

describe('finding a program on the PATH', () => {
  it.runIf(POSIX_HOST)('takes the first folder that holds it runnable, and skips a file that cannot run', async () => {
    const first = await tempDir('path-a-');
    const second = await tempDir('path-b-');
    await writeFile(path.join(first, 'kubectl'), 'not runnable');
    const runnable = await program(second, 'kubectl', 'exit 0');
    expect(findOnPath('kubectl', 'linux', { PATH: `${first}:${second}` })).toBe(runnable);
    expect(findOnPath('helm', 'linux', { PATH: `${first}:${second}` })).toBeNull();
  });

  it("on Windows splits PATH on ; and tries PATHEXT's endings in order", async () => {
    const first = await tempDir('path-win-a-');
    const second = await tempDir('path-win-b-');
    await writeFile(path.join(first, 'az.cmd'), '');
    await writeFile(path.join(second, 'az.exe'), '');
    const env = { Path: `${first};${second}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    expect(findOnPath('az', 'win32', env)).toBe(path.join(first, 'az.cmd'));
    expect(findOnPath('az.exe', 'win32', env)).toBe(path.join(second, 'az.exe'));
  });
});

describe('the shell a Terminal opens', () => {
  it('is $SHELL on macOS and Linux, else zsh on macOS and bash on Linux', () => {
    expect(defaultShell('darwin', { SHELL: '/opt/fish' })).toBe('/opt/fish');
    expect(defaultShell('darwin', {})).toBe('/bin/zsh');
    expect(defaultShell('linux', {})).toBe('/bin/bash');
  });

  it('is pwsh on Windows when it is installed, else Windows PowerShell', async () => {
    const bin = await tempDir('pwsh-');
    expect(defaultShell('win32', { PATH: bin, SHELL: '/bin/zsh' })).toBe('powershell.exe');
    await writeFile(path.join(bin, 'pwsh.exe'), '');
    expect(defaultShell('win32', { PATH: bin })).toBe(path.join(bin, 'pwsh.exe'));
  });

  it('runs a command through PowerShell with -Command on Windows, and through -c or -ilc elsewhere', () => {
    expect(shellArgs('pnpm dev', null, 'win32')).toEqual(['-NoLogo', '-Command', 'pnpm dev']);
    expect(shellArgs('', null, 'win32')).toEqual(['-NoLogo']);
    expect(shellArgs('pnpm dev', null, 'linux')).toEqual(['-ilc', 'pnpm dev']);
    expect(shellArgs('pnpm dev', {}, 'linux')).toEqual(['-c', 'pnpm dev']);
  });

  it("reads no login shell on Windows: a command gets the daemon's environment at once, less the daemon's own", async () => {
    const saved = { token: process.env.OPS_CONSOLE_TOKEN, claude: process.env.CLAUDE_CONFIG_DIR };
    process.env.OPS_CONSOLE_TOKEN = 'sentinel-session-token';
    process.env.CLAUDE_CONFIG_DIR = '/sentinel/claude';
    try {
      const env = await new LoginEnv().get('powershell.exe', process.cwd(), 'win32');
      expect(env?.PATH).toBe(process.env.PATH);
      expect(
        Object.keys(env ?? {}).filter((key) => key.startsWith('OPS_CONSOLE_') || key === 'CLAUDE_CONFIG_DIR'),
      ).toEqual([]);
    } finally {
      if (saved.token === undefined) delete process.env.OPS_CONSOLE_TOKEN;
      else process.env.OPS_CONSOLE_TOKEN = saved.token;
      if (saved.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved.claude;
    }
  });
});

describe.runIf(POSIX_HOST)("the OS's opener", () => {
  /** Puts a fake opener on the PATH that writes each argument it got on a line of `args`. */
  async function fakeOpener(name: string, exit = 0): Promise<string> {
    const bin = await tempDir('opener-');
    const out = path.join(bin, 'args');
    await program(bin, name, `for arg in "$@"; do printf '%s\\n' "$arg" >> "${out}"; done\nexit ${exit}`);
    process.env.PATH = `${bin}:${savedPath}`;
    return out;
  }
  const link = 'https://example.com/sign-in?state=a b&code=$(id)';

  it('hands the link to xdg-open on Linux as one argument', async () => {
    const out = await fakeOpener('xdg-open');
    await openExternal(link, 'linux');
    expect(await readFile(out, 'utf8')).toBe(`${link}\n`);
  });

  it("hands the link to Windows' URL handler as one argument, with no shell", async () => {
    const out = await fakeOpener('rundll32');
    await openExternal(link, 'win32');
    expect(await readFile(out, 'utf8')).toBe(`url.dll,FileProtocolHandler\n${link}\n`);
  });

  it('fails when the opener fails or is missing, so the page shows the link to copy', async () => {
    await fakeOpener('xdg-open', 3);
    await expect(openExternal(link, 'linux')).rejects.toThrow('xdg-open exited with code 3');
    process.env.PATH = await tempDir('no-opener-');
    await expect(openExternal(link, 'linux')).rejects.toThrow();
  });
});

describe.runIf(POSIX_HOST)('the folder dialog off macOS', () => {
  const desktop = (bin: string) => ({ PATH: bin, DISPLAY: ':0' });

  it('opens zenity on a Linux desktop and returns each folder chosen', async () => {
    const bin = await tempDir('dialog-');
    await program(bin, 'zenity', "printf '/home/op/api/\\n/home/op/web\\n'");
    await program(bin, 'kdialog', 'echo /home/op/wrong');
    expect(await new SystemFolderPicker('linux', desktop(bin)).pick()).toEqual(['/home/op/api', '/home/op/web']);
  });

  it('opens kdialog when zenity is missing, and a closed dialog chooses nothing', async () => {
    const bin = await tempDir('dialog-');
    await program(bin, 'kdialog', 'echo /home/op/api');
    const picker = new SystemFolderPicker('linux', desktop(bin));
    expect(await picker.pick({ multiple: false })).toEqual(['/home/op/api']);
    await program(bin, 'kdialog', 'exit 1');
    expect(await picker.pick()).toEqual([]);
  });

  it('says to type the path on a desktop with neither dialog, or with no desktop', async () => {
    const bin = await tempDir('dialog-');
    await expect(new SystemFolderPicker('linux', desktop(bin)).pick()).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/zenity or kdialog.*type the path/),
    });
    await program(bin, 'zenity', 'echo /home/op/api');
    await expect(new SystemFolderPicker('linux', { PATH: bin }).pick()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('type the path'),
    });
  });

  it('names the tool when the dialog itself fails', async () => {
    const bin = await tempDir('dialog-');
    await program(bin, 'zenity', 'exit 5');
    await expect(new SystemFolderPicker('linux', desktop(bin)).pick()).rejects.toMatchObject({
      status: 502,
      message: 'The folder dialog (zenity) failed',
    });
  });

  it("runs Windows' folder dialog with the prompt as data, not script, and a closed one chooses nothing", async () => {
    const bin = await tempDir('dialog-');
    // Prints the folder named by the prompt it was handed, as the dialog's title.
    await program(bin, 'powershell.exe', 'printf "C:\\\\Users\\\\op\\\\%s\\\\" "$OPS_CONSOLE_PICK_PROMPT"');
    const picker = new SystemFolderPicker('win32', { PATH: bin });
    const prompt = `api"; Remove-Item C:\\ -Recurse; "`;
    expect(await picker.pick({ prompt })).toEqual([`C:\\Users\\op\\${prompt}`]);
    await program(bin, 'powershell.exe', 'exit 0');
    expect(await picker.pick()).toEqual([]);
  });

  it("starts Windows' folder dialog without a pwsh PSModulePath, which would break Windows PowerShell's modules", async () => {
    const bin = await tempDir('dialog-');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion in the fake program
    await program(bin, 'powershell.exe', 'printf "C:\\\\%s\\\\" "${PSModulePath:-none}"');
    const picker = new SystemFolderPicker('win32', { PATH: bin, PSModulePath: 'C:\\pwsh\\Modules' });
    expect(await picker.pick()).toEqual(['C:\\none']);
  });
});

describe('PATH of the daemon', () => {
  // Builds a Linux PATH from this machine's home folder, which holds a drive letter's `:` on Windows.
  it.runIf(POSIX_HOST)(
    "adds the user's bin folder and Homebrew on Linux after the PATH it started with, once each",
    () => {
      const home = os.homedir();
      const linux = pathWithUsualFolders('linux', { PATH: `/usr/bin:${home}/.local/bin` })?.split(':') ?? [];
      expect(linux.slice(0, 2)).toEqual(['/usr/bin', `${home}/.local/bin`]);
      expect(linux).toContain('/home/linuxbrew/.linuxbrew/bin');
      expect(linux.filter((entry) => entry === `${home}/.local/bin`)).toHaveLength(1);
    },
  );

  it("adds winget's links and the console's bin folder on Windows, and leaves macOS's login PATH alone", () => {
    const local = 'C:\\Users\\op\\AppData\\Local';
    const windows = pathWithUsualFolders('win32', { PATH: 'C:\\Windows', LOCALAPPDATA: local })?.split(';') ?? [];
    expect(windows[0]).toBe('C:\\Windows');
    expect(windows).toContain(`${local}\\Microsoft\\WinGet\\Links`);
    expect(windows).toContain('C:\\Program Files\\WinGet\\Links');
    expect(pathWithUsualFolders('darwin', { PATH: '/usr/bin' })).toBe('/usr/bin');
  });
});

describe('Start at login off macOS', () => {
  const unit = async (config: string) => {
    await mkdir(path.join(config, 'systemd', 'user'), { recursive: true });
    await writeFile(path.join(config, 'systemd', 'user', 'ops-console.service'), '[Unit]\n');
  };

  it("reads the systemd unit's enabled state on Linux, from ~/.config whatever XDG_CONFIG_HOME says", async () => {
    const home = await tempDir('home-');
    let state = 'enabled';
    const gate = new ServiceStartAtLogin({
      platform: 'linux',
      home,
      run: async (file, args) => {
        if (file !== 'systemctl' || args.join(' ') !== '--user is-enabled ops-console.service') throw new Error('no');
        if (state !== 'enabled') throw Object.assign(new Error('exit 1'), { stdout: `${state}\n` });
        return `${state}\n`;
      },
    });
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = path.join(home, 'elsewhere');
    try {
      expect(await gate.check()).toEqual({ on: null, dev_build: false, os: 'linux' });
      await unit(path.join(home, 'elsewhere'));
      expect((await gate.check()).on).toBeNull();
      await unit(path.join(home, '.config'));
      expect(await gate.check()).toEqual({ on: true, dev_build: false, os: 'linux' });
      state = 'disabled';
      expect(await gate.check()).toEqual({ on: false, dev_build: false, os: 'linux' });
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });

  it("reads the scheduled task's enabled state on Windows, from XML schtasks may print as UTF-16", async () => {
    const task = (enabled: string) =>
      `<?xml version="1.0" encoding="UTF-16"?><Task><Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers><Settings><Enabled>${enabled}</Enabled></Settings></Task>`;
    let answer: string | null = null;
    const gate = new ServiceStartAtLogin({
      platform: 'win32',
      home: 'C:\\Users\\op',
      run: async (file, args) => {
        if (file !== 'schtasks' || args.join(' ') !== '/query /tn ops-console /xml' || answer === null) {
          throw new Error('ERROR: The system cannot find the file specified.');
        }
        return answer;
      },
    });
    expect((await gate.check()).on).toBeNull();
    answer = [...task('true')].join('\0');
    expect(await gate.check()).toEqual({ on: true, dev_build: false, os: 'win32' });
    answer = task('false');
    expect(await gate.check()).toEqual({ on: false, dev_build: false, os: 'win32' });
  });

  it('opens no settings pane off macOS', async () => {
    const ran: string[] = [];
    const gate = new ServiceStartAtLogin({
      platform: 'linux',
      run: async (file) => {
        ran.push(file);
        return '';
      },
    });
    await gate.openSettings();
    expect(ran).toEqual([]);
  });
});

describe('the pinned Codex binary', () => {
  it('is codex.exe in the Windows packages, and codex elsewhere', () => {
    expect(codexBinary('win32', 'x64')).toEqual({
      pkg: '@openai/codex-win32-x64',
      file: path.join('vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
    });
    expect(codexBinary('win32', 'arm64').file).toBe(path.join('vendor', 'aarch64-pc-windows-msvc', 'bin', 'codex.exe'));
    expect(codexBinary('linux', 'x64')).toEqual({
      pkg: '@openai/codex-linux-x64',
      file: path.join('vendor', 'x86_64-unknown-linux-musl', 'bin', 'codex'),
    });
    expect(() => codexBinary('win32', 'ia32')).toThrow('Codex does not run on win32 ia32');
  });

  it("is found in this machine's installed package", () => {
    expect(existsSync(pinnedCodex().command)).toBe(true);
  });
});

describe("a CLI's PATH and the setup agent's places, by OS", () => {
  it('adds the Linux folders a CLI installs to, and none of Homebrew', () => {
    const env = cliEnv({ HOME: '/home/op', PATH: '/usr/bin' }, 'linux');
    expect(env.PATH?.split(':')).toEqual(['/usr/bin', '/usr/local/bin', '/bin', '/home/op/.local/bin', '/snap/bin']);
  });

  it("keeps Windows' PATH as it is and hands on the folders Windows programs need", () => {
    const env = cliEnv(
      { PATH: 'C:\\Windows;C:\\Program Files\\GitHub CLI', USERPROFILE: 'C:\\Users\\op', OPS_CONSOLE_TOKEN: 's3cret' },
      'win32',
    );
    expect(env.PATH).toBe('C:\\Windows;C:\\Program Files\\GitHub CLI');
    expect(env.USERPROFILE).toBe('C:\\Users\\op');
    expect(Object.keys(env)).not.toContain('OPS_CONSOLE_TOKEN');
  });

  it("points the agent at each OS's DBeaver file and password store", () => {
    expect(setupInstructions('darwin')).toContain(
      '~/Library/DBeaverData/workspace6/General/.dbeaver/data-sources.json',
    );
    expect(setupInstructions('darwin')).toContain('read_keychain_secret returns one as a placeholder');
    const linux = setupInstructions('linux');
    expect(linux).toContain('~/.local/share/DBeaverData/workspace6/General/.dbeaver/data-sources.json');
    expect(linux).not.toContain('~/Library');
    expect(linux).toContain('keep passwords in the Secret Service (GNOME Keyring or KWallet)');
    expect(linux).not.toContain('macOS');
    const windows = setupInstructions('win32');
    expect(windows).toContain('%APPDATA%\\DBeaverData\\workspace6\\General\\.dbeaver\\data-sources.json');
    expect(windows).toContain('keep passwords in Windows Credential Manager');
  });
});

/** The arguments a C runtime program gets from its command line, by the rules `CommandLineToArgvW` follows. */
function argvOf(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '\\') {
      let slashes = 0;
      while (line[i] === '\\') {
        slashes++;
        i++;
      }
      if (line[i] === '"') {
        current += '\\'.repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) current += '"';
        else quoted = !quoted;
      } else {
        current += '\\'.repeat(slashes);
        i--;
      }
      started = true;
    } else if (char === '"') {
      quoted = !quoted;
      started = true;
    } else if ((char === ' ' || char === '\t') && !quoted) {
      if (started) out.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) out.push(current);
  return out;
}

/**
 * One parse by cmd.exe: a caret outside quotes makes the next character plain, a quote it does not escape opens or
 * closes a quoted stretch, and `&`, `|`, `<` or `>` outside one would run or redirect a command, which fails the test.
 */
function cmdPass(text: string): string {
  let out = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? '';
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '^') {
      i++;
      out += text[i] ?? '';
      continue;
    } else if (!quoted && /[&|<>]/.test(char)) throw new Error(`cmd.exe reads ${char} in ${JSON.stringify(text)}`);
    out += char;
  }
  return out;
}

/**
 * What the program under a batch-file wrapper receives: `cmd /d /s /c "<line>"` drops the outer quotes and parses the
 * line once; the wrapper's `%*` hands the arguments to cmd for a second parse; the program reads them as C does.
 */
function throughWrapper(command: { args: string[] }): string[] {
  return argvOf(cmdPass(cmdPass((command.args[3] ?? '').slice(1, -1)))).slice(1);
}

describe('a Windows batch file run with no shell string', () => {
  const tricky = [
    'a"&calc',
    'a&b',
    'x|y',
    '<in> >out',
    '"quoted"',
    'C:\\dir\\',
    'semi;colon',
    'back\\"slash',
    '(p) ^c !b',
    '',
    'two  spaces',
  ];

  it.runIf(POSIX_HOST)('runs as given on macOS and Linux', async () => {
    expect(programCommand('npx', tricky, 'linux')).toEqual({ file: 'npx', args: tricky });
    expect((await execProgram('printf', ['%s|', ...tricky])).stdout).toBe(`${tricky.join('|')}|`);
  });

  it('runs an .exe straight from the PATH, with PATHEXT', async () => {
    const bin = await tempDir('win-exe-');
    await writeFile(path.join(bin, 'uvx.exe'), '');
    expect(programCommand('uvx', ['mcp-server'], 'win32', { PATH: bin })).toEqual({
      file: path.join(bin, 'uvx.exe'),
      args: ['mcp-server'],
    });
  });

  it("runs any .cmd through cmd.exe, each argument reaching the program under the wrapper's %* as it was", async () => {
    const bin = await tempDir('win-cmd-');
    await writeFile(path.join(bin, 'npx.cmd'), '');
    const command = programCommand('npx', tricky, 'win32', { PATH: bin, ComSpec: 'C:\\Windows\\cmd.exe' });
    expect(command.file).toBe('C:\\Windows\\cmd.exe');
    expect(command.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(command.windowsVerbatimArguments).toBe(true);
    expect(throughWrapper(command)).toEqual(tricky);
    expect(throughWrapper(programCommand('C:\\Users\\op\\AppData\\Roaming\\npm\\az.bat', tricky, 'win32', {}))).toEqual(
      tricky,
    );
  });

  it('refuses an argument with % or a line break for a batch file, which cmd would read whatever the escaping', () => {
    const shim = 'C:\\Program Files\\nodejs\\npx.cmd';
    expect(() => programCommand(shim, ['%PATH%'], 'win32', {})).toThrow('cannot hold % or a line break');
    expect(() => programCommand(shim, ['a\nb'], 'win32', {})).toThrow('cannot hold % or a line break');
    expect(programCommand('C:\\tools\\gh.exe', ['%2F'], 'win32', {}).args).toEqual(['%2F']);
  });
});

describe.runIf(POSIX_HOST)('a program the operator sees, under systemd', () => {
  it('starts through systemd-run in a scope of its own, so stopping the daemon leaves it open', async () => {
    const bin = await tempDir('systemd-run-');
    const env = { PATH: bin, INVOCATION_ID: 'abc' };
    expect(launchCommand('xdg-open', ['https://example.com'], 'linux', env)).toEqual([
      'xdg-open',
      ['https://example.com'],
    ]);
    const systemdRun = await program(bin, 'systemd-run', 'exit 0');
    expect(launchCommand('code', ['/home/op/repo'], 'linux', env)).toEqual([
      systemdRun,
      ['--user', '--scope', '--quiet', '--collect', '--', 'code', '/home/op/repo'],
    ]);
    expect(launchCommand('code', ['/home/op/repo'], 'linux', { PATH: bin })).toEqual(['code', ['/home/op/repo']]);
    expect(launchCommand('open', ['/x'], 'darwin', env)).toEqual(['open', ['/x']]);
  });

  it('hands the opener its link through systemd-run', async () => {
    const bin = await tempDir('systemd-run-');
    const out = path.join(bin, 'args');
    await program(bin, 'systemd-run', `printf '%s\\n' "$@" > "${out}"`);
    process.env.PATH = `${bin}:${savedPath}`;
    const saved = process.env.INVOCATION_ID;
    process.env.INVOCATION_ID = 'abc';
    try {
      await openExternal('https://example.com/a b', 'linux');
    } finally {
      if (saved === undefined) delete process.env.INVOCATION_ID;
      else process.env.INVOCATION_ID = saved;
    }
    expect(await readFile(out, 'utf8')).toBe(
      '--user\n--scope\n--quiet\n--collect\n--\nxdg-open\nhttps://example.com/a b\n',
    );
  });
});

describe('the console registers its own commands on Windows', () => {
  const home = 'C:\\Users\\op';
  const env = { LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local' };
  const node = 'C:\\Users\\op\\AppData\\Local\\ops-console\\current\\node\\node.exe';
  const app = 'C:\\Users\\op\\AppData\\Local\\ops-console\\current\\app';

  it("as the installed version's node.exe running each helper's script, not ops-console.cmd", () => {
    expect(defaultLauncher('win32', home, env)).toBe(node);
    expect(helperArgv(node, 'console-mcp', [])).toEqual([node, [`${app}\\console-mcp.js`]]);
    expect(launcherArgv(node, 'docs', node, [`${app}\\google-mcp.js`, 'docs'])).toEqual([
      node,
      [`${app}\\mcp-exec.js`, 'docs', '--', node, `${app}\\google-mcp.js`, 'docs'],
    ]);
  });

  it('reads a registration back as the helper it runs, as on macOS', () => {
    const [command, args] = launcherArgv(node, 'jira', node, [
      `${app}\\hosted-mcp.js`,
      'jira',
      'http',
      'https://example.com/mcp',
    ]);
    expect(unwrapLauncher(node, command, args)).toEqual({
      name: 'jira',
      command: node,
      args: ['hosted-mcp', 'jira', 'http', 'https://example.com/mcp'],
    });
    const mac = '/Users/op/.ops-console/current/bin/ops-console';
    const [macCommand, macArgs] = launcherArgv(mac, 'jira', mac, [
      'hosted-mcp',
      'jira',
      'http',
      'https://example.com/mcp',
    ]);
    expect(unwrapLauncher(mac, macCommand, macArgs)?.args).toEqual(unwrapLauncher(node, command, args)?.args);
    expect(unwrapLauncher(node, node, [`${app}\\other.js`, 'jira', '--', 'npx'])).toBeNull();
  });

  it('shows a cmd /c registration as the command it runs', () => {
    expect(withoutCmd('cmd', ['/c', 'npx', '-y', 'server'])).toEqual({ command: 'npx', args: ['-y', 'server'] });
  });
});

describe('the Chrome the browser panel runs', () => {
  it.runIf(POSIX_HOST)('is Chrome or Chromium on the PATH on Linux, Google first', async () => {
    const bin = await tempDir('chrome-');
    expect(findChrome(undefined, 'linux', { PATH: bin })).toBeNull();
    const chromium = await program(bin, 'chromium', 'exit 0');
    expect(findChrome(undefined, 'linux', { PATH: bin })).toBe(chromium);
    const google = await program(bin, 'google-chrome-stable', 'exit 0');
    expect(findChrome(undefined, 'linux', { PATH: bin })).toBe(google);
  });

  it("is in Program Files or the user's own folder on Windows, and OPS_CONSOLE_CHROME_PATH wins everywhere", async () => {
    const local = await tempDir('chrome-local-');
    const env = { ProgramFiles: await tempDir('chrome-pf-'), LOCALAPPDATA: local };
    expect(findChrome(undefined, 'win32', env)).toBeNull();
    await mkdir(path.join(local, 'Google', 'Chrome', 'Application'), { recursive: true });
    const chrome = path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe');
    await writeFile(chrome, '');
    expect(findChrome(undefined, 'win32', env)).toBe(chrome);
    const own = await program(local, 'my-chrome', 'exit 0');
    expect(findChrome(undefined, 'linux', { OPS_CONSOLE_CHROME_PATH: own })).toBe(own);
  });

  it('reads a launch error as an update waiting only on macOS, where dyld names the missing library', () => {
    const message = 'dyld: Library not loaded: @rpath/Google Chrome Framework';
    expect(missingLibrary(message, 'darwin')).toBe(true);
    expect(missingLibrary(message, 'linux')).toBe(false);
  });

  it('keeps its sandbox, except as root on Linux, where Chrome refuses to start with it', () => {
    expect(chromeSandbox('linux', 0)).toBe(false);
    expect(chromeSandbox('linux', 1000)).toBe(true);
    expect(chromeSandbox('darwin', 0)).toBe(true);
    expect(chromeSandbox('win32', undefined)).toBe(true);
  });
});

describe('the process list', () => {
  it('holds this process with its command line', async () => {
    const mine = (await commandLines()).find((entry) => entry.pid === process.pid);
    expect(mine?.command).toContain('node');
  });
});

describe('what an agent or a hook starts goes behind the console on a full machine', () => {
  /**
   * A script's own rank off Windows: on macOS the priority of its quality of service (utility is 20, the usual 31), the
   * lowest of a few readings since the kernel lends a process a higher one for moments; on Linux its nice value.
   */
  const RANK =
    process.platform === 'darwin' ? 'for i in 1 2 3 4 5; do ps -o pri= -p $$; done | sort -n | head -1' : 'nice';
  const behind = (rank: unknown) => (process.platform === 'darwin' ? Number(rank) <= 20 : Number(rank) >= 10);

  it.runIf(POSIX_HOST)(
    'ranks Claude Code, an agent server and a hook below it, each through a shell of its own',
    async () => {
      const dir = await tempDir('rank-');
      const claude = await program(
        dir,
        'claude',
        `read -r line
id=$(printf %s "$line" | sed 's/.*"request_id":"\\([^"]*\\)".*/\\1/')
printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"commands":[],"models":[{"value":"%s","displayName":"","description":""}]}}}\\n' "$id" "$(sh -c '${RANK}')"
cat > /dev/null`,
      );
      const models = await new ClaudeAgentSdk().supportedModels(
        { cwd: dir, pathToClaudeCodeExecutable: claude },
        10_000,
      );
      expect(models.map(({ value }) => behind(value))).toEqual([true]);

      const codex = await program(dir, 'codex', `read -r line\nprintf '{"id":1,"result":%d}\\n' "$(sh -c '${RANK}')"`);
      const server = CodexAppServer.start({ command: codex, args: [] }, dir, []);
      expect(behind(await server.request('rank', {}))).toBe(true);
      await server.exited;

      const hook = await streamProcess('sh', ['-c', `sh -c '${RANK}'`], { cwd: dir, env: process.env });
      expect(hook.tail.map(behind)).toEqual([true]);
    },
  );

  it.runIf(!POSIX_HOST)('ranks them below normal on Windows, and what each starts', async () => {
    const belowNormal = os.constants.priority.PRIORITY_BELOW_NORMAL;
    const dir = await tempDir('rank-');
    const rank = `require('node:child_process').execFileSync(process.execPath, ['-p', 'os.getPriority()']).toString().trim()`;
    const answering = async (name: string, answer: string) => {
      const file = path.join(dir, name);
      await writeFile(
        file,
        `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.stdin.once('data', (line) => {
  const request = JSON.parse(line);
  console.log(JSON.stringify(${answer}));
});`,
      );
      return file;
    };
    // A CI runner starts its jobs below normal, and a program starts at the rank of the one that starts it.
    const own = os.getPriority();
    os.setPriority(os.constants.priority.PRIORITY_NORMAL);
    onTestFinished(() => os.setPriority(own));
    expect(os.getPriority()).toBeLessThan(belowNormal);

    const claude = await answering(
      'claude.mjs',
      `{ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: { commands: [], models: [{ value: ${rank}, displayName: '', description: '' }] } } }`,
    );
    const models = await new ClaudeAgentSdk().supportedModels({ cwd: dir, pathToClaudeCodeExecutable: claude }, 10_000);
    expect(models.map(({ value }) => Number(value))).toEqual([belowNormal]);

    const codex = await answering('codex.mjs', `{ id: request.id, result: ${rank} }`);
    const server = CodexAppServer.start({ command: process.execPath, args: [codex] }, dir, []);
    expect(Number(await server.request('rank', {}))).toBe(belowNormal);
    server.close();
    await server.exited;

    const hook = await streamProcess(process.execPath, ['-p', rank], { cwd: dir, env: process.env });
    expect(hook.tail.map(Number)).toEqual([belowNormal]);
  });

  it.runIf(POSIX_HOST)('leaves a program that is not there to fail by its own name', async () => {
    const missing = path.join(await tempDir('rank-none-'), 'codex');
    const server = CodexAppServer.start({ command: missing, args: [] }, path.dirname(missing), []);
    expect(await server.exited).toContain(missing);
  });
});

describe.runIf(POSIX_HOST)('a program stopped by a timeout or an abort', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  async function until(check: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return check();
  }

  it('ends what the program started too, not just the program', async () => {
    const dir = await tempDir('tree-kill-');
    const pidFile = path.join(dir, 'grandchild');
    const run = execProgram('sh', ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`], { timeout: 300 });
    await expect(run).rejects.toMatchObject({ killed: true });
    const grandchild = Number((await readFile(pidFile, 'utf8')).trim());
    expect(await until(() => !alive(grandchild), 1_000)).toBe(true);
  });

  it('kills a program that ignores SIGTERM once the grace runs out', async () => {
    const dir = await tempDir('tree-kill-');
    const pidFile = path.join(dir, 'stubborn');
    const controller = new AbortController();
    const run = execProgram('sh', ['-c', `trap '' TERM; echo $$ > "${pidFile}"; while :; do sleep 0.1; done`], {
      signal: controller.signal,
    });
    expect(await until(() => existsSync(pidFile), 2_000)).toBe(true);
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    const pid = Number((await readFile(pidFile, 'utf8')).trim());
    expect(alive(pid)).toBe(false);
  }, 10_000);
});
