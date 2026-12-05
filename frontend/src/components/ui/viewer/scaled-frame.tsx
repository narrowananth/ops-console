import type { ReactNode } from 'react';
import { framedScale, zoomKey } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

/**
 * A frame scaled by the ZoomBar and the keys + − 0. `children` is the `<iframe>`, filling this box: its page lays out in the
 * box divided by the scale, then the whole is scaled up, so the page reads larger and reflows as it would in a window
 * that size. Fit and 100% are one here.
 */
export function ScaledFrame({
  scale,
  onScale,
  children,
}: {
  scale: number;
  onScale: (scale: number) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex h-[calc(100vh-120px)] w-full flex-col">
      <ZoomBar scale={scale} actual={false} onAction={(action) => onScale(framedScale(scale, action))} />
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys + − 0 zoom it while it has focus
        tabIndex={0}
        role="application"
        aria-label="Page, zoom with + and −"
        onKeyDown={(event) => {
          const action = zoomKey(event);
          if (!action) return;
          event.preventDefault();
          onScale(framedScale(scale, action));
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
