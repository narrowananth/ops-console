import { z } from 'zod';

/**
 * Settings › Appearance's per-browser settings beside the theme: contrast, glass, panel animations and typography. The
 * ranges are t3code's; the defaults keep Ops Console's look.
 */
export const APPEARANCE_CONTRAST = { min: 50, max: 200, step: 5, default: 100 } as const;
/** How solid menus, dialogs and popovers are, in percent; 100 is solid and drops the blur. */
export const GLASS_OPACITY = { min: 40, max: 100, step: 5, default: 100 } as const;
/**
 * The sidebar, the right panel and the terminal drawer open and close over this many milliseconds; 0 is at once. The
 * default is the speed the sidebar always folded at.
 */
export const PANEL_ANIMATION_MS = { min: 0, max: 400, step: 25, default: 200 } as const;

/** How wide a Session's messages and composer may grow, in rem: Comfortable and Wide cap them, Full fills the column. */
export const CHAT_WIDTHS = { comfortable: 48, wide: 64, full: null } as const;
export type ChatWidth = keyof typeof CHAT_WIDTHS;
export const DEFAULT_CHAT_WIDTH: ChatWidth = 'full';

export const FONT_SIZES = {
  interface: { min: 12, max: 20, default: 14 },
  prompt: { min: 12, max: 20, default: 14 },
  code: { min: 10, max: 18, default: 13 },
  terminal: { min: 8, max: 20, default: 13 },
} as const;
export type FontSlot = keyof typeof FONT_SIZES;

/** An empty family is the slot's default stack. */
export type Typography = {
  /** Off: the prompt draws in the interface font, and the terminal in the code font. */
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

const slider = (range: { min: number; max: number; default: number }) =>
  z.number().int().min(range.min).max(range.max).catch(range.default).default(range.default);
const family = z.string().max(200).catch('').default('');

export const typographySchema = z.object({
  separateFonts: z.boolean().catch(false).default(false),
  interfaceFamily: family,
  interfaceSize: slider(FONT_SIZES.interface),
  promptFamily: family,
  promptSize: slider(FONT_SIZES.prompt),
  codeFamily: family,
  codeSize: slider(FONT_SIZES.code),
  terminalFamily: family,
  terminalSize: slider(FONT_SIZES.terminal),
  fontSmoothing: z.boolean().catch(true).default(true),
});

/**
 * Settings › Appearance's settings beside the theme, kept per browser. Read leniently: a value out of range or of the
 * wrong type falls back to its default, so a value stored by another build never stops the console from drawing.
 */
export const appearanceSettingsSchema = z.object({
  contrast: slider(APPEARANCE_CONTRAST),
  glass: slider(GLASS_OPACITY),
  panelAnimationMs: slider(PANEL_ANIMATION_MS),
  chatWidth: z.enum(['comfortable', 'wide', 'full']).catch(DEFAULT_CHAT_WIDTH).default(DEFAULT_CHAT_WIDTH),
  typography: typographySchema.catch(DEFAULT_TYPOGRAPHY).default(DEFAULT_TYPOGRAPHY),
});
export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>;

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  contrast: APPEARANCE_CONTRAST.default,
  glass: GLASS_OPACITY.default,
  panelAnimationMs: PANEL_ANIMATION_MS.default,
  chatWidth: DEFAULT_CHAT_WIDTH,
  typography: DEFAULT_TYPOGRAPHY,
};

/** A stored value as settings: anything unreadable is the defaults. */
export function parseAppearanceSettings(value: unknown): AppearanceSettings {
  const parsed = appearanceSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : DEFAULT_APPEARANCE;
}

/**
 * The family and size a slot draws in: with separate fonts off, the prompt takes the interface font and the terminal
 * the code font.
 */
export function slotFont(typography: Typography, slot: FontSlot): { family: string; size: number } {
  const shared: Partial<Record<FontSlot, FontSlot>> = { prompt: 'interface', terminal: 'code' };
  const from: FontSlot = typography.separateFonts ? slot : (shared[slot] ?? slot);
  return { family: typography[`${from}Family`], size: typography[`${from}Size`] };
}

/** Whether the typography is the defaults, which `theme.css` draws by itself. */
export const isDefaultTypography = (typography: Typography): boolean =>
  (Object.keys(DEFAULT_TYPOGRAPHY) as (keyof Typography)[]).every((key) => typography[key] === DEFAULT_TYPOGRAPHY[key]);
