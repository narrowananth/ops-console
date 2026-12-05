import { useEffect, useRef, useState } from 'react';
import { wheelPixels } from '../../../browser/input';
import { framePage, readFrameZoom } from './frame-zoom';
import { clampScale, pinchFactor, STEP, zoomKey } from './pan-zoom';
import { ZoomBar } from './zoom-bar';

/**
 * An HTML file in a sandboxed frame under a ZoomBar. The frame lays out in the box divided by the scale, then the whole
 * is scaled up, so the page reads larger and reflows as it would in a window that size. A pinch inside the page reaches
 * this one through the frame's forwarder (`frame-zoom`); the file's own script never runs.
 */
export function HtmlView({ file, name }: { file: Blob; name: string }) {
  const [frame, setFrame] = useState<{ src: string; csp: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const element = useRef<HTMLIFrameElement>(null);
  const gesture = useRef({ start: 1, now: 1 });
  gesture.current.now = scale;

  useEffect(() => {
    let current = true;
    let src: string | null = null;
    framePage(file).then(
      ({ page, csp }) => {
        if (!current) return;
        src = URL.createObjectURL(page);
        setFrame({ src, csp });
      },
      (reason: unknown) => current && setFailure(reason instanceof Error ? reason.message : String(reason)),
    );
    return () => {
      current = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [file]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // Only the frame's own window, and only the forwarder's shapes.
      if (event.source === null || event.source !== element.current?.contentWindow) return;
      const zoom = readFrameZoom(event.data);
      if (!zoom) return;
      if (zoom.kind === 'wheel') {
        const { y } = wheelPixels(
          { deltaMode: zoom.deltaMode, deltaX: 0, deltaY: zoom.deltaY },
          element.current.clientHeight,
        );
        setScale((shown) => clampScale(shown * pinchFactor(y)));
      } else if (zoom.kind === 'gesturestart') gesture.current.start = gesture.current.now;
      else if (zoom.kind === 'gesturechange') setScale(clampScale(gesture.current.start * zoom.scale));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  if (failure)
    return (
      <p role="alert" className="m-0 p-6 text-sm text-accent-700">
        Could not open the page: {failure}
      </p>
    );
  if (!frame) return <p className="m-0 p-6 text-sm text-neutral-700">Opening…</p>;
  return (
    <div className="flex h-[calc(100vh-120px)] w-full flex-col">
      <ZoomBar
        scale={scale}
        actual={false}
        onAction={(action) =>
          setScale(
            action === 'fit' || action === 'actual' ? 1 : clampScale(scale * (action === 'in' ? STEP : 1 / STEP)),
          )
        }
      />
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys + − 0 zoom it while it has focus
        tabIndex={0}
        role="application"
        aria-label="Page, zoom with + and −"
        onKeyDown={(event) => {
          const action = zoomKey(event);
          if (!action) return;
          event.preventDefault();
          setScale(action === 'in' ? clampScale(scale * STEP) : action === 'out' ? clampScale(scale / STEP) : 1);
        }}
        className="relative min-h-0 flex-1 overflow-hidden bg-white outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-info"
      >
        <div
          className="origin-top-left"
          style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }}
        >
          {/* `allow-scripts` alone: no `allow-same-origin`, so the page has an opaque origin and cannot reach the console,
              the daemon or its storage; no form, no top navigation. The `csp` and the page's own `<meta>` admit one script,
              the forwarder, by its hash, and block every other script and every request. */}
          <iframe
            ref={element}
            title={name}
            src={frame.src}
            sandbox="allow-scripts"
            // @ts-expect-error `csp` is not in React's iframe attributes yet
            csp={frame.csp}
            className="size-full border-0 bg-white"
          />
        </div>
      </div>
    </div>
  );
}
