import { type ReactNode, useState } from 'react';
import type { Size } from './pan-zoom';
import { usePanZoom } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

/** An SVG with no size of its own reports 0 by 0; it is drawn in this box, which Fit then scales down. */
const SVG_BOX: Size = { width: 800, height: 600 };

/**
 * An image in a box you can pinch, scroll, drag and double click, under a ZoomBar. It starts at Fit. `buttons` go at the
 * end of the bar. The box's height is the Viewer's; give a new `key` for a new `src`.
 */
export function ZoomableImage({
  src,
  alt,
  buttons,
  className = 'h-[calc(100vh-120px)]',
}: {
  src: string;
  alt: string;
  buttons?: ReactNode;
  /** Classes of the whole view, which sets its height. */
  className?: string;
}) {
  const [natural, setNatural] = useState<Size | null>(null);
  const { ref, bind, view, pannable, act } = usePanZoom(natural);
  return (
    <div className={`flex min-h-0 w-full flex-col ${className}`}>
      <ZoomBar scale={view?.scale ?? null} onAction={act}>
        {buttons}
      </ZoomBar>
      <div
        ref={ref}
        {...bind}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys + − 0 1 zoom it while it has focus
        tabIndex={0}
        role="application"
        aria-label={`${alt}, zoom with pinch, scroll or + and −`}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-white outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info ${pannable ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            setNatural(width > 0 && height > 0 ? { width, height } : SVG_BOX);
          }}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            maxWidth: 'none',
            width: natural?.width,
            height: natural?.height,
            transformOrigin: '0 0',
            transform: view ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : undefined,
            visibility: view ? 'visible' : 'hidden',
          }}
        />
      </div>
    </div>
  );
}
