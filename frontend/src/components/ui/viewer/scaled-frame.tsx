import { type ReactNode, useState } from 'react';
import { clampScale, STEP, zoomKey } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

/**
 * A frame scaled by buttons and the keys + − 0, as a pinch inside a sandboxed page never reaches this one. `children` is
 * the `<iframe>`, filling this box: its page lays out in the box divided by the scale, then the whole is scaled up, so
 * the page reads larger and reflows as it would in a window that size.
 */
export function ScaledFrame({ children }: { children: ReactNode }) {
  const [scale, setScale] = useState(1);
  return (
    <div className="flex h-[calc(100vh-120px)] w-full flex-col">
      <ZoomBar
        scale={scale}
        actual={false}
        onAction={(action) =>
          setScale(
            action === 'fit' || action === 'actual' ? 1 : clampScale(scale * (action === 'in' ? STEP : 1 / STEP)),
          )
        }
      />
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys + − 0 1 zoom it while it has focus
        tabIndex={0}
        role="application"
        aria-label="Page, zoom with + and −"
        onKeyDown={(event) => {
          const action = zoomKey(event);
          if (!action) return;
          event.preventDefault();
          setScale(action === 'in' ? clampScale(scale * STEP) : action === 'out' ? clampScale(scale / STEP) : 1);
        }}
        className="relative min-h-0 flex-1 overflow-hidden bg-white outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info"
      >
        <div
          className="origin-top-left"
          style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
