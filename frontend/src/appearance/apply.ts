import {
  APP_THEME_VARIABLES,
  APPEARANCE_CONTRAST,
  type AppearanceSettings,
  CHAT_WIDTHS,
  cssFontFamily,
  DEFAULT_FONT_STACKS,
  GLASS_OPACITY,
  isDefaultTypography,
  STANDARD_THEME_ID,
  slotFont,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
} from '@ops-console/shared';
import { useUi } from '../app/ui-store';
import { apiBlob } from '../lib/api';
import { useAppearance } from './settings';
import { applyThemeCss, checkAskingColors } from './theme-css';
import { drawnTheme, useThemes } from './themes';

/**
 * Draws the picked theme and the appearance settings on the page: `--app-theme-*` variables, which `theme.css` maps
 * onto the console's colours, the theme's CSS, its background image, and the variables for contrast, glass, panel
 * animations, chat width, HTML preview width and fonts. A snapshot of the variables goes to storage, where the script in `index.html` reads
 * it before the first paint.
 */

/** Where the script in `index.html` reads the look before the first paint. */
export const BOOT_KEY = 'ops-console-theme-boot';

type ModeLook = { id: string; vars: Record<string, string> };

/** The page's look in both modes, as the boot script applies it. */
export type BootLook = {
  attrs: Record<string, string>;
  vars: Record<string, string>;
  modes: Record<ThemeAppearance, ModeLook>;
};

/** Attributes the look may set on `<html>`; one the look leaves out is removed. */
const LOOK_ATTRIBUTES = ['data-glass', 'data-font-smoothing', 'data-html-preview-width'] as const;

function modeLook(mode: ThemeAppearance, contrast: number): ModeLook {
  const { theme, colors } = drawnTheme(mode);
  // The standard theme at full contrast is what `theme.css` draws by itself.
  if (theme.id === STANDARD_THEME_ID && contrast === APPEARANCE_CONTRAST.default) return { id: '', vars: {} };
  const vars: Record<string, string> = {};
  for (const role of THEME_COLOR_ROLES) vars[APP_THEME_VARIABLES[role]] = colors[role];
  return { id: theme.id, vars };
}

function appearanceVars(settings: AppearanceSettings): Record<string, string> {
  const vars: Record<string, string> = {};
  const { contrast, glass, panelAnimationMs, chatWidth, typography } = settings;
  if (contrast !== APPEARANCE_CONTRAST.default) {
    vars['--appearance-contrast-base'] = `${Math.min(contrast, 100)}%`;
    vars['--appearance-contrast-boost'] = `${Math.max(contrast - 100, 0)}%`;
    vars['--appearance-contrast-border-boost'] = `${Math.max(contrast - 100, 0) / 4}%`;
  }
  if (glass !== GLASS_OPACITY.default) vars['--glass-opacity'] = `${glass}%`;
  vars['--panel-animation-ms'] = `${panelAnimationMs}ms`;
  const width = CHAT_WIDTHS[chatWidth];
  if (width !== null) vars['--chat-max-width'] = `${width}rem`;
  if (!isDefaultTypography(typography)) {
    const ui = slotFont(typography, 'interface');
    const code = slotFont(typography, 'code');
    const prompt = slotFont(typography, 'prompt');
    const uiFamily = cssFontFamily(ui.family, DEFAULT_FONT_STACKS.interface);
    vars['--font-body'] = uiFamily;
    vars['--font-heading'] = uiFamily;
    vars['--font-size-ui'] = `${ui.size}px`;
    vars['--font-mono'] = cssFontFamily(code.family, DEFAULT_FONT_STACKS.mono);
    vars['--font-size-code'] = `${code.size}px`;
    vars['--font-prompt'] = cssFontFamily(
      prompt.family,
      typography.separateFonts ? DEFAULT_FONT_STACKS.interface : uiFamily,
    );
    vars['--font-size-prompt'] = `${prompt.size}px`;
  }
  return vars;
}

export function currentLook(): BootLook {
  const { settings } = useAppearance.getState();
  const attrs: Record<string, string> = {};
  if (settings.glass !== GLASS_OPACITY.default) attrs['data-glass'] = '';
  if (!settings.typography.fontSmoothing) attrs['data-font-smoothing'] = 'system';
  if (settings.htmlPreviewWidth !== 'chat') attrs['data-html-preview-width'] = settings.htmlPreviewWidth;
  return {
    attrs,
    vars: appearanceVars(settings),
    modes: { light: modeLook('light', settings.contrast), dark: modeLook('dark', settings.contrast) },
  };
}

let setVars = new Set<string>();

/** Puts `look` on the page for `mode`, removing what an earlier look set and this one leaves out. */
export function applyLook(look: BootLook, mode: ThemeAppearance): void {
  const root = document.documentElement;
  const modeLook = look.modes[mode];
  const vars = { ...look.vars, ...modeLook.vars };
  for (const name of setVars) if (!(name in vars)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  setVars = new Set(Object.keys(vars));
  if (modeLook.id) root.dataset.themeId = modeLook.id;
  else delete root.dataset.themeId;
  for (const attribute of LOOK_ATTRIBUTES) {
    const value = look.attrs[attribute];
    if (value === undefined) root.removeAttribute(attribute);
    else root.setAttribute(attribute, value);
  }
}

function saveBootLook(look: BootLook): void {
  try {
    localStorage.setItem(BOOT_KEY, JSON.stringify(look));
  } catch {
    // Storage full: the next load draws the standard look for a moment, then this one.
  }
}

let background: { key: string; url: string | null; abort: AbortController | null } = {
  key: '',
  url: null,
  abort: null,
};

/** Shows the drawn theme's background image, from the machine's Published theme of the same id, as a blob URL. */
function applyBackground(themeId: string): void {
  const revision = useThemes.getState().backgrounds[themeId];
  const key = revision ? `${themeId}:${revision}` : '';
  if (key === background.key) return;
  background.abort?.abort();
  const root = document.documentElement;
  root.style.removeProperty('--theme-background-image');
  if (background.url) URL.revokeObjectURL(background.url);
  background = { key, url: null, abort: null };
  if (!key) return;
  const abort = new AbortController();
  background.abort = abort;
  apiBlob(`/themes/${encodeURIComponent(themeId)}/background?v=${encodeURIComponent(revision ?? '')}`).then(
    (blob) => {
      if (abort.signal.aborted || !blob.type.startsWith('image/')) return;
      const url = URL.createObjectURL(blob);
      background.url = url;
      root.style.setProperty('--theme-background-image', `url("${url}")`);
    },
    () => {
      // No image this time; the next change of theme or revision tries again.
      if (background.key === key) background.key = '';
    },
  );
}

/** Draws the look now and whenever a theme, a pick, a setting or the mode changes. Returns the unsubscribe. */
export function startAppearance(): () => void {
  const draw = () => {
    const mode = useUi.getState().theme;
    const look = currentLook();
    document.documentElement.dataset.theme = mode;
    applyLook(look, mode);
    const { theme, colors } = drawnTheme(mode);
    checkAskingColors(look.modes[mode].id, colors, useThemes.getState().backgrounds[theme.id] !== undefined);
    applyThemeCss(theme.css);
    applyBackground(theme.id);
    // The editor's draft is not kept: a reload draws the saved pick.
    if (useThemes.getState().draft === null) saveBootLook(look);
  };
  draw();
  const stops = [
    useThemes.subscribe(draw),
    useAppearance.subscribe(draw),
    useUi.subscribe((state, before) => {
      if (state.theme !== before.theme) draw();
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
