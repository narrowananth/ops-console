import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';

/** One pen stroke, in the image's own pixels. */
type Stroke = { color: string; width: number; points: { x: number; y: number }[] };

const COLORS = [
  { value: '#e5484d', label: 'Red' },
  { value: '#f5a524', label: 'Yellow' },
  { value: '#3e63dd', label: 'Blue' },
];

/** The pen's width, as a share of the image's long edge, so it reads the same on a small and a large image. */
const PEN_SHARE = 0.006;

/**
 * Draws over an attached image before it is sent (t3code's image annotation): a pen in three colours, Undo, Clear.
 * Save gives back a PNG of the image with the strokes on it, under the same name; the attachment takes its place.
 */
export function ImageAnnotation({
  name,
  file,
  onSave,
  onClose,
}: {
  name: string;
  file: Blob;
  onSave: (annotated: File) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState(COLORS[0]?.value ?? '#e5484d');
  const drawing = useRef<Stroke | null>(null);

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  useEffect(() => {
    createImageBitmap(file).then(setImage, () => setError('The image could not be read.'));
  }, [file]);

  const paint = (all: Stroke[]) => {
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (!target || !context || !image) return;
    context.drawImage(image, 0, 0);
    for (const stroke of all) {
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.width;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.beginPath();
      stroke.points.forEach((point, index) => {
        if (index === 0) context.moveTo(point.x, point.y);
        else context.lineTo(point.x, point.y);
      });
      if (stroke.points.length === 1 && stroke.points[0]) context.lineTo(stroke.points[0].x, stroke.points[0].y + 0.1);
      context.stroke();
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: draws again when the image loads or a stroke changes
  useEffect(() => paint(strokes), [image, strokes]);

  const at = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * event.currentTarget.width,
      y: ((event.clientY - box.top) / box.height) * event.currentTarget.height,
    };
  };

  const save = () => {
    canvas.current?.toBlob((blob) => {
      if (!blob) return setError('The image could not be saved.');
      // The same name, so the chip in the words still names it.
      onSave(new File([blob], name, { type: 'image/png' }));
    }, 'image/png');
  };

  return (
    <dialog
      ref={dialog}
      aria-label={`Annotate ${name}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto flex max-h-[calc(100vh-48px)] w-[min(1100px,calc(100vw-48px))] flex-col overflow-hidden rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/55"
    >
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="m-0 min-w-0 flex-1 truncate text-sm font-semibold">Annotate {name}</h2>
        <fieldset aria-label="Pen colour" className="m-0 flex gap-1 border-0 p-0">
          {COLORS.map((one) => (
            <button
              key={one.value}
              type="button"
              aria-label={one.label}
              aria-pressed={color === one.value}
              onClick={() => setColor(one.value)}
              style={{ backgroundColor: one.value }}
              className={`size-5 cursor-pointer rounded-full border-2 p-0 ${color === one.value ? 'border-text' : 'border-transparent'}`}
            />
          ))}
        </fieldset>
        <Button
          className="px-2.5 py-1 text-xs"
          disabled={strokes.length === 0}
          onClick={() => setStrokes((now) => now.slice(0, -1))}
        >
          Undo
        </Button>
        <Button className="px-2.5 py-1 text-xs" disabled={strokes.length === 0} onClick={() => setStrokes([])}>
          Clear
        </Button>
        <Button className="px-2.5 py-1 text-xs" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" className="px-2.5 py-1 text-xs" disabled={!image} onClick={save}>
          Save
        </Button>
      </div>
      <div className="flex min-h-40 flex-1 items-center justify-center overflow-auto bg-bg p-4">
        {error ? (
          <p role="alert" className="m-0 text-sm text-accent-700">
            {error}
          </p>
        ) : !image ? (
          <p className="m-0 text-sm text-neutral-700">Opening…</p>
        ) : (
          <canvas
            ref={canvas}
            data-annotation-canvas
            width={image.width}
            height={image.height}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              const width = Math.max(2, Math.max(image.width, image.height) * PEN_SHARE);
              drawing.current = { color, width, points: [at(event)] };
              paint([...strokes, drawing.current]);
            }}
            onPointerMove={(event) => {
              const stroke = drawing.current;
              if (!stroke) return;
              stroke.points.push(at(event));
              paint([...strokes, stroke]);
            }}
            onPointerUp={() => {
              const stroke = drawing.current;
              drawing.current = null;
              if (stroke) setStrokes((now) => [...now, stroke]);
            }}
            className="max-h-[calc(100vh-160px)] max-w-full cursor-crosshair touch-none"
          />
        )}
      </div>
    </dialog>
  );
}
