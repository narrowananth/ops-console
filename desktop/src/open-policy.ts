/**
 * Where a link a console page opens goes. A page of the same console opens in a window of the app (a Session's or a
 * browser tab's own window); a web page opens in the operator's browser; anything else (`file:`, `javascript:`, another
 * app's scheme) opens nowhere.
 */
export type OpenTarget = 'app' | 'browser' | 'nowhere';

export function openTarget(url: string, consoleOrigin: string): OpenTarget {
  let parsed: URL;
  try {
    parsed = new URL(url, consoleOrigin);
  } catch {
    return 'nowhere';
  }
  if (parsed.origin === consoleOrigin) return 'app';
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return 'browser';
  // `about:blank` is how a page opens a window it fills itself; the console's pages do not, so it stays shut.
  return 'nowhere';
}
