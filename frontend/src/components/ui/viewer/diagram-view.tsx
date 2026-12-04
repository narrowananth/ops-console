import { useEffect, useRef, useState } from 'react';
import { copyLabel, useCopy, useCopyOf } from '../../../lib/clipboard';
import { Button } from '../button';
import { CodeBlock } from '../code-block';
import { type DiagramKind, DrawingUnavailable, draw, pngOf } from './draw';
import { ZoomableImage } from './zoomable-image';

type Drawn = { svg: string } | { message: string; unavailable: boolean } | null;

/**
 * A Mermaid or Graphviz source drawn as an image you can pinch, drag and zoom, with Fit, Copy as SVG, Copy as PNG and
 * full screen. A source that does not read shows the parser's message above it; drawing code that did not load shows the
 * source with that note.
 */
export function DiagramView({ kind, source, name }: { kind: DiagramKind; source: string; name: string }) {
  const [drawn, setDrawn] = useState<Drawn>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [svgCopied, copySvg] = useCopy();
  const [pngCopied, copyPng] = useCopyOf();

  useEffect(() => {
    setDrawn(null);
    let current = true;
    draw(kind, source).then(
      (svg) => current && setDrawn({ svg }),
      (failure: unknown) =>
        current &&
        setDrawn({
          message: failure instanceof Error ? failure.message : String(failure),
          unavailable: failure instanceof DrawingUnavailable,
        }),
    );
    return () => {
      current = false;
    };
  }, [kind, source]);
  useEffect(() => {
    if (!drawn || !('svg' in drawn)) return;
    const made = URL.createObjectURL(new Blob([drawn.svg], { type: 'image/svg+xml' }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [drawn]);
  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  if (!drawn) return <p className="m-0 p-6 text-sm text-neutral-700">Drawing…</p>;
  if ('message' in drawn)
    return (
      <div className="flex w-full flex-col gap-2 self-start p-4">
        <p role="alert" className="m-0 text-sm text-accent-700">
          {drawn.unavailable ? 'Could not load the drawing code: ' : 'Could not draw it: '}
          {drawn.message}
        </p>
        <CodeBlock
          text={source}
          tone="light"
          className="m-0 overflow-auto rounded-lg bg-card p-3 font-mono text-xs whitespace-pre-wrap"
        />
      </div>
    );
  const { svg } = drawn;
  return (
    <div ref={root} className="flex h-[calc(100vh-120px)] min-h-0 w-full flex-col self-start [&:fullscreen]:bg-bg">
      {url && (
        <ZoomableImage
          key={url}
          src={url}
          alt={name}
          className="h-full"
          buttons={
            <div className="ml-auto flex gap-2">
              <Button className="px-2.5 py-1 text-xs" onClick={() => copySvg(svg)}>
                {copyLabel(svgCopied, 'Copy as SVG')}
              </Button>
              <Button
                className="px-2.5 py-1 text-xs"
                // Safari allows an async write only when the item is handed over as a promise.
                onClick={() => copyPng(navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(svg) })]))}
              >
                {copyLabel(pngCopied, 'Copy as PNG')}
              </Button>
              {document.fullscreenEnabled && (
                <Button
                  className="px-2.5 py-1 text-xs"
                  onClick={() => void (full ? document.exitFullscreen() : root.current?.requestFullscreen())}
                >
                  {full ? 'Exit full screen' : 'Full screen'}
                </Button>
              )}
            </div>
          }
        />
      )}
    </div>
  );
}
