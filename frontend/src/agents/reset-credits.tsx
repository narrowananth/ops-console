import { type ClaudeAccount, type ResetCreditOption, ResetCreditOutcome } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useClaimResetCredit } from '../lib/queries';

const OUTCOME: Record<ResetCreditOutcome, string> = {
  [ResetCreditOutcome.Reset]: 'Reset claimed: the limits are refilled.',
  [ResetCreditOutcome.NothingToReset]: 'Nothing to reset: the account is not limited. The credit is kept.',
  [ResetCreditOutcome.AlreadyUsed]: 'That reset was used already.',
  [ResetCreditOutcome.NoCredit]: 'This account has no reset to claim.',
};

/** A Claude account's reset credits: one button per kind, each asking before it claims. */
export function ResetCredits({ account }: { account: ClaudeAccount }) {
  const claim = useClaimResetCredit();
  const [asking, setAsking] = useState<ResetCreditOption | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (account.reset_credits.length === 0 && said === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-700">
      {account.reset_credits.length > 0 && <span>Reset credits:</span>}
      {account.reset_credits.map((option) => (
        <Button
          key={option.credit_id}
          className="px-2.5 py-1 text-xs"
          title={`${option.description}${option.expires_at ? ` Ends ${new Date(option.expires_at).toLocaleDateString()}.` : ''}`}
          disabled={claim.isPending}
          onClick={() => {
            claim.reset();
            setAsking(option);
          }}
        >
          {option.label} · {option.available} left
        </Button>
      ))}
      {said && <span role="status">{said}</span>}
      {asking && (
        <ConfirmDialog
          title={`Claim a ${asking.label.toLowerCase()}?`}
          action="Claim"
          pending={claim.isPending}
          error={claim.isError ? claim.error.message : null}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            claim.mutate(
              { id: account.id, creditId: asking.credit_id },
              {
                onSuccess: ({ data }) => {
                  setSaid(OUTCOME[data.outcome]);
                  setAsking(null);
                },
              },
            )
          }
        >
          {asking.description} It uses one of the {asking.available} left on {account.label}.
        </ConfirmDialog>
      )}
    </div>
  );
}
