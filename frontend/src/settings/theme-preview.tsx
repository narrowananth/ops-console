import { THEME_PREVIEW_RENDER_SPECS, type ThemeAppearance, type ThemeColors } from '@ops-console/shared';

/**
 * A theme's palette as a round swatch: the canvas tinted toward white or black, with the accent and the message action
 * glowing from opposite sides, as t3code's theme cards draw it.
 */
export function ThemeCircle({
  colors,
  mode,
  size = 40,
}: {
  colors: ThemeColors;
  mode: ThemeAppearance;
  size?: number;
}) {
  const spec = THEME_PREVIEW_RENDER_SPECS[mode];
  const [ax, ay] = spec.accent.center;
  const [bx, by] = spec.action.center;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const background = [
    `radial-gradient(circle at ${pct(ax)} ${pct(ay)}, ${colors.accent} 0%, color-mix(in oklab, ${colors.accent} ${pct(spec.accent.middleOpacity)}, transparent) ${pct(spec.accent.middleOffset)}, transparent ${pct(spec.accent.endOffset)})`,
    `radial-gradient(circle at ${pct(bx)} ${pct(by)}, color-mix(in oklab, ${colors.messageAction} ${pct(spec.action.startOpacity)}, transparent) 0%, transparent ${pct(spec.action.endOffset)})`,
    `color-mix(in oklab, ${colors.canvas} ${pct(spec.baseWeight)}, ${spec.baseTarget})`,
  ].join(', ');
  return (
    <span
      aria-hidden
      className="block flex-none overflow-hidden rounded-full border border-black/10"
      style={{ width: size, height: size }}
    >
      <span
        className="block size-full"
        style={{
          background,
          transform: `scale(${spec.scale})`,
          filter: `blur(${(spec.blurAt56Px * size) / 56}px)`,
        }}
      />
    </span>
  );
}

/** A small drawing of the console in a theme's colours: sidebar, conversation, a message and the composer. */
export function ThemeWireframe({ colors }: { colors: ThemeColors }) {
  return (
    <span
      aria-hidden
      className="flex h-16 w-full overflow-hidden rounded-md border"
      style={{ background: colors.canvas, borderColor: colors.border }}
    >
      <span className="flex w-1/4 flex-col gap-1 p-1.5" style={{ background: colors.sidebar }}>
        <span className="h-1.5 rounded-sm" style={{ background: colors.sidebarRowSelected }} />
        <span className="h-1.5 w-3/4 rounded-sm" style={{ background: colors.sidebarMutedForeground, opacity: 0.4 }} />
        <span className="h-1.5 w-2/3 rounded-sm" style={{ background: colors.sidebarMutedForeground, opacity: 0.4 }} />
      </span>
      <span className="flex flex-1 flex-col justify-between p-1.5">
        <span className="flex flex-col gap-1">
          <span className="h-1.5 w-2/3 rounded-sm" style={{ background: colors.text, opacity: 0.7 }} />
          <span
            className="ml-auto h-3 w-1/2 rounded-sm"
            style={{ background: colors.messageSurface, border: `1px solid ${colors.border}` }}
          />
        </span>
        <span
          className="flex h-3.5 items-center justify-end rounded-sm px-0.5"
          style={{ background: colors.surface, border: `1px solid ${colors.input}` }}
        >
          <span className="size-2.5 rounded-sm" style={{ background: colors.accent }} />
        </span>
      </span>
    </span>
  );
}
