import { pageIcon } from '../notifications/badge';

/** The sidebar logo as an SVG, in the colours given. */
const logo = (fill: string, mark: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${fill}"/><path d="M8 9.5l7 6.5-7 6.5" fill="none" stroke="${mark}" stroke-width="3.2" stroke-linecap="square"/><rect x="17" y="20" width="8" height="3.2" fill="${mark}"/><rect x="25" y="4" width="3" height="3" fill="${mark}"/></svg>`;

/** Draws the tab's icon in the theme's accent and on-fill colours, as the sidebar logo is drawn. */
function paint(): void {
  const style = getComputedStyle(document.documentElement);
  const fill = style.getPropertyValue('--color-accent').trim();
  const mark = style.getPropertyValue('--color-on-fill').trim();
  if (!fill || !mark) return;
  const href = `data:image/svg+xml,${encodeURIComponent(logo(fill, mark))}`;
  const icon = pageIcon();
  if (icon && icon.getAttribute('href') !== href) icon.setAttribute('href', href);
}

/**
 * Keeps the tab's icon in the look's colours: light or dark, and any theme picked in Appearance, which sets its
 * colours on the root element. Returns the stop.
 */
export function followThemeInFavicon(): () => void {
  paint();
  const observer = new MutationObserver(() => paint());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class', 'data-theme', 'data-theme-id'],
  });
  return () => observer.disconnect();
}
