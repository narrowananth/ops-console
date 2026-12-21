import { describe, expect, it } from 'vitest';
import { BAR_COLORS, WINDOW_BAR_ARG, WINDOW_BAR_HEIGHT, windowBarOf, windowFrame } from '../src/window-frame';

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
});
