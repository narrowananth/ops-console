import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { desktopBridge, isPagePath, pageFromMessage } from '../lib/desktop';

/**
 * Shows the pages other windows ask this one for: a link clicked in a Session's own window, and in the desktop app an
 * `ops-console://` link or a menu item. Only a path of this console opens; anything else is ignored.
 */
export function useOpenRequests(): void {
  const navigate = useNavigate();
  const go = useRef(navigate);
  go.current = navigate;
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const page = pageFromMessage(event);
      if (page === null) return;
      go.current(page);
      window.focus();
    };
    window.addEventListener('message', onMessage);
    const stop = desktopBridge()?.onOpen((page) => {
      if (isPagePath(page)) go.current(page);
    });
    return () => {
      window.removeEventListener('message', onMessage);
      stop?.();
    };
  }, []);
}
