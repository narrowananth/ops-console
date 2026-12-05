import { useState } from 'react';
import type { Size } from './pan-zoom';
import { ZoomStage } from './zoom-stage';

/** A video with its controls in a ZoomStage, scaled as an image is. Only a pinch, the wheel, the bar and keys move it. */
export function ZoomableVideo({ src, name }: { src: string; name: string }) {
  const [natural, setNatural] = useState<Size | null>(null);
  return (
    <ZoomStage size={natural} label={name} drag={false}>
      {(style) => (
        // biome-ignore lint/a11y/useMediaCaption: an operator's file has no caption track
        <video
          src={src}
          controls
          onLoadedMetadata={(event) => {
            const { videoWidth: width, videoHeight: height } = event.currentTarget;
            // A file with no picture (audio in a video container) has no size; it gets the controls' own strip.
            setNatural(width > 0 && height > 0 ? { width, height } : { width: 480, height: 54 });
          }}
          style={style}
        />
      )}
    </ZoomStage>
  );
}
