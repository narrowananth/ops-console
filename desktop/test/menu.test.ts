import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { type MenuActions, menuTemplate } from '../src/menu';

function recorder() {
  const calls: string[] = [];
  const actions: MenuActions = {
    openPage: (path) => calls.push(`page ${path}`),
    checkForUpdates: () => calls.push('updates'),
    openExternal: (url) => calls.push(`external ${url}`),
    showDaemonLog: () => calls.push('log'),
    openPairedConsole: (origin) => calls.push(`console ${origin}`),
  };
  return { actions, calls };
}

const items = (menu: MenuItemConstructorOptions | undefined) => (menu?.submenu ?? []) as MenuItemConstructorOptions[];
const titles = (template: MenuItemConstructorOptions[]) => template.map((menu) => menu.label ?? menu.role);
const click = (item: MenuItemConstructorOptions | undefined) =>
  (item?.click as (() => void) | undefined)?.() ?? expect.unreachable(`no item to click: ${item?.label}`);

describe('the menus', () => {
  it('are App, Edit, View, Window and Help, the App menu named File off macOS', () => {
    const { actions } = recorder();
    expect(titles(menuTemplate('darwin', actions, []))).toEqual(['Ops Console', 'Edit', 'View', 'Window', 'help']);
    expect(titles(menuTemplate('win32', actions, []))).toEqual(['File', 'Edit', 'View', 'Window', 'help']);
  });

  it("open the console's Settings page, and check for updates from the App menu on macOS and Help elsewhere", () => {
    const { actions, calls } = recorder();
    const mac = menuTemplate('darwin', actions, []);
    click(items(mac[0]).find((item) => item.label === 'Settings…'));
    click(items(mac[0]).find((item) => item.label === 'Check for Updates…'));
    const linux = menuTemplate('linux', actions, []);
    click(items(linux[4]).find((item) => item.label === 'Check for Updates…'));
    expect(calls).toEqual(['page /settings', 'updates', 'updates']);
  });

  it('list each paired console in the Window menu, to open again', () => {
    const { actions, calls } = recorder();
    const template = menuTemplate('darwin', actions, ['https://devbox.example-tailnet.ts.net']);
    click(items(template[3]).find((item) => item.label === 'Open https://devbox.example-tailnet.ts.net'));
    expect(calls).toEqual(['console https://devbox.example-tailnet.ts.net']);
  });
});
