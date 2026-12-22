import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { type MenuActions, type MenuState, menuTemplate } from '../src/menu';

function recorder() {
  const calls: string[] = [];
  const actions: MenuActions = {
    openPage: (path) => calls.push(`page ${path}`),
    checkForUpdates: () => calls.push('updates'),
    openExternal: (url) => calls.push(`external ${url}`),
    showDaemonLog: () => calls.push('log'),
    restartDaemon: () => calls.push('restart'),
    openPairedConsole: (origin) => calls.push(`console ${origin}`),
    useCustomFrontend: () => calls.push('custom'),
    restoreBundledFrontend: () => calls.push('bundled'),
    pasteAsText: () => calls.push('paste'),
  };
  return { actions, calls };
}

const none: MenuState = { pairedConsoles: [], savedFrontend: null, savedFrontendAvailable: true };
const items = (menu: MenuItemConstructorOptions | undefined) => (menu?.submenu ?? []) as MenuItemConstructorOptions[];
const titles = (template: MenuItemConstructorOptions[]) => template.map((menu) => menu.label ?? menu.role);
const find = (menu: MenuItemConstructorOptions | undefined, label: string) =>
  items(menu).find((item) => item.label === label);
const click = (item: MenuItemConstructorOptions | undefined) =>
  (item?.click as (() => void) | undefined)?.() ?? expect.unreachable(`no item to click: ${item?.label}`);

describe('the menus', () => {
  it('are App (macOS), File, Edit, View, Window and Help, with Exit on Windows and Quit on Linux', () => {
    const { actions } = recorder();
    expect(titles(menuTemplate('darwin', actions, none))).toEqual([
      'Ops Console',
      'File',
      'Edit',
      'View',
      'Window',
      'Help',
    ]);
    const windows = menuTemplate('win32', actions, none);
    expect(titles(windows)).toEqual(['File', 'Edit', 'View', 'Window', 'Help']);
    expect(items(windows[0]).at(-1)).toMatchObject({ role: 'quit', label: 'Exit' });
    expect(items(menuTemplate('linux', actions, none)[0]).at(-1)).toMatchObject({ role: 'quit', label: 'Quit' });
  });

  it("open the console's Settings page, check for updates, restart the daemon and paste as text", () => {
    const { actions, calls } = recorder();
    const mac = menuTemplate('darwin', actions, none);
    click(find(mac[0], 'Settings…'));
    click(find(mac[0], 'Check for Updates…'));
    const linux = menuTemplate('linux', actions, none);
    click(find(linux[4], 'Check for Updates…'));
    click(find(linux[4], 'Restart the Daemon'));
    const paste = find(linux[1], 'Paste as Text');
    expect(paste?.accelerator).toBe('CmdOrCtrl+Shift+V');
    click(paste);
    expect(calls).toEqual(['page /settings', 'updates', 'updates', 'restart', 'paste']);
  });

  it('offer Use Custom Frontend…, and with one saved show it and Restore Bundled Frontend', () => {
    const { actions, calls } = recorder();
    const view = (state: MenuState) => menuTemplate('linux', actions, state)[2];
    expect(items(view(none)).some((item) => item.label === 'Restore Bundled Frontend')).toBe(false);
    click(find(view(none), 'Use Custom Frontend…'));
    const missing = view({ ...none, savedFrontend: 'http://127.0.0.1:4555', savedFrontendAvailable: false });
    expect(find(missing, 'http://127.0.0.1:4555')).toMatchObject({ enabled: false });
    expect(find(missing, 'Saved frontend unavailable')).toMatchObject({ enabled: false });
    click(find(missing, 'Restore Bundled Frontend'));
    const ampersand = view({ ...none, savedFrontend: '/home/ada/R&D/dist', savedFrontendAvailable: true });
    expect(find(ampersand, '/home/ada/R&&D/dist')).toBeDefined();
    expect(find(ampersand, 'Saved frontend unavailable')).toBeUndefined();
    expect(calls).toEqual(['custom', 'bundled']);
  });

  it('list each paired console in the Window menu, to open again', () => {
    const { actions, calls } = recorder();
    const template = menuTemplate('darwin', actions, {
      ...none,
      pairedConsoles: ['https://devbox.example-tailnet.ts.net'],
    });
    click(find(template[4], 'Open https://devbox.example-tailnet.ts.net'));
    expect(calls).toEqual(['console https://devbox.example-tailnet.ts.net']);
  });

  it('link an SSH host, a WSL distribution on Windows only, or another console from File', () => {
    const { actions, calls } = recorder();
    const mac = menuTemplate('darwin', actions, none)[1];
    expect(find(mac, 'Link WSL Distribution…')).toBeUndefined();
    click(find(mac, 'Link SSH Host…'));
    click(find(mac, 'Link Another Console…'));
    click(find(mac, 'Environments…'));
    expect(items(mac).at(-1)).toMatchObject({ role: 'close' });
    click(find(menuTemplate('win32', actions, none)[0], 'Link WSL Distribution…'));
    expect(calls).toEqual([
      'page /settings?tab=environments&add=ssh',
      'page /settings?tab=environments&add=console',
      'page /settings?tab=environments',
      'page /settings?tab=environments&add=wsl',
    ]);
  });
});
