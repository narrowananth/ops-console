/**
 * The main window draws its own title bar, as t3code's does: a strip across the top of the page that drags the window,
 * with the window's own buttons on it. macOS keeps its traffic lights, inset on the strip's left; Windows and Linux
 * keep their minimize, maximize and close buttons as an overlay on its right, in the page's colours. Session windows
 * keep the system's title bar.
 */

/** The strip's height in window pixels; the page draws its bar this tall. */
export const WINDOW_BAR_HEIGHT = 40;

/** The traffic lights' radius on macOS, so they sit centred on the strip. */
const MACOS_BUTTON_RADIUS = 6;

/** The argument that tells the main window's page it has the strip, and the OS whose buttons sit on it. */
export const WINDOW_BAR_ARG = '--ops-console-window-bar=';

export type BarTheme = 'light' | 'dark';

/** The overlay's background and button colour in each theme: the sidebar's surface and the text colour. */
export const BAR_COLORS: Record<BarTheme, { color: string; symbolColor: string }> = {
  light: { color: '#ebe9e8', symbolColor: '#201e1d' },
  dark: { color: '#221e1d', symbolColor: '#e9e5e4' },
};

type FrameOptions = {
  titleBarStyle: 'hiddenInset' | 'hidden';
  trafficLightPosition?: { x: number; y: number };
  titleBarOverlay?: { color: string; symbolColor: string; height: number };
};

/** The main window's title bar options on `platform`, the overlay drawn in `theme` until the page says its own. */
export function windowFrame(platform: NodeJS.Platform, theme: BarTheme): FrameOptions {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: WINDOW_BAR_HEIGHT / 2 - MACOS_BUTTON_RADIUS },
    };
  }
  return { titleBarStyle: 'hidden', titleBarOverlay: { ...BAR_COLORS[theme], height: WINDOW_BAR_HEIGHT } };
}

/** The OS a page's window bar names, read from its process arguments; null when the window has the system's bar. */
export function windowBarOf(argv: readonly string[]): 'darwin' | 'win32' | 'linux' | null {
  const value = argv.find((arg) => arg.startsWith(WINDOW_BAR_ARG))?.slice(WINDOW_BAR_ARG.length);
  return value === 'darwin' || value === 'win32' || value === 'linux' ? value : null;
}

/** How long a page has, once loaded, to say it draws the bar before the app draws room for one itself. */
export const BAR_GRACE_MS = 2500;

/**
 * What the app adds to a page that draws no bar, such as an older console's: the page moves down by the strip's
 * height (it fills `html` by percent) and the strip drags the window, so nothing clickable sits under the buttons or
 * the system's title bar area, where clicks never reach the page. `zoom` is the page's own on `html` (its Display
 * size), which scales these lengths too, so they are divided by it to stay the strip's height in window pixels.
 */
export function missingBarCss(zoom: number): string {
  const height = WINDOW_BAR_HEIGHT / (zoom > 0 ? zoom : 1);
  return `
html { padding-top: ${height}px !important; box-sizing: border-box !important; }
html::before {
  content: ''; position: fixed; top: 0; left: 0; right: 0; height: ${height}px; z-index: 2147483647;
  -webkit-app-region: drag; background: var(--color-surface, Canvas); border-bottom: 1px solid var(--color-line, transparent);
}
`;
}
