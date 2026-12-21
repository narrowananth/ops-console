import { useEffect, useState } from 'react';
import { desktopBridge } from '../lib/desktop';
import { DISPLAY_ZOOM, useUi } from './ui-store';

/** The bar's height in window pixels, as the Desktop app sets the window buttons on it. */
const HEIGHT = 40;
/** Room for the macOS traffic lights, in window pixels: 16 in, three lights, and a gap. */
const MAC_LIGHTS = 84;
/** Room for the window buttons on Windows and Linux until the window says how wide they are. */
const CONTROLS_FALLBACK = 140;

type Overlay = {
  getTitlebarAreaRect: () => DOMRect;
  addEventListener: (type: 'geometrychange', listener: () => void) => void;
  removeEventListener: (type: 'geometrychange', listener: () => void) => void;
};

/** How wide the window buttons are on Windows and Linux, in window pixels, kept as the window resizes. */
function useControlsWidth(on: boolean): number {
  const [width, setWidth] = useState(CONTROLS_FALLBACK);
  useEffect(() => {
    const overlay = (navigator as { windowControlsOverlay?: Overlay }).windowControlsOverlay;
    if (!on || !overlay) return;
    const read = () => {
      const area = overlay.getTitlebarAreaRect();
      if (area.width > 0) setWidth(Math.max(0, window.innerWidth - area.right));
    };
    read();
    overlay.addEventListener('geometrychange', read);
    return () => overlay.removeEventListener('geometrychange', read);
  }, [on]);
  return width;
}

/**
 * The title bar the Desktop app's main window draws in place of the system's, as t3code's: a strip across the top that
 * drags the window, with room on the left for the macOS traffic lights or on the right for the Windows and Linux window
 * buttons, which take the page's theme. A browser tab, or a window with the system's bar, has none. It keeps its
 * window-pixel size whatever the Display size, so the buttons stay centred on it.
 */
export function WindowBar() {
  const bridge = desktopBridge();
  const os = bridge?.windowBar;
  const theme = useUi((state) => state.theme);
  const zoom = DISPLAY_ZOOM[useUi((state) => state.displaySize)];
  const controls = useControlsWidth(os !== undefined && os !== 'darwin');
  useEffect(() => {
    if (os) bridge?.setWindowBarTheme?.(theme);
  }, [bridge, os, theme]);
  useEffect(() => {
    if (!os) return;
    document.documentElement.dataset.windowBar = os;
    return () => {
      delete document.documentElement.dataset.windowBar;
    };
  }, [os]);
  if (!os) return null;
  const px = (windowPx: number) => windowPx / zoom;
  return (
    <div
      data-testid="window-bar"
      className="window-bar flex flex-none items-center justify-center border-b border-line bg-surface select-none"
      style={{
        height: px(HEIGHT),
        paddingLeft: px(os === 'darwin' ? MAC_LIGHTS : 12),
        paddingRight: px(os === 'darwin' ? 12 : controls + 12),
      }}
    >
      <span className="truncate font-brand text-[12.5px] font-semibold text-neutral-700">Ops Console</span>
    </div>
  );
}
