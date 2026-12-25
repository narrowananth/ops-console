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

/**
 * A console page's path, query and nothing else: the token never rides along. Null for a page the app wrote itself, such
 * as the recovery page, whose `data:` address names no page of the console.
 */
export function pagePath(url: string): string | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  return parsed?.protocol === 'http:' || parsed?.protocol === 'https:' ? `${parsed.pathname}${parsed.search}` : null;
}
