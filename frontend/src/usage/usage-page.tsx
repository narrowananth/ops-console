import { useNavigate } from 'react-router-dom';
import { AccountUsageView } from '../agents/account-usage-view';
import { useAddress } from '../lib/remember';
import { settingsTabPath } from '../settings/tabs';

/**
 * The Usage page, as t3code's `/usage`: what each Agent account spent, by day and account, for a range. Its account,
 * agent and range ride in the address.
 */
export function UsagePage() {
  const [address, setAddress] = useAddress('account', 'agent', 'range');
  const navigate = useNavigate();
  return (
    <div className="mx-auto w-full max-w-[1400px] self-start px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">
      <AccountUsageView
        account={address.account}
        agent={address.agent}
        range={address.range}
        onChange={(next) => setAddress(next, { replace: true })}
        onOpenAccounts={() => navigate(settingsTabPath('accounts'))}
      />
    </div>
  );
}
