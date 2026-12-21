/**
 * Settings › Appearance's per-browser settings beside the theme: contrast, glass, panel animations and typography. The
 * ranges are t3code's; the defaults keep Ops Console's look.
 */
export const APPEARANCE_CONTRAST = { min: 50, max: 200, step: 5, default: 100 } as const;
/** How solid menus, dialogs and popovers are, in percent; 100 is solid and drops the blur. */
export const GLASS_OPACITY = { min: 40, max: 100, step: 5, default: 100 } as const;
/** Sidebars, the right panel and the terminal drawer open and close over this many milliseconds; 0 is at once. */
export const PANEL_ANIMATION_MS = { min: 0, max: 400, step: 25, default: 0 } as const;

export const FONT_SIZES = {
  interface: { min: 12, max: 20, default: 14 },
  prompt: { min: 12, max: 20, default: 14 },
  code: { min: 10, max: 18, default: 13 },
  terminal: { min: 8, max: 20, default: 13 },
} as const;
export type FontSlot = keyof typeof FONT_SIZES;

/** An empty family is the slot's default stack. */
export type Typography = {
  /** Off: one monospace family and size for the prompt, code and the terminal. */
  separateFonts: boolean;
  interfaceFamily: string;
  interfaceSize: number;
  promptFamily: string;
  promptSize: number;
  codeFamily: string;
  codeSize: number;
  terminalFamily: string;
  terminalSize: number;
  /** Grayscale (thinner) text smoothing on macOS instead of the system's own. */
  fontSmoothing: boolean;
};

export const DEFAULT_TYPOGRAPHY: Typography = {
  separateFonts: false,
  interfaceFamily: '',
  interfaceSize: FONT_SIZES.interface.default,
  promptFamily: '',
  promptSize: FONT_SIZES.prompt.default,
  codeFamily: '',
  codeSize: FONT_SIZES.code.default,
  terminalFamily: '',
  terminalSize: FONT_SIZES.terminal.default,
  fontSmoothing: true,
};

/** The stacks an empty family stands for, as `theme.css` sets them. */
export const DEFAULT_FONT_STACKS = {
  interface: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, monospace',
} as const;

/**
 * A family as CSS: a name that needs quotes gets them, and the slot's default stack follows so a missing font falls
 * back. A family that already holds a list is taken as written.
 */
export function cssFontFamily(family: string, fallback: string): string {
  const name = family.trim();
  if (name === '') return fallback;
  if (name.includes(',')) return `${name}, ${fallback}`;
  const quoted = /^["'].*["']$/.test(name) || /^[a-z-]+$/i.test(name) ? name : `"${name.replace(/"/g, '\\"')}"`;
  return `${quoted}, ${fallback}`;
}
