import { Navigate, useLocation } from 'react-router-dom';

/** The old Agent runs address: the same view as a tab of Settings, its filters kept. */
export function OldAgentRunsAddress() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const view = params.get('view');
  params.set('tab', view === 'failures' ? 'failures' : view === 'insights' ? 'insights' : 'runs');
  if (view === 'insights') params.delete('view');
  return <Navigate to={`/settings?${params}`} replace />;
}

/** The old Accounts & Privacy address: Accounts, Usage or Privacy in Settings, with the account, range and section. */
export function OldAccountsAddress() {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  if (tab !== 'usage' && tab !== 'privacy') params.delete('tab');
  const query = params.toString();
  return <Navigate to={`/settings${query ? `?${query}` : ''}${hash}`} replace />;
}
