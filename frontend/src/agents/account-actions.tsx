import type { ClaudeAccount } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { useCheckAllAccounts, useReadUsage } from '../lib/queries';
import { ago } from './usage-bar';

/** The icon buttons of an account: Use, Refresh, Remove. */
export const ICON_BUTTON = 'size-7 text-neutral-700 hover:text-text';

export function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      {children}
    </svg>
  );
}

export function RefreshIcon() {
  return (
    <Icon>
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
      <path d="M21 3v5h-5" />
    </Icon>
  );
}

export function UseIcon() {
  return (
    <Icon>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </Icon>
  );
}

/** Reads every signed-in account's usage from Anthropic, then says when. */
export function RefreshAll() {
  const read = useReadUsage();
  const readAt = read.data?.data.read_at;
  return (
    <div className="flex items-center gap-2">
      {read.isError ? (
        <span role="alert" className="text-xs text-accent-700">
          {read.error.message}
        </span>
      ) : (
        readAt &&
        !read.isPending && (
          <span role="status" className="text-xs text-neutral-700">
            Read {ago(readAt)}
          </span>
        )
      )}
      <Button
        disabled={read.isPending}
        title="Read every signed-in account's usage from Anthropic now"
        onClick={() => read.mutate(undefined)}
      >
        {read.isPending ? <Spinner /> : <RefreshIcon />}
        Refresh all
      </Button>
    </div>
  );
}

/**
 * Check all: checks every signed-in account's sign-in with its provider, then says when the last check was, from the
 * newest `last_checked_at` among them.
 */
export function CheckAll({ list }: { list: ClaudeAccount[] }) {
  const check = useCheckAllAccounts();
  const last = list
    .flatMap((account) => (account.signed_in && account.last_checked_at ? [account.last_checked_at] : []))
    .sort()
    .at(-1);
  return (
    <div className="flex items-center gap-2">
      {check.isError ? (
        <span role="alert" className="text-xs text-accent-700">
          {check.error.message}
        </span>
      ) : (
        last &&
        !check.isPending && (
          <span role="status" className="text-xs text-neutral-700">
            Last checked {ago(last)}
          </span>
        )
      )}
      <Button
        disabled={check.isPending}
        title="Check every signed-in account's sign-in with its provider now"
        onClick={() => check.mutate()}
      >
        {check.isPending ? <Spinner /> : <RefreshIcon />}
        Check all
      </Button>
    </div>
  );
}
