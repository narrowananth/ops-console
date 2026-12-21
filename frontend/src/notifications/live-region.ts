import { useState } from 'react';

/** A spoken line is cleared after this long, so a screen reader that reads the page later does not hear it again. */
export const CLEAR_SPOKEN_AFTER_MS = 7_000;

/**
 * A polite live region written straight to the DOM, so speaking never draws the page again. `attach` is the region's
 * ref callback; a write while no region is attached is dropped.
 */
export function createLiveRegion() {
  let region: HTMLElement | null = null;
  let clearTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelClear = () => {
    if (clearTimer !== null) clearTimeout(clearTimer);
    clearTimer = null;
  };
  const clear = () => {
    cancelClear();
    if (region !== null) region.textContent = '';
  };
  const announce = (text: string) => {
    if (region === null) return;
    cancelClear();
    // A screen reader ignores a write that leaves the text as it was, so a repeat gains a no-break space.
    region.textContent = region.textContent === text ? `${text}\u00A0` : text;
    clearTimer = setTimeout(clear, CLEAR_SPOKEN_AFTER_MS);
  };
  const attach = (node: HTMLElement | null) => {
    region = node;
  };
  return { attach, announce, clear };
}

export function useLiveRegion() {
  const [region] = useState(createLiveRegion);
  return region;
}

/** What a screen reader hears for a Session's state, the same wherever it is heard. */
export const STATUS_TEXT = {
  working: 'Working',
  approval: 'Needs approval',
  input: 'Needs your input',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
} as const;
