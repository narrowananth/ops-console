import type { CSSProperties, ReactNode } from 'react';
import { type Size, usePanZoom } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

/**
 * Something with a size of its own (an image, a video) in a box you can pinch, scroll, drag and double click, under a
 * ZoomBar. It starts at Fit. `size` is null until the thing has loaded; `children` draws it with the style that places
 * it. `buttons` go at the end of the bar. `drag` is off for a video, whose controls would not get their clicks.
 */
export function ZoomStage({
  size,
  label,
  buttons,
  className = 'h-[calc(100vh-120px)]',
  drag = true,
  children,
}: {
  size: Size | null;
  label: string;
  buttons?: ReactNode;
  /** Classes of the whole view, which sets its height. */
  className?: string;
  drag?: boolean;
  children: (style: CSSProperties) => ReactNode;
}) {
  const { ref, bind, view, pannable, act } = usePanZoom(size, { drag });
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
        aria-label={`${label}, zoom with pinch, scroll or + and −`}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-white outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info ${pannable ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        {children({
          position: 'absolute',
          left: 0,
          top: 0,
          maxWidth: 'none',
          width: size?.width,
          height: size?.height,
          transformOrigin: '0 0',
          transform: view ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : undefined,
          visibility: view ? 'visible' : 'hidden',
        })}
      </div>
    </div>
  );
}
