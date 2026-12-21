import { describe, expect, it } from 'vitest';
import { cliPaths } from '../src/paths';

describe('the CLI folders', () => {
  it('stay where a Mac install has always had them', () => {
    const paths = cliPaths('darwin', '/Users/ada', {});

    expect(paths).toMatchObject({
      install: '/Users/ada/.ops-console',
      program: '/Users/ada/.ops-console/current/Ops Console.app/Contents/MacOS/Ops Console',
      daemon: '/Users/ada/.ops-console/current/app/main.js',
      node: '/Users/ada/.ops-console/current/node/bin/node',
      entry: '/Users/ada/.ops-console/current/cli/ops-console.js',
      binLink: '/Users/ada/.local/bin/ops-console',
      serviceFile: '/Users/ada/Library/LaunchAgents/dev.ops-console.plist',
      runtimeFile: '/Users/ada/Library/Application Support/ops-console/runtime.json',
      logFile: '/Users/ada/Library/Logs/ops-console/daemon.log',
      compileCache: '/Users/ada/.ops-console/compile-cache',
    });
  });

  it('follow the XDG data and state folders on Linux, keep the unit in ~/.config, and run the bundled Node', () => {
    const plain = cliPaths('linux', '/home/ada', {});
    expect(plain).toMatchObject({
      install: '/home/ada/.ops-console',
      program: '/home/ada/.ops-console/current/node/bin/node',
      binLink: '/home/ada/.local/bin/ops-console',
      serviceFile: '/home/ada/.config/systemd/user/ops-console.service',
      runtimeFile: '/home/ada/.local/share/ops-console/runtime.json',
      logFile: '/home/ada/.local/state/ops-console/daemon.log',
    });

    const xdg = cliPaths('linux', '/home/ada', {
      XDG_CONFIG_HOME: '/cfg',
      XDG_DATA_HOME: '/data',
      XDG_STATE_HOME: '/state',
    });
    expect(xdg).toMatchObject({
      serviceFile: '/home/ada/.config/systemd/user/ops-console.service',
      runtimeFile: '/data/ops-console/runtime.json',
      logFile: '/state/ops-console/daemon.log',
    });
  });

  it('keep everything under LOCALAPPDATA on Windows, with the command in its bin folder', () => {
    const paths = cliPaths('win32', 'C:\\Users\\ada', { LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' });

    expect(paths).toMatchObject({
      install: 'C:\\Users\\ada\\AppData\\Local\\ops-console',
      program: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\current\\node\\node.exe',
      daemon: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\current\\app\\main.js',
      node: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\current\\node\\node.exe',
      entry: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\current\\cli\\ops-console.js',
      binLink: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\bin\\ops-console.cmd',
      runtimeFile: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\data\\runtime.json',
      logFile: 'C:\\Users\\ada\\AppData\\Local\\ops-console\\logs\\daemon.log',
    });
  });

  it.each(['darwin', 'linux', 'win32'] as const)('let OPS_CONSOLE_DATA_DIR win on %s', (platform) => {
    expect(cliPaths(platform, '/home/ada', { OPS_CONSOLE_DATA_DIR: '/elsewhere' }).data).toBe('/elsewhere');
  });
});
