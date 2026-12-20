import { useEffect } from 'react';

/**
 * F6 areas: each element marked `data-focus-area` that holds no other one shown, in page order. An area remembers the
 * control last focused in it; hidden areas are skipped.
 */
const remembered = new WeakMap<Element, HTMLElement>();

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

const shown = (element: Element) => element.getClientRects().length > 0 && !element.closest('[inert]');

export function focusAreas(): HTMLElement[] {
  const all = [...document.querySelectorAll<HTMLElement>('[data-focus-area]')].filter(shown);
  return all.filter((area) => !all.some((other) => other !== area && area.contains(other)));
}

/** Moves focus to the next area (`step` 1) or the previous one (-1), round the end. */
export function cycleFocusArea(step: 1 | -1): void {
  const areas = focusAreas();
  if (areas.length === 0) return;
  const at = areas.findIndex((area) => area.contains(document.activeElement));
  const next = areas[at === -1 ? (step === 1 ? 0 : areas.length - 1) : (at + step + areas.length) % areas.length];
  if (!next) return;
  const kept = remembered.get(next);
  const target =
    kept?.isConnected && next.contains(kept) && shown(kept)
      ? kept
      : [...next.querySelectorAll<HTMLElement>(FOCUSABLE)].find(shown);
  if (target) {
    target.focus();
    return;
  }
  if (!next.hasAttribute('tabindex')) next.tabIndex = -1;
  next.focus();
}

/** Keeps each area's last focused control, for as long as the page is open. */
export function useRememberAreaFocus(): void {
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      const area = event.target.closest('[data-focus-area]');
      if (area && area !== event.target) remembered.set(area, event.target);
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
}
