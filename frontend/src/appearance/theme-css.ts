// Ported from t3code (apps/web/src/themeCss.ts, MIT, Copyright (c) 2026 T3 Tools Inc.); see NOTICE.
import {
  mixThemeRgbColors,
  parseThemeColor,
  type ThemeColorRole,
  type ThemeColors,
  themeContrastRatio,
  themeCssValueFetches,
  themeCssWithoutDeclarations,
  themeOklchToRgb,
} from '@ops-console/shared';

// Theme CSS comes from imported files and from agents, so it must not fetch: a url() on an attribute selector can send
// what is on screen to another host. The browser parses the text first, so the checks see normalized values and CSS
// escapes in a function name cannot dodge them.

let themeSheet: CSSStyleSheet | null = null;
let appliedCss = '';

// What the operator reads before they agree: an Approval, a secret request, a confirm dialog, or a card marked
// `data-asking` that asks in its own place, such as a proposed plan.
const ASKING = '[data-approval-id], [data-secret-request], [role="alertdialog"], [data-asking]';

// The words of what asks, by colour role, with each surface they stand on.
const ASKED: [words: ThemeColorRole, surfaces: ThemeColorRole[]][] = [
  ['text', ['canvas', 'surface', 'surfaceOverlay', 'sidebar', 'secondary', 'accentSurface']],
  ['textMuted', ['canvas', 'surface', 'surfaceOverlay', 'sidebar', 'accentSurface']],
  ['accentForeground', ['accent']],
  ['codeForeground', ['codeBackground']],
];
/** The surfaces with nothing of the theme's picture behind them: it shows behind a Session's conversation only. */
const OFF_PICTURE: ThemeColorRole[] = ['canvas', 'sidebar'];
/** The least contrast of words that ask. Every bundled theme clears it. */
const MIN_CONTRAST = 2.5;

/** The drawn theme's id when its colours hide the words of what asks, else null. */
let unreadable: string | null = null;
let watching = false;

function readable(colors: ThemeColors, picture: boolean): boolean {
  const over = (role: ThemeColorRole, behind: ReturnType<typeof themeOklchToRgb>) => {
    const parsed = parseThemeColor(colors[role]);
    return parsed ? mixThemeRgbColors(behind, themeOklchToRgb(parsed.color), parsed.alpha) : behind;
  };
  const canvas = over('canvas', { r: 255, g: 255, b: 255 });
  return ASKED.every(([words, surfaces]) =>
    surfaces.every((role) => {
      // Nothing here knows the picture's colours, so a surface that lets it through counts as too close to read.
      if (picture && !OFF_PICTURE.includes(role) && (parseThemeColor(colors[role])?.alpha ?? 1) < 1) return false;
      const surface = over(role, canvas);
      return themeContrastRatio(over(words, surface), surface) >= MIN_CONTRAST;
    }),
  );
}

/**
 * Turns the theme's CSS off while the operator is asked something, so it cannot hide or change the words. The whole
 * sheet goes, because a rule on the page around a card, a font face or a registered property reaches the card too.
 * Colours too close to read give way to the console's own for that time.
 */
export function dropWhileAsking(): void {
  const asking = document.querySelector(ASKING) !== null;
  if (themeSheet) themeSheet.disabled = asking;
  if (unreadable !== null) document.documentElement.dataset.themeId = asking ? '' : unreadable;
}

/** An observer runs before the page is painted, so no card shows with the theme's CSS or unreadable colours on it. */
function watchAsking(): void {
  dropWhileAsking();
  if (watching) return;
  watching = true;
  new MutationObserver(dropWhileAsking).observe(document, { childList: true, subtree: true });
}

/**
 * Notes whether what asks can be read in the colours just drawn, over the theme's `picture` when it has one; an empty
 * `id` is the console's own look.
 */
export function checkAskingColors(id: string, colors: ThemeColors, picture: boolean): void {
  unreadable = id !== '' && !readable(colors, picture) ? id : null;
  if (unreadable !== null) watchAsking();
}

type RuleParent = Pick<CSSStyleSheet, 'cssRules' | 'deleteRule'>;

// @keyframes also has both members, but its deleteRule takes a keyframe selector.
const isRuleParent = (rule: CSSRule): rule is CSSRule & RuleParent =>
  'cssRules' in rule && 'deleteRule' in rule && !(rule instanceof CSSKeyframesRule);

// A shorthand holding var() leaves its longhands reading "" until substitution. item(), not indexing: Chromium's
// CSSPositionTryDescriptors returns undefined by index.
function pendingLonghands(style: CSSStyleDeclaration): string[] {
  return Array.from({ length: style.length }, (_, index) => style.item(index)).filter(
    (property) => !property.startsWith('--') && style.getPropertyValue(property) === '',
  );
}

/** Every declaration block the browser finds in `text`, parsed apart from the theme sheet. */
function parsedStyles(text: string): CSSStyleDeclaration[] {
  const styles: CSSStyleDeclaration[] = [];
  const collect = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if ('style' in rule && rule.style instanceof CSSStyleDeclaration) styles.push(rule.style);
      if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) collect(rule.cssRules);
    }
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  collect(sheet.cssRules);
  return styles;
}

/**
 * Whether a shorthand that `style` leaves pending can fetch. cssText shows its text until a later declaration
 * overrides one of its longhands; `hiddenFetches` says what to make of one that then does not come back from parsing.
 */
function pendingShorthandFetches(style: CSSStyleDeclaration, hiddenFetches: boolean): boolean {
  const pending = pendingLonghands(style);
  if (pending.length === 0) return false;
  const text = style.cssText;
  if (themeCssValueFetches(text)) return true;
  if (!hiddenFetches) return false;
  const shown = new Set(parsedStyles(`x{${text}}`).flatMap(pendingLonghands));
  return pending.some((longhand) => !shown.has(longhand));
}

/** The source without the var() shorthands that can fetch, so none is left for a later declaration to hide. */
function withoutFetchingShorthands(css: string): string {
  return themeCssWithoutDeclarations(css, (candidate) =>
    [...parsedStyles(candidate), ...parsedStyles(`x{${candidate}}`)].some((style) =>
      pendingShorthandFetches(style, true),
    ),
  );
}

function stripDeclarations(rule: CSSRule): boolean {
  if (!('style' in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let item = rule.style.length - 1; item >= 0; item--) {
    const property = rule.style.item(item);
    if (themeCssValueFetches(rule.style.getPropertyValue(property))) rule.style.removeProperty(property);
  }
  if (pendingShorthandFetches(rule.style, false)) {
    for (const longhand of pendingLonghands(rule.style)) rule.style.removeProperty(longhand);
  }
  return true;
}

/** Keeps only rule shapes it can check, so a new at-rule that fetches is dropped by default. */
function stripFetches(parent: RuleParent): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index--) {
    const rule = parent.cssRules[index];
    if (!rule) continue;
    const hasStyle = stripDeclarations(rule);
    if (rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) stripDeclarations(frame);
    } else if (isRuleParent(rule)) {
      stripFetches(rule);
    } else if (rule instanceof CSSPropertyRule) {
      // A registered property's initial value is used wherever var() reads it.
      if (themeCssValueFetches(rule.initialValue ?? '')) parent.deleteRule(index);
    } else if (!hasStyle && !(rule instanceof CSSLayerStatementRule) && !(rule instanceof CSSNamespaceRule)) {
      parent.deleteRule(index);
    }
  }
}

/** The theme's rules as the page holds them, after cleaning: what the editor shows as applied. */
export function appliedThemeCss(): string {
  return themeSheet ? Array.from(themeSheet.cssRules, (rule) => rule.cssText).join('\n') : '';
}

/**
 * Puts the theme's CSS on the page after the console's own styles, without anything that could load a file. CSS the
 * browser cannot parse applies nothing.
 */
export function applyThemeCss(css: string | undefined): void {
  const next = css ?? '';
  if (next === appliedCss) return;
  if (!themeSheet) {
    // Adopted sheets order after the document's own, and they cannot hold @import.
    themeSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, themeSheet];
    watchAsking();
  }
  try {
    themeSheet.replaceSync(withoutFetchingShorthands(next));
    stripFetches(themeSheet);
  } catch {
    // A half-cleaned sheet can still fetch; leave none applied so the next call retries.
    themeSheet.replaceSync('');
    appliedCss = '';
    return;
  }
  appliedCss = next;
}
