import type { ReactNode } from 'react';
import { Button } from '../button';
import type { ZoomAction } from './pan-zoom';

/** − 62% + Fit 100% in a row, then `children` (a view's own buttons). `actual` is off where Fit and 100% are one. */
export function ZoomBar({
  scale,
  onAction,
  actual = true,
  children,
}: {
  scale: number | null;
  onAction: (action: ZoomAction) => void;
  actual?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-4 py-2">
      <Button className="px-2.5 py-1 text-xs" aria-label="Zoom out" onClick={() => onAction('out')}>
        −
      </Button>
      <span className="min-w-10 text-center font-mono text-xs text-neutral-700">
        {scale === null ? '' : `${Math.round(scale * 100)}%`}
      </span>
      <Button className="px-2.5 py-1 text-xs" aria-label="Zoom in" onClick={() => onAction('in')}>
        +
      </Button>
      <Button className="px-2.5 py-1 text-xs" aria-label="Fit" onClick={() => onAction('fit')}>
        Fit
      </Button>
      {actual && (
        <Button className="px-2.5 py-1 text-xs" aria-label="Actual size" onClick={() => onAction('actual')}>
          100%
        </Button>
      )}
      {children}
    </div>
  );
}
