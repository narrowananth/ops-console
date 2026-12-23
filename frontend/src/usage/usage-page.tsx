import { USAGE_PERIOD_COMMANDS, UsageRange } from '@ops-console/shared';
import { useNavigate } from 'react-router-dom';
import { AccountUsageView, USAGE_KEY_RANGES, USAGE_VIEWS } from '../agents/account-usage-view';
import { useCommand } from '../keybindings/commands';
import { useAddress } from '../lib/remember';
import { settingsTabPath } from '../settings/tabs';

/**
 * The Usage page, as t3code's `/usage`: what each Agent account spent, by day and account, for a range, as cost,
 * tokens or limits. Its account, agent, range and view ride in the address. C, T and L pick the view, and the period
 * keys the range (docs/specs/app-and-install.md).
 */
export function UsagePage() {
  const [address, setAddress] = useAddress('account', 'agent', 'range', 'view');
  const navigate = useNavigate();
  const pickView = (view: string) => setAddress({ view: view === 'cost' ? null : view }, { replace: true });
  const pickRange = (range: UsageRange) =>
    setAddress({ range: range === UsageRange.Week ? null : range }, { replace: true });
  const [cost, tokens, limits] = USAGE_VIEWS;
  useCommand('usage.cost', () => pickView(cost.id));
  useCommand('usage.tokens', () => pickView(tokens.id));
  useCommand('usage.limits', () => pickView(limits.id));
  const [day, week, month, quarter] = USAGE_PERIOD_COMMANDS;
  useCommand(day, () => pickRange(USAGE_KEY_RANGES[0]));
  useCommand(week, () => pickRange(USAGE_KEY_RANGES[1]));
  useCommand(month, () => pickRange(USAGE_KEY_RANGES[2]));
  useCommand(quarter, () => pickRange(USAGE_KEY_RANGES[3]));
  return (
    <div className="mx-auto w-full max-w-[1400px] self-start px-8 py-6 max-[900px]:px-4 max-[900px]:py-4">
      <AccountUsageView
        account={address.account}
        agent={address.agent}
        range={address.range}
        view={address.view}
        onChange={(next) => setAddress(next, { replace: true })}
        onOpenAccounts={() => navigate(settingsTabPath('accounts'))}
      />
    </div>
  );
}
