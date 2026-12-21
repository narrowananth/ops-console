import type { HtmlRenderImage } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { CloseIcon } from '../components/ui/icons';
import { ZoomableImage } from '../components/ui/viewer/zoomable-image';

/**
 * The image a reader clicked in a page, with the page's other images to step through: the arrow keys or the buttons
 * move, Escape or a click on the dimmed page closes.
 */
export function ImageGallery({
  images,
  index,
  onClose,
}: {
  images: readonly HtmlRenderImage[];
  index: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [at, setAt] = useState(index);
  const image = images[at] ?? images[0];
  const many = images.length > 1;
  const step = (by: number) => setAt((current) => (current + by + images.length) % images.length);

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  if (image === undefined) return null;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-label={image.name}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (!many) return;
        if (event.key === 'ArrowLeft') step(-1);
        else if (event.key === 'ArrowRight') step(1);
        else return;
        event.preventDefault();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto flex h-[calc(100vh-96px)] w-[min(1100px,calc(100vw-48px))] flex-col overflow-hidden rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/55"
    >
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="m-0 min-w-0 flex-1 truncate text-sm font-semibold">{image.name}</h2>
        {many && (
          <>
            <Button className="px-2.5 py-1 text-xs" aria-label="Previous image" onClick={() => step(-1)}>
              ‹
            </Button>
            <span className="font-mono text-xs text-neutral-700">
              {at + 1} / {images.length}
            </span>
            <Button className="px-2.5 py-1 text-xs" aria-label="Next image" onClick={() => step(1)}>
              ›
            </Button>
          </>
        )}
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 hover:bg-neutral-200 hover:text-text"
        >
          <CloseIcon />
        </button>
      </div>
      <ZoomableImage key={image.src} src={image.src} alt={image.name} className="min-h-0 flex-1" />
    </dialog>
  );
}
