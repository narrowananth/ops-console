import { SNAPSHOT_TEXT_LIMIT } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import {
  CLIP_WAIT_MS,
  cleanText,
  linuxTool,
  NO_LINUX_TOOL,
  permissionPane,
  type SnapShotDeps,
  shortcutLabel,
  takeSnapShot,
} from '../src/snapshot';

const PNG = Buffer.from('png');

function deps(platform: NodeJS.Platform, patch: Partial<SnapShotDeps> = {}) {
  const ran: string[] = [];
  const files = new Map<string, Buffer>();
  const base: SnapShotDeps = {
    platform,
    run: async (file, args) => {
      ran.push([file, ...args.filter((arg) => !arg.includes('\n') && arg.length < 80)].join(' '));
      if (file === 'osascript' || file === 'powershell.exe')
        return { code: 0, stdout: Buffer.from('Inbox\n\nInbox\nHello') };
      const target = args.at(-1);
      if (file === 'slurp') return { code: 0, stdout: Buffer.from('10,10 200x100\n') };
      if (file === 'flameshot') return { code: 0, stdout: PNG };
      if (target) files.set(target, PNG);
      return { code: 0, stdout: Buffer.alloc(0) };
    },
    has: () => true,
    tempFile: () => '/tmp/shot.png',
    takeFile: (file) => {
      const bytes = files.get(file) ?? null;
      files.delete(file);
      return bytes;
    },
    permissions: () => ({ screen: true, accessibility: true }),
    clipboardImage: async () => null,
    openClip: () => ran.push('ms-screenclip:'),
    wait: async () => undefined,
    ...patch,
  };
  return { deps: base, ran };
}

describe('SnapShot', () => {
  it('on macOS reads the front window’s text, then runs screencapture for a region or window', async () => {
    const { deps: d, ran } = deps('darwin');
    const shot = await takeSnapShot(d);
    expect(shot).toEqual({ kind: 'captured', image: PNG, text: 'Inbox\nHello' });
    expect(ran).toEqual(['osascript -e', 'screencapture -i -x -t png /tmp/shot.png']);
  });

  it('on macOS asks for the missing permission instead of capturing; without text needs Screen Recording only', async () => {
    const { deps: d, ran } = deps('darwin', { permissions: () => ({ screen: true, accessibility: false }) });
    expect(await takeSnapShot(d)).toEqual({ kind: 'permission', screen: true, accessibility: false });
    expect(ran).toEqual([]);
    expect(await takeSnapShot(d, false)).toEqual({ kind: 'captured', image: PNG, text: null });
    const noScreen = deps('darwin', { permissions: () => ({ screen: false, accessibility: true }) });
    expect(await takeSnapShot(noScreen.deps, false)).toMatchObject({ kind: 'permission', screen: false });
  });

  it('adds nothing when the capture is cancelled', async () => {
    const { deps: d } = deps('darwin', { takeFile: () => null });
    expect(await takeSnapShot(d)).toEqual({ kind: 'cancelled' });
  });

  it('on Windows opens Snipping Tool’s clip and takes the new image it leaves on the clipboard', async () => {
    let polls = 0;
    const old = Buffer.from('old');
    const { deps: d, ran } = deps('win32', {
      clipboardImage: async () => (polls++ < 3 ? old : PNG),
    });
    expect(await takeSnapShot(d)).toEqual({ kind: 'captured', image: PNG, text: 'Inbox\nHello' });
    expect(ran).toEqual(['powershell.exe -NoProfile -NonInteractive -Command', 'ms-screenclip:']);
  });

  it('on Windows gives up once the clip never comes, as after Escape', async () => {
    let waited = 0;
    const { deps: d } = deps('win32', {
      clipboardImage: async () => null,
      wait: async (ms) => {
        waited += ms;
      },
    });
    expect(await takeSnapShot(d)).toEqual({ kind: 'cancelled' });
    expect(waited).toBe(CLIP_WAIT_MS);
  });

  it('on Linux runs the first tool it finds, with no window text', async () => {
    const { deps: d, ran } = deps('linux', { has: (program) => program === 'scrot' || program === 'spectacle' });
    expect(await takeSnapShot(d)).toEqual({ kind: 'captured', image: PNG, text: null });
    expect(ran).toEqual(['spectacle -r -b -n -o /tmp/shot.png']);
  });

  it('on Linux picks the region with slurp for grim, and reads flameshot’s image from its output', async () => {
    const grim = deps('linux', { has: (program) => program === 'grim' || program === 'slurp' });
    await takeSnapShot(grim.deps);
    expect(grim.ran).toEqual(['slurp', 'grim -g 10,10 200x100 /tmp/shot.png']);
    const flameshot = deps('linux', { has: (program) => program === 'flameshot' });
    expect(await takeSnapShot(flameshot.deps)).toMatchObject({ kind: 'captured', image: PNG });
  });

  it('on Linux with no tool says which to install', async () => {
    const { deps: d } = deps('linux', { has: () => false });
    expect(await takeSnapShot(d)).toEqual({ kind: 'failed', message: NO_LINUX_TOOL });
  });

  it('picks grim only with slurp beside it', () => {
    expect(linuxTool((program) => program === 'grim')).toBeNull();
    expect(linuxTool((program) => ['grim', 'slurp', 'scrot'].includes(program))).toBe('grim');
    expect(linuxTool((program) => program === 'gnome-screenshot' || program === 'scrot')).toBe('gnome-screenshot');
  });

  it('keeps each line of window text once and cuts it at 200 000 characters', () => {
    expect(cleanText('  a \r\n\nb\na\n')).toBe('a\nb');
    expect(cleanText('\n \n')).toBeNull();
    expect(cleanText('x'.repeat(SNAPSHOT_TEXT_LIMIT + 10))).toHaveLength(SNAPSHOT_TEXT_LIMIT);
  });

  it('names the shortcut as each OS writes it, and System Settings’ panes', () => {
    expect(shortcutLabel('darwin')).toBe('Cmd+Shift+Option+S');
    expect(shortcutLabel('win32')).toBe('Ctrl+Shift+Alt+S');
    expect(permissionPane('screen')).toContain('Privacy_ScreenCapture');
    expect(permissionPane('accessibility')).toContain('Privacy_Accessibility');
  });
});
