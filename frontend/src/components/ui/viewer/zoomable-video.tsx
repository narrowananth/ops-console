import { useState } from 'react';
import type { Size } from './pan-zoom';
import { ZoomStage } from './zoom-stage';

/** What a streamed `<video>` or `<audio>` does when it loads and when it stops on an error. */
export type MediaHooks = {
  onReady?: (element: HTMLMediaElement) => void;
  onFailed?: (element: HTMLMediaElement) => void;
};

/** A video with its controls in a ZoomStage, scaled as an image is. Only a pinch, the wheel, the bar and keys move it. */
export function ZoomableVideo({ src, name, onReady, onFailed }: { src: string; name: string } & MediaHooks) {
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
            onReady?.(event.currentTarget);
          }}
          onError={(event) => onFailed?.(event.currentTarget)}
          style={style}
        />
      )}
    </ZoomStage>
  );
}
