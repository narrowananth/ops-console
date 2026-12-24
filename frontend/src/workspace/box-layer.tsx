import { type CSSProperties, type ReactNode, type RefObject, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { consoleRect, consoleWindow } from '../app/ui-store';

type Box = ReturnType<typeof consoleRect>;
type View = ReturnType<typeof consoleWindow>;

/** Room between a layer and what it opens from. */
export const LAYER_GAP = 6;

/**
 * Draws a layer of the message box over the page, outside the panes that scroll and clip. `place` puts it against the
 * anchor and the positioned box around that; it runs again as the box scrolls or grows and as the window resizes.
 */
export function BoxLayer({
  anchor,
  place,
  className,
  children,
}: {
  anchor: RefObject<HTMLElement>;
  /** In the console's own pixels: the page may be zoomed to the display size. Declared outside the component. */
  place: (anchor: Box, around: Box, view: View) => CSSProperties;
  className: string;
  children: ReactNode;
}) {
  const [style, setStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    const from = anchor.current;
    if (!from) return;
    const around = from.offsetParent ?? from;
    const measure = () =>
      setStyle(
        place(consoleRect(from.getBoundingClientRect()), consoleRect(around.getBoundingClientRect()), consoleWindow()),
      );
    measure();
    const grows = new ResizeObserver(measure);
    grows.observe(from);
    grows.observe(around);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      grows.disconnect();
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [anchor, place]);
  return createPortal(
    <div style={style} className={`fixed flex flex-col ${className}`}>
      {children}
    </div>,
    document.body,
  );
}
