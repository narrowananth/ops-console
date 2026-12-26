import { type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button, Spinner } from '../components/ui/button';
import { useSaveScreenshot, useTakeScreenshot } from '../lib/browser-queries';
import { deliverFiles } from './element-picks';
import { onMac } from './input';

type Point = { x: number; y: number };

/** A mark on the screenshot, in the picture's own pixels. */
type Mark =
  | { kind: 'draw'; color: string; points: Point[] }
  | { kind: 'arrow'; color: string; from: Point; to: Point }
  | { kind: 'box'; color: string; from: Point; to: Point }
  | { kind: 'text'; color: string; at: Point; text: string };

type Tool = 'draw' | 'arrow' | 'box' | 'text' | 'erase';

/** Each tool and the letter that picks it. */
const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: 'draw', label: 'Draw', key: 'd' },
  { tool: 'arrow', label: 'Arrow', key: 'a' },
  { tool: 'box', label: 'Box', key: 'b' },
  { tool: 'text', label: 'Text', key: 't' },
  { tool: 'erase', label: 'Erase', key: 'e' },
];

const COLORS: { color: string; label: string }[] = [
  { color: '#ef4444', label: 'Red' },
  { color: '#f59e0b', label: 'Orange' },
  { color: '#22c55e', label: 'Green' },
  { color: '#3b82f6', label: 'Blue' },
  { color: '#ffffff', label: 'White' },
  { color: '#000000', label: 'Black' },
];

/** A stroke's width and a label's size grow with the picture, so a mark reads the same on a small or a large page. */
const strokeFor = (width: number) => Math.max(3, Math.round(width / 320));
const fontFor = (width: number) => Math.max(16, Math.round(width / 55));

/** The two short strokes at an arrow's head. */
function arrowHead(from: Point, to: Point, size: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const wing = (turn: number) => ({
    x: to.x - size * Math.cos(angle + turn),
    y: to.y - size * Math.sin(angle + turn),
  });
  return [wing(Math.PI / 7), wing(-Math.PI / 7)];
}

const boxOf = (from: Point, to: Point) => ({
  x: Math.min(from.x, to.x),
  y: Math.min(from.y, to.y),
  width: Math.abs(to.x - from.x),
  height: Math.abs(to.y - from.y),
});

/** Draws the screenshot and its marks at the picture's size and gives it back as a PNG. */
async function flatten(image: HTMLImageElement, marks: Mark[]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot draw the picture.');
  context.drawImage(image, 0, 0);
  const stroke = strokeFor(canvas.width);
  context.lineWidth = stroke;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const mark of marks) {
    context.strokeStyle = mark.color;
    context.fillStyle = mark.color;
    if (mark.kind === 'draw') {
      context.beginPath();
      mark.points.forEach((point, index) => {
        if (index === 0) context.moveTo(point.x, point.y);
        else context.lineTo(point.x, point.y);
      });
      context.stroke();
    } else if (mark.kind === 'arrow') {
      const [left, right] = arrowHead(mark.from, mark.to, stroke * 5);
      context.beginPath();
      context.moveTo(mark.from.x, mark.from.y);
      context.lineTo(mark.to.x, mark.to.y);
      context.moveTo(left.x, left.y);
      context.lineTo(mark.to.x, mark.to.y);
      context.lineTo(right.x, right.y);
      context.stroke();
    } else if (mark.kind === 'box') {
      const box = boxOf(mark.from, mark.to);
      context.strokeRect(box.x, box.y, box.width, box.height);
    } else {
      context.font = `600 ${fontFor(canvas.width)}px sans-serif`;
      context.textBaseline = 'top';
      context.fillText(mark.text, mark.at.x, mark.at.y);
    }
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not make the picture.'))), 'image/png'),
  );
}

/**
 * The Screenshot button's flow for a Session's tab: `start` takes the page, `element` is the annotator while it is open.
 * Add to message hands the PNG to the Session's message box (this page's or the console's, from a tab's window) and
 * calls `onAdded`; a failed screenshot goes to `onRefused`.
 */
export function useScreenshotMarkup(
  sessionId: string,
  onRefused: (why: string) => void,
  onAdded?: () => void,
): { start: (tabId: string) => void; element: ReactNode } {
  const take = useTakeScreenshot();
  const save = useSaveScreenshot();
  const [shot, setShot] = useState<{ tabId: string; image: Blob } | null>(null);
  const close = () => {
    save.reset();
    setShot(null);
  };
  const start = (tabId: string) => {
    if (take.isPending) return;
    take.mutate(tabId, {
      onSuccess: (image) => setShot({ tabId, image }),
      onError: (error) => onRefused(error.message),
    });
  };
  const element = shot && (
    <ScreenshotAnnotator
      screenshot={shot.image}
      saving={save.isPending}
      error={save.error?.message ?? null}
      onAdd={(png) => {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        // Off the page before the file goes: under an open modal dialog the message box takes no focus, so no chip.
        flushSync(close);
        deliverFiles(sessionId, [new File([png], `screenshot-${stamp}.png`, { type: 'image/png' })]);
        onAdded?.();
      }}
      onSave={(png) => save.mutate({ tabId: shot.tabId, png }, { onSuccess: close })}
      onClose={close}
    />
  );
  return { start, element };
}

/**
 * A screenshot of the page to mark up before it goes to the agent: draw, arrows, boxes and labels in six colors, Erase
 * and Undo. Add to message puts the marked PNG in the Session's message box; Save keeps it in the Output files. The
 * letters D, A, B, T and E pick a tool, Command+Z (Control+Z) undoes, and Escape closes it.
 */
export function ScreenshotAnnotator({
  screenshot,
  saving,
  error,
  onAdd,
  onSave,
  onClose,
}: {
  /** The page as it was, a JPEG from the daemon. */
  screenshot: Blob;
  saving: boolean;
  error: string | null;
  onAdd: (png: Blob) => void;
  onSave: (png: Blob) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const surface = useRef<SVGSVGElement>(null);
  const [source] = useState(() => URL.createObjectURL(screenshot));
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [tool, setTool] = useState<Tool>('draw');
  const [color, setColor] = useState(COLORS[0]?.color ?? '#ef4444');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [draft, setDraft] = useState<Mark | null>(null);
  // A label being typed: where it goes and its text so far.
  const [label, setLabel] = useState<{ at: Point; text: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  useEffect(() => () => URL.revokeObjectURL(source), [source]);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  const latest = useRef({ label, marks });
  latest.current = { label, marks };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (latest.current.label !== null) return;
      if (event.target instanceof HTMLInputElement) return;
      const mod = onMac() ? event.metaKey : event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        setMarks((now) => now.slice(0, -1));
        return;
      }
      if (mod || event.altKey) return;
      const picked = TOOLS.find((one) => one.key === event.key.toLowerCase());
      if (picked) setTool(picked.tool);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** The pointer's place in the picture's pixels. */
  const at = (event: { clientX: number; clientY: number }): Point | null => {
    const node = surface.current;
    if (!node || !size) return null;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: Math.round(((event.clientX - rect.left) / rect.width) * size.width),
      y: Math.round(((event.clientY - rect.top) / rect.height) * size.height),
    };
  };

  const commitLabel = () => {
    if (label && label.text.trim() !== '')
      setMarks((now) => [...now, { kind: 'text', color, at: label.at, text: label.text }]);
    setLabel(null);
  };

  const down = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || tool === 'erase') return;
    const point = at(event);
    if (!point) return;
    if (tool === 'text') {
      commitLabel();
      setLabel({ at: point, text: '' });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(
      tool === 'draw' ? { kind: 'draw', color, points: [point] } : { kind: tool, color, from: point, to: point },
    );
  };
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = at(event);
    if (!draft || !point) return;
    if (draft.kind === 'draw') setDraft({ ...draft, points: [...draft.points, point] });
    else if (draft.kind === 'arrow' || draft.kind === 'box') setDraft({ ...draft, to: point });
  };
  const up = () => {
    if (!draft) return;
    const kept =
      draft.kind === 'draw'
        ? draft.points.length > 1
        : draft.kind !== 'text' && (draft.from.x !== draft.to.x || draft.from.y !== draft.to.y);
    if (kept) setMarks((now) => [...now, draft]);
    setDraft(null);
  };

  const finish = (then: (png: Blob) => void) => {
    const node = image.current;
    if (!node) return;
    setFailed(null);
    setMaking(true);
    flatten(node, marks)
      .then(then, (cause: Error) => setFailed(cause.message))
      .finally(() => setMaking(false));
  };

  const stroke = size ? strokeFor(size.width) : 3;
  const shown = draft ? [...marks, draft] : marks;
  const busy = saving || making;
  const problem = failed ?? error;
  const undoKey = onMac() ? '⌘Z' : 'Ctrl+Z';

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-label="Mark up the screenshot"
      onCancel={(event) => {
        event.preventDefault();
        if (label !== null) setLabel(null);
        else if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
      className="m-auto flex max-h-[calc(100vh-32px)] w-[min(1100px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/50"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <div role="radiogroup" aria-label="Tool" className="flex items-center gap-0.5">
          {TOOLS.map((one) => (
            // biome-ignore lint/a11y/useSemanticElements: a row of buttons that act as radios, as the rest of the kit's
            <button
              key={one.tool}
              type="button"
              role="radio"
              aria-checked={tool === one.tool}
              title={`${one.label} (${one.key.toUpperCase()})`}
              onClick={() => {
                commitLabel();
                setTool(one.tool);
              }}
              className={`cursor-pointer rounded-md border-0 px-2.5 py-1 text-xs ${tool === one.tool ? 'bg-neutral-200 font-semibold text-accent-700' : 'bg-transparent text-neutral-700 hover:bg-neutral-200'}`}
            >
              {one.label}
            </button>
          ))}
        </div>
        <span aria-hidden className="h-5 w-px bg-line" />
        <div role="radiogroup" aria-label="Color" className="flex items-center gap-1">
          {COLORS.map((one) => (
            // biome-ignore lint/a11y/useSemanticElements: a swatch that acts as a radio
            <button
              key={one.color}
              type="button"
              role="radio"
              aria-checked={color === one.color}
              aria-label={one.label}
              title={one.label}
              onClick={() => setColor(one.color)}
              style={{ background: one.color }}
              className={`size-5 cursor-pointer rounded-full border border-neutral-400 p-0 ${color === one.color ? 'ring-2 ring-accent ring-offset-1 ring-offset-card' : ''}`}
            />
          ))}
        </div>
        <span aria-hidden className="h-5 w-px bg-line" />
        <button
          type="button"
          title={`Undo (${undoKey})`}
          disabled={marks.length === 0}
          onClick={() => setMarks((now) => now.slice(0, -1))}
          className="cursor-pointer rounded-md border-0 bg-transparent px-2.5 py-1 text-xs text-neutral-700 hover:bg-neutral-200 disabled:cursor-default disabled:opacity-40"
        >
          Undo
        </button>
        <button
          type="button"
          disabled={marks.length === 0}
          onClick={() => setMarks([])}
          className="cursor-pointer rounded-md border-0 bg-transparent px-2.5 py-1 text-xs text-neutral-700 hover:bg-neutral-200 disabled:cursor-default disabled:opacity-40"
        >
          Clear
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-neutral-300 p-3">
        <div className="relative inline-block max-h-full max-w-full">
          <img
            ref={image}
            src={source}
            alt="The page"
            draggable={false}
            onLoad={(event) =>
              setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
            }
            className="block max-h-[calc(100vh-200px)] max-w-full select-none"
          />
          {size && (
            <svg
              ref={surface}
              role="img"
              aria-label="Marks"
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="none"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              className={`absolute inset-0 size-full touch-none ${tool === 'text' ? 'cursor-text' : tool === 'erase' ? 'cursor-pointer' : 'cursor-crosshair'}`}
            >
              {shown.map((mark, index) => (
                <MarkShape
                  // Marks only grow at the end or lose one; the index is the mark's place.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={index}
                  mark={mark}
                  stroke={stroke}
                  font={fontFor(size.width)}
                  erasing={tool === 'erase'}
                  onErase={() => setMarks((now) => now.filter((_, at) => at !== index))}
                />
              ))}
            </svg>
          )}
          {label && size && (
            <input
              data-compact
              autoFocus
              aria-label="Label"
              value={label.text}
              onChange={(event) => setLabel({ ...label, text: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitLabel();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setLabel(null);
                }
              }}
              onBlur={commitLabel}
              style={{
                left: `${(label.at.x / size.width) * 100}%`,
                top: `${(label.at.y / size.height) * 100}%`,
                color,
              }}
              className="absolute w-48 rounded border border-accent-400 bg-card/90 px-1 py-0.5 text-sm font-semibold outline-none"
            />
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface/40 px-4 py-3">
        {problem && (
          <p role="alert" className="m-0 mr-auto text-xs text-accent-700">
            {problem}
          </p>
        )}
        <Button className="px-3 py-1.5 text-xs" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button className="px-3 py-1.5 text-xs" disabled={busy || !size} onClick={() => finish(onSave)}>
          {saving && <Spinner />}
          Save to Output files
        </Button>
        <Button
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={busy || !size}
          onClick={() => finish(onAdd)}
        >
          Add to message
        </Button>
      </div>
    </dialog>
  );
}

function MarkShape({
  mark,
  stroke,
  font,
  erasing,
  onErase,
}: {
  mark: Mark;
  stroke: number;
  font: number;
  erasing: boolean;
  onErase: () => void;
}) {
  // While erasing, a press on a mark removes it; the drawing surface under it takes no stroke then.
  const erase = erasing
    ? {
        onPointerDown: (event: ReactPointerEvent) => {
          event.stopPropagation();
          onErase();
        },
        'data-erasable': '',
      }
    : {};
  const line = {
    stroke: mark.color,
    strokeWidth: stroke,
    fill: 'none',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  } as const;
  if (mark.kind === 'draw')
    return <polyline {...line} {...erase} points={mark.points.map((point) => `${point.x},${point.y}`).join(' ')} />;
  if (mark.kind === 'arrow') {
    const [left, right] = arrowHead(mark.from, mark.to, stroke * 5);
    return (
      <path
        {...line}
        {...erase}
        d={`M${mark.from.x},${mark.from.y}L${mark.to.x},${mark.to.y}M${left.x},${left.y}L${mark.to.x},${mark.to.y}L${right.x},${right.y}`}
      />
    );
  }
  if (mark.kind === 'box') return <rect {...line} {...erase} {...boxOf(mark.from, mark.to)} />;
  return (
    <text
      {...erase}
      x={mark.at.x}
      y={mark.at.y}
      fill={mark.color}
      fontSize={font}
      fontWeight={600}
      fontFamily="sans-serif"
      dominantBaseline="hanging"
    >
      {mark.text}
    </text>
  );
}
