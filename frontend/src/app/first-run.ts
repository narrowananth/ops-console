import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useWelcomeState } from '../lib/welcome-queries';

/**
 * A fresh console (no Repo, no Session, Welcome never finished) opens on Welcome once per page load. A console in use
 * that never saw Welcome is left where it is.
 */
export function useFirstRun(): void {
  const state = useWelcomeState();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || !state.data) return;
    sent.current = true;
    if (state.data.completed_at === null && state.data.fresh && pathname !== '/welcome') {
      navigate('/welcome', { replace: true });
    }
  }, [state.data, pathname, navigate]);
}
