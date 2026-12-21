import { describe, expect, it } from 'vitest';
import {
  BAR_COLORS,
  missingBarCss,
  WINDOW_BAR_ARG,
  WINDOW_BAR_HEIGHT,
  windowBarOf,
  windowFrame,
} from '../src/window-frame';

describe('the main window title bar', () => {
  it('insets the traffic lights on macOS, centred on the bar', () => {
    expect(windowFrame('darwin', 'light')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: WINDOW_BAR_HEIGHT / 2 - 6 },
    });
  });

  it('overlays the window buttons on Windows and Linux in the theme, as tall as the bar', () => {
    for (const platform of ['win32', 'linux'] as const) {
      expect(windowFrame(platform, 'dark')).toEqual({
        titleBarStyle: 'hidden',
        titleBarOverlay: { ...BAR_COLORS.dark, height: WINDOW_BAR_HEIGHT },
      });
    }
  });

  it('tells the page its OS through the process arguments, and nothing to a window without the argument', () => {
    expect(windowBarOf(['electron', `${WINDOW_BAR_ARG}win32`])).toBe('win32');
    expect(windowBarOf(['electron', `${WINDOW_BAR_ARG}freebsd`])).toBeNull();
    expect(windowBarOf(['electron'])).toBeNull();
  });

  it('makes a page with no bar of its own move down by a draggable strip as tall as the bar in window pixels', () => {
    const plain = missingBarCss(1);
    expect(plain).toContain(`padding-top: ${WINDOW_BAR_HEIGHT}px`);
    expect(plain).toContain('-webkit-app-region: drag');
    // A page zoomed to 0.8 scales the lengths, so they are larger by as much.
    expect(missingBarCss(0.8)).toContain(`height: ${WINDOW_BAR_HEIGHT / 0.8}px`);
    expect(missingBarCss(0)).toContain(`height: ${WINDOW_BAR_HEIGHT}px`);
  });
});
