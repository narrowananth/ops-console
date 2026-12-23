import { themeColorToHex } from '@ops-console/shared';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { menu } from './item';
import { usePopover } from './popover';

type Rgb = { r: number; g: number; b: number };
type Hsv = { h: number; s: number; v: number };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function hexToRgb(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (!match?.[1]) return null;
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const rgbToHex = ({ r, g, b }: Rgb) =>
  `#${[r, g, b]
    .map((channel) =>
      Math.round(clamp(channel, 0, 255))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const delta = max - Math.min(rn, gn, bn);
  let h = 0;
  if (delta > 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/** Any CSS colour the theme engine reads, as `#rrggbb`; black when it reads none. */
export function colorAsHex(value: string): string {
  return (themeColorToHex(value) ?? '#000000').slice(0, 7);
}

/**
 * A colour field: a swatch that opens a saturation and brightness square with a hue strip, and hex and RGB fields to
 * type in. `value` is any CSS colour; `onChange` gets `#rrggbb`.
 */
export function ColorPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const popover = usePopover({ align: 'left' });
  const hex = colorAsHex(value);
  // Hue and saturation are kept apart from the colour, so dragging to black or grey does not lose them.
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(hexToRgb(hex) ?? { r: 0, g: 0, b: 0 }));
  const [typed, setTyped] = useState(hex);
  const square = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTyped(hex);
    // Only an outside change of value resets the square; a drag that lands on the same colour keeps its hue.
    setHsv((current) =>
      rgbToHex(hsvToRgb(current)) === hex ? current : rgbToHsv(hexToRgb(hex) ?? { r: 0, g: 0, b: 0 }),
    );
  }, [hex]);

  const put = (next: Hsv) => {
    setHsv(next);
    onChange(rgbToHex(hsvToRgb(next)));
  };

  const dragSquare = (event: PointerEvent<HTMLDivElement>) => {
    const box = square.current?.getBoundingClientRect();
    if (!box || (event.type === 'pointermove' && event.buttons !== 1)) return;
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId);
    put({
      h: hsv.h,
      s: clamp((event.clientX - box.left) / box.width, 0, 1),
      v: 1 - clamp((event.clientY - box.top) / box.height, 0, 1),
    });
  };

  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const commitHex = () => {
    const parsed = hexToRgb(typed.startsWith('#') ? typed : `#${typed}`);
    if (parsed) onChange(rgbToHex(parsed));
    else setTyped(hex);
  };

  return (
    <div className="relative flex items-center gap-2">
      {popover.open && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-50 cursor-default"
          onClick={popover.close}
        />
      )}
      <button
        ref={popover.trigger}
        type="button"
        aria-label={`Pick ${label}`}
        title={`Pick ${label}`}
        aria-expanded={popover.open}
        onClick={() => (popover.open ? popover.close() : popover.show())}
        className="size-6 flex-none cursor-pointer rounded-md border border-divider shadow-sm"
        style={{ background: value }}
      />
      <input
        data-compact
        aria-label={label}
        spellCheck={false}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commitHex}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commitHex();
        }}
        className="w-20 rounded-md border border-divider bg-card px-2 py-1 font-mono text-xs text-text outline-none focus:border-accent-400"
      />
      {popover.open && (
        <div
          ref={popover.panel}
          style={{ ...popover.style, maxHeight: undefined }}
          className={`fixed z-51 flex w-56 flex-col gap-2 p-2 ${menu}`}
        >
          <div
            ref={square}
            role="slider"
            tabIndex={0}
            aria-label={`${label} saturation and brightness`}
            aria-valuetext={`saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
            aria-valuenow={Math.round(hsv.v * 100)}
            onPointerDown={dragSquare}
            onPointerMove={dragSquare}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.02;
              const moves: Record<string, Partial<Hsv>> = {
                ArrowLeft: { s: clamp(hsv.s - step, 0, 1) },
                ArrowRight: { s: clamp(hsv.s + step, 0, 1) },
                ArrowUp: { v: clamp(hsv.v + step, 0, 1) },
                ArrowDown: { v: clamp(hsv.v - step, 0, 1) },
              };
              const move = moves[event.key];
              if (!move) return;
              event.preventDefault();
              put({ ...hsv, ...move });
            }}
            className="relative h-36 cursor-crosshair touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent-400"
            style={{
              background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
            }}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute size-3 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
              style={{ left: `${hsv.s * 100}%`, bottom: `${hsv.v * 100}%` }}
            />
          </div>
          <input
            type="range"
            aria-label={`${label} hue`}
            min={0}
            max={359}
            value={Math.round(hsv.h)}
            onChange={(event) => put({ ...hsv, h: Number(event.target.value) })}
            className="hue-slider h-3 w-full cursor-pointer appearance-none rounded-full"
            style={{
              background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)',
            }}
          />
          <div className="flex gap-1.5">
            {(['r', 'g', 'b'] as const).map((channel) => (
              <label key={channel} className="flex min-w-0 flex-1 items-center gap-1 text-[11px] text-neutral-700">
                {channel.toUpperCase()}
                <input
                  data-compact
                  aria-label={`${label} ${channel.toUpperCase()}`}
                  inputMode="numeric"
                  value={Math.round(rgb[channel])}
                  onChange={(event) => {
                    const n = Number(event.target.value);
                    if (!Number.isFinite(n)) return;
                    onChange(rgbToHex({ ...rgb, [channel]: clamp(n, 0, 255) }));
                  }}
                  className="w-full min-w-0 rounded-md border border-divider bg-card px-1.5 py-0.5 font-mono text-xs text-text outline-none focus:border-accent-400"
                />
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
