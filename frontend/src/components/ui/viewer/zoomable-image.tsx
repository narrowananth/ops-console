import { type ReactNode, useState } from 'react';
import type { Size } from './pan-zoom';
import { ZoomStage } from './zoom-stage';

/** An SVG with no size of its own reports 0 by 0; it is drawn in this box, which Fit then scales down. */
const SVG_BOX: Size = { width: 800, height: 600 };

/** An image in a ZoomStage. Give a new `key` for a new `src`. */
export function ZoomableImage({
  src,
  alt,
  buttons,
  className,
}: {
  src: string;
  alt: string;
  buttons?: ReactNode;
  className?: string;
}) {
  const [natural, setNatural] = useState<Size | null>(null);
  return (
    <ZoomStage size={natural} label={alt} buttons={buttons} className={className}>
      {(style) => (
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            setNatural(width > 0 && height > 0 ? { width, height } : SVG_BOX);
          }}
          style={style}
        />
      )}
    </ZoomStage>
  );
}
