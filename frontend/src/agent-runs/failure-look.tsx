import { CLIPROXY_ACCOUNT_ID, type ClaudeAccount, FailureClass } from '@ops-console/shared';
import { useState } from 'react';
import { resetText } from './run-ended';

/** How a Failure class reads, and in one line what it means. */
const CLASS: Record<FailureClass, { label: string; tone: string; tip: string }> = {
  [FailureClass.UsageLimit]: {
    label: 'Usage limit',
    tone: 'bg-warn/14 text-warn',
    tip: 'The Claude account used up its usage window.',
  },
  [FailureClass.SignedOut]: {
    label: 'Signed out',
    tone: 'bg-warn/14 text-warn',
    tip: 'The Claude sign-in stopped working.',
  },
  [FailureClass.ProviderError]: {
    label: 'Provider error',
    tone: 'bg-accent-100 text-accent-700',
    tip: "The model's API answered with an error: overloaded, a server error, or a request it refused.",
  },
  [FailureClass.TransportError]: {
    label: 'Transport error',
    tone: 'bg-accent-100 text-accent-700',
    tip: 'The connection broke: a reset, a timeout, or a host that did not resolve.',
  },
  [FailureClass.PermissionError]: {
    label: 'Permission error',
    tone: 'bg-accent-100 text-accent-700',
    tip: 'The account, the Keychain or the file system refused.',
  },
  [FailureClass.Sandbox]: {
    label: 'Sandbox',
    tone: 'bg-accent-100 text-accent-700',
    tip: 'The Run sandbox refused or could not start. Only runs from before the console dropped the sandbox.',
  },
  [FailureClass.ToolError]: {
    label: 'Tool error',
    tone: 'bg-accent-100 text-accent-700',
    tip: 'A tool call failed and the run ended on it.',
  },
  [FailureClass.Interrupted]: {
    label: 'Interrupted',
    tone: 'bg-neutral-200 text-neutral-700',
    tip: 'The console restarted while the run went.',
  },
  [FailureClass.Unknown]: {
    label: 'Unknown error',
    tone: 'bg-accent-100 text-accent-700',
    tip: 'The console has no more than the error text.',
  },
};

/** Failure classes grouped as the Failed tile and the Class filter name them. `errors` is every class that is not another group. */
const ERROR_CLASSES = [
  FailureClass.ProviderError,
  FailureClass.TransportError,
  FailureClass.PermissionError,
  FailureClass.Sandbox,
  FailureClass.ToolError,
  FailureClass.Unknown,
];

/** The choices of the Class filter, and the classes each one lets through. */
export const CLASS_FILTERS: { id: string; label: string; classes: FailureClass[] }[] = [
  { id: 'all', label: 'All classes', classes: [] },
  { id: FailureClass.UsageLimit, label: CLASS[FailureClass.UsageLimit].label, classes: [FailureClass.UsageLimit] },
  { id: FailureClass.SignedOut, label: CLASS[FailureClass.SignedOut].label, classes: [FailureClass.SignedOut] },
  { id: FailureClass.Interrupted, label: CLASS[FailureClass.Interrupted].label, classes: [FailureClass.Interrupted] },
  { id: 'errors', label: 'Any error', classes: ERROR_CLASSES },
  ...ERROR_CLASSES.map((one) => ({ id: one, label: CLASS[one].label, classes: [one] })),
];

/** The classes for a Class filter id as the address holds it; empty for all. */
export const classesOf = (id: string | null): FailureClass[] =>
  CLASS_FILTERS.find((one) => one.id === id)?.classes ?? [];

/** A Claude account as the lists name it: its email, CLIProxy, or why there is no name. */
export function accountLabel(id: string | null, accounts: Pick<ClaudeAccount, 'id' | 'label' | 'email'>[]): string {
  if (id === null) return 'Not attributed';
  if (id === CLIPROXY_ACCOUNT_ID) return 'CLIProxy';
  const account = accounts.find((one) => one.id === id);
  return account ? (account.email ?? account.label) : 'Removed account';
}

export function ClassBadge({ failureClass }: { failureClass: FailureClass }) {
  const look = CLASS[failureClass];
  return (
    <span title={look.tip} className={`flex-none rounded-full px-2 py-px font-mono text-[10.5px] ${look.tone}`}>
      {look.label}
    </span>
  );
}

const FIRST_LINE = 140;

/** The error's first line, and whether there is more to show. */
const lineOf = (message: string) => {
  const first = message.split('\n')[0] ?? '';
  return { first, more: message.length > first.length || first.length > FIRST_LINE };
};

/** An error's exact text: its first line, which opens to the whole of it. Kept redacted and at most 500 characters. */
export function ErrorText({ message }: { message: string | null }) {
  const [open, setOpen] = useState(false);
  const text = message?.trim() ? message : null;
  if (text === null) return <span className="min-w-0 flex-1 text-neutral-700">No error text kept.</span>;
  const { first, more } = lineOf(text);
  return (
    <>
      <span
        className={`min-w-0 flex-1 font-mono text-[11.5px] ${open ? 'break-words whitespace-pre-wrap' : 'truncate'}`}
        title={open ? undefined : text}
      >
        {open ? text : first}
      </span>
      {more && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex-none cursor-pointer border-0 bg-transparent p-0 text-[11px] text-neutral-700 hover:text-text"
        >
          {open ? 'Less' : 'Full error'}
        </button>
      )}
    </>
  );
}

/** Why a run or a subagent failed, up front: its class and its exact error, with what a Retry may do. */
export function ReasonLine({
  failureClass,
  message,
  retryable = null,
  resetsAt = null,
  testId = 'run-reason',
  className = '',
}: {
  failureClass: FailureClass;
  message: string | null;
  retryable?: boolean | null;
  resetsAt?: string | null;
  testId?: string;
  className?: string;
}) {
  const hint = [
    failureClass === FailureClass.UsageLimit && resetsAt ? resetText(resetsAt) : null,
    retryable === true ? 'Retry may work' : retryable === false ? 'Retry will not help until something changes' : null,
  ].filter(Boolean);
  return (
    <div data-testid={testId} className={`min-w-0 text-[12px] ${className}`}>
      <div className="flex items-start gap-2">
        <ClassBadge failureClass={failureClass} />
        <ErrorText message={message} />
      </div>
      {hint.length > 0 && <div className="mt-0.5 text-[11px] text-neutral-700">{hint.join(' · ')}</div>}
    </div>
  );
}
