import { Navigate, useLocation } from 'react-router-dom';

/** The old Agent runs address: the same view on the Activity page, its filters kept. */
export function OldAgentRunsAddress() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (params.get('view') === 'insights') {
    params.delete('view');
    params.set('tab', 'insights');
  }
  const query = params.toString();
  return <Navigate to={`/activity${query ? `?${query}` : ''}`} replace />;
}

/**
 * The old Accounts & Privacy address: Settings › Accounts, the Usage page, or Settings › Storage & privacy, with the
 * account, range and section.
 */
export function OldAccountsAddress() {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  params.delete('tab');
  const rest = params.toString();
  if (tab === 'usage') return <Navigate to={`/usage${rest ? `?${rest}` : ''}${hash}`} replace />;
  params.set('tab', tab === 'privacy' ? 'storage' : 'accounts');
  return <Navigate to={`/settings?${params}${hash}`} replace />;
}
