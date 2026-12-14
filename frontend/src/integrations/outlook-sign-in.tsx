import { MICROSOFT_ACCOUNTS, type MicrosoftAccount } from '@ops-console/shared';
import { useState } from 'react';
import { Segmented } from '../components/ui/segmented';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

const ACCOUNT_LABELS: Record<MicrosoftAccount, string> = {
  work: 'Work or school',
  personal: 'Personal',
};

const ACCOUNT_HINTS: Record<MicrosoftAccount, string> = {
  work: "An account your organization gives you, on Microsoft 365. Microsoft's page says the code expired if you sign in with a personal account here.",
  personal:
    'A Microsoft account of your own: outlook.com, hotmail.com, live.com, or one made on another address such as Gmail.',
};

/**
 * Outlook's one step: the kind of Microsoft account, then the device code sign-in. A work or school account runs the
 * server in org mode, which Microsoft refuses for a personal account.
 */
export function OutlookStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const saved = MICROSOFT_ACCOUNTS.find((value) => value === connector.config.account) ?? 'work';
  const [account, setAccount] = useState<MicrosoftAccount>(saved);
  const waiting = connector.sign_in !== null;
  return (
    <>
      <ChoiceCard label="Microsoft account">
        <Segmented
          label="Account"
          value={account}
          onChange={setAccount}
          options={MICROSOFT_ACCOUNTS.map((value) => ({ value, label: ACCOUNT_LABELS[value], disabled: waiting }))}
        />
        <p className="m-0 text-xs text-neutral-700">{ACCOUNT_HINTS[account]}</p>
      </ChoiceCard>
      <SignInStep
        connector={connector}
        pending={pending}
        cancelling={cancelling}
        onConnect={() => onConnect({ microsoft_account: account })}
        onCancel={onCancel}
      />
    </>
  );
}
