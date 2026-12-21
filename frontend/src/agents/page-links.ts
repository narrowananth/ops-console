import { useNavigate } from 'react-router-dom';
import { useBrowserPanel } from '../browser/browser-links';
import { isLoopbackUrl } from '../browser/loopback';

/** A Session page of this console, as the router takes it; null for any other address. */
export function consoleSessionPath(url: string, origin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== origin || parsed.pathname !== '/sessions' || !parsed.searchParams.get('session')) return null;
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Opens a link a published page or an MCP App asked for, as links in the conversation open (t3code opens a thread link
 * in the app): a Session of this console on its page, a page on this Mac in the Session's Browser panel when it has
 * one, anything else in a new tab of the operator's browser with no referrer. http and https only; the caller checked.
 */
export function usePageLinkOpener(): (url: string) => void {
  const navigate = useNavigate();
  const panel = useBrowserPanel();
  return (url) => {
    const session = consoleSessionPath(url, window.location.origin);
    if (session !== null) {
      navigate(session);
      return;
    }
    if (panel && isLoopbackUrl(url)) {
      panel.open(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };
}
