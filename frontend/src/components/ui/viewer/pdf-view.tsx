import { useState } from 'react';
import { ScaledFrame } from './scaled-frame';

/**
 * A PDF in the browser's own viewer, which takes a pinch itself, under a ZoomBar that scales the frame. The page cannot
 * reach into that viewer, so the bar is the one control it can put in front of every browser's.
 */
export function PdfView({ src, name }: { src: string; name: string }) {
  const [scale, setScale] = useState(1);
  return (
    <ScaledFrame scale={scale} onScale={setScale}>
      <iframe title={name} src={src} className="size-full border-0" />
    </ScaledFrame>
  );
}
