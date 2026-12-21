/** The names the Sessions page gives a Session's own window (`usePopOuts('ops-console-session-')`). */
export const POP_OUT_PREFIX = 'ops-console-session-';

export function isPopOutName(name: string): boolean {
  return name.startsWith(POP_OUT_PREFIX) && name.length > POP_OUT_PREFIX.length;
}

/** A Session window's size, as t3code's pop-out: 1080 × 800 or the work area if smaller, no smaller than the main one. */
export function popOutSize(
  workArea: { width: number; height: number },
  minimum: { width: number; height: number },
): { width: number; height: number; minWidth: number; minHeight: number } {
  return {
    width: Math.min(1080, workArea.width),
    height: Math.min(800, workArea.height),
    minWidth: Math.min(minimum.width, workArea.width),
    minHeight: Math.min(minimum.height, workArea.height),
  };
}

/** A crashed page reloads after this long. */
export const CRASH_RELOAD_MS = 500;
/** At most this many reloads in `CRASH_WINDOW_MS`; past it the next waits for the oldest to age out, and never gives up. */
export const CRASH_RELOADS = 3;
export const CRASH_WINDOW_MS = 60_000;

/** When to reload a page that crashed, as t3code's: soon, but not more than three times a minute. */
export class CrashReloads {
  private readonly at: number[] = [];

  /** The wait before the next reload, recorded as happening then. */
  next(now: number): number {
    while (this.at.length > 0 && now - (this.at[0] ?? 0) >= CRASH_WINDOW_MS) this.at.shift();
    const wait =
      this.at.length < CRASH_RELOADS
        ? CRASH_RELOAD_MS
        : Math.max(CRASH_RELOAD_MS, (this.at[0] ?? now) + CRASH_WINDOW_MS - now);
    this.at.push(now + wait);
    if (this.at.length > CRASH_RELOADS) this.at.shift();
    return wait;
  }
}
