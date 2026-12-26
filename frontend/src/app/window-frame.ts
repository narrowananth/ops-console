import { useEffect, useLayoutEffect, useState } from 'react';
import { desktopBridge } from '../lib/desktop';
import { DISPLAY_ZOOM, useUi } from './ui-store';

/** The height of the row the window buttons sit on, in window pixels, as the Desktop app centres them. */
const HEIGHT = 40;
/** Room for the macOS traffic lights, in window pixels: 16 in, three lights, and a gap. */
const MAC_LIGHTS = 84;
/** On Windows and Linux the row is a pixel taller: the overlay is `HEIGHT` tall, and the row's line shows under it. */
const LINE = 1;
/** Room for the window buttons on Windows and Linux, more when the window says they are wider. */
const CONTROLS = 140;

type Overlay = {
  getTitlebarAreaRect: () => DOMRect;
  addEventListener: (type: 'geometrychange', listener: () => void) => void;
  removeEventListener: (type: 'geometrychange', listener: () => void) => void;
};

/** How wide the window buttons are on Windows and Linux, in window pixels, kept as the window resizes. */
function useControlsWidth(on: boolean): number {
  const [width, setWidth] = useState(CONTROLS);
  useEffect(() => {
    const overlay = (navigator as { windowControlsOverlay?: Overlay }).windowControlsOverlay;
    if (!on || !overlay) return;
    const read = () => {
      const area = overlay.getTitlebarAreaRect();
      if (area.width > 0) setWidth(Math.max(CONTROLS, window.innerWidth - area.right));
    };
    read();
    overlay.addEventListener('geometrychange', read);
    return () => overlay.removeEventListener('geometrychange', read);
  }, [on]);
  return width;
}

/** The OS whose window buttons sit on this page, in the Desktop app's main window; null in a browser tab. */
export const windowOs = () => desktopBridge()?.windowBar ?? null;

/**
 * Whether the macOS traffic lights sit on the sidebar's top row: in the Desktop app's main window, except in full
 * screen, where macOS hides them. An app too old to tell of full screen counts as out of it.
 */
export function useTrafficLights(): boolean {
  const mac = windowOs() === 'darwin';
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => (mac ? desktopBridge()?.onFullScreen?.(setFullScreen) : undefined), [mac]);
  return mac && !fullScreen;
}

/**
 * The Desktop app's main window has no title bar: the macOS traffic lights sit on the sidebar's top row, the Windows
 * and Linux buttons on the page's, and the top rows drag the window (`window-drag`, `window-end` in theme.css). The
 * room the buttons need goes on `html` in console pixels, so it stays the same size whatever the Display size.
 */
export function useWindowFrame(): void {
  const bridge = desktopBridge();
  const os = windowOs();
  const lights = useTrafficLights();
  const theme = useUi((state) => state.theme);
  const zoom = DISPLAY_ZOOM[useUi((state) => state.displaySize)];
  const controls = useControlsWidth(os !== null && os !== 'darwin');
  useEffect(() => {
    if (os) bridge?.setWindowBarTheme?.(theme);
  }, [bridge, os, theme]);
  useLayoutEffect(() => {
    if (!os) return;
    const root = document.documentElement;
    root.dataset.windowBar = os;
    root.style.setProperty('--window-row', `${(os === 'darwin' ? HEIGHT : HEIGHT + LINE) / zoom}px`);
    root.style.setProperty('--window-lights', `${lights ? MAC_LIGHTS / zoom : 0}px`);
    root.style.setProperty('--window-controls', `${os === 'darwin' ? 0 : controls / zoom}px`);
  }, [os, lights, zoom, controls]);
}
