import { z } from 'zod';
import { readStored } from './remember';

/**
 * Per browser: whether a run the operator started shakes the console when it ends. A Mac has no way for a web page to
 * vibrate (the browser's vibration call is for phones), so the console shakes its own window instead. On by default.
 */
export const BUZZ_KEY = 'notify.vibration';
export const buzzSchema = z.boolean();

/** Per browser: how hard the shake is, 0 to 100. */
export const BUZZ_LEVEL_KEY = 'notify.vibration.level';
export const buzzLevelSchema = z.number().min(0).max(100);
export const DEFAULT_BUZZ_LEVEL = 50;

/** How far the window moves at each end of the shake, in pixels: none at 0, 12 at full level. */
export const shakeDistance = (level: number): number => 0.12 * Math.min(Math.max(level, 0), 100);

/**
 * A short shake of the page: one for a run that finished, a longer one for a run that failed. `always` shakes it with
 * the setting off, for the Test button. A reader who asked their system for less motion gets none.
 */
export function playBuzz(outcome: 'done' | 'failed', always = false): void {
  if (!always && !readStored(BUZZ_KEY, buzzSchema, true)) return;
  const distance = shakeDistance(readStored(BUZZ_LEVEL_KEY, buzzLevelSchema, DEFAULT_BUZZ_LEVEL));
  if (distance === 0) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const swings = outcome === 'done' ? 3 : 6;
  const keyframes: Keyframe[] = [{ transform: 'translateX(0)' }];
  for (let swing = 0; swing < swings; swing++) {
    // Each swing is smaller than the last, so the shake dies away instead of stopping.
    const reach = distance * (1 - swing / (swings + 1));
    keyframes.push({ transform: `translateX(${swing % 2 === 0 ? -reach : reach}px)` });
  }
  keyframes.push({ transform: 'translateX(0)' });
  document.body.animate(keyframes, { duration: swings * 70, easing: 'ease-in-out' });
}
