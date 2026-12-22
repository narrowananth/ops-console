import {
  ISSUE_TRACKER_LABELS,
  ISSUE_TRACKER_SIGN_IN,
  type IssueTrackerAccount,
  IssueTrackerKind,
  TOKEN_TRACKERS,
} from '@ops-console/shared';
import { type FormEvent, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import {
  useDeleteIssueTrackerAccount,
  useIssueTrackerAccounts,
  useSaveIssueTrackerAccount,
} from '../lib/issue-queries';
import { useAddress } from '../lib/remember';

const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

/** What the account of each token tracker is, as the form asks for it. */
const ACCOUNT: Partial<Record<IssueTrackerKind, { label: string; placeholder: string }>> = {
  [IssueTrackerKind.Jira]: { label: 'Site', placeholder: 'example.atlassian.net' },
  [IssueTrackerKind.Linear]: { label: 'Workspace', placeholder: 'the name after linear.app/' },
  [IssueTrackerKind.Shortcut]: { label: 'Workspace', placeholder: 'the name after app.shortcut.com/' },
  [IssueTrackerKind.AzureBoards]: { label: 'Organization', placeholder: 'the name after dev.azure.com/' },
  [IssueTrackerKind.Forgejo]: { label: 'Host', placeholder: 'codeberg.example.com' },
};

const isTokenTracker = (kind: string | null): kind is IssueTrackerKind =>
  kind !== null && TOKEN_TRACKERS.includes(kind as IssueTrackerKind);

/** Add or replace a tracker account's token; the Issues page's link fills the tracker and account. */
function SignInForm() {
  const [address] = useAddress('kind', 'account');
  const save = useSaveIssueTrackerAccount();
  const [kind, setKind] = useState<IssueTrackerKind>(
    isTokenTracker(address.kind) ? address.kind : IssueTrackerKind.Jira,
  );
  const [account, setAccount] = useState(address.account ?? '');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const asks = ACCOUNT[kind] ?? { label: 'Account', placeholder: '' };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      {
        kind,
        account: account.trim(),
        token: token.trim(),
        ...(kind === IssueTrackerKind.Jira ? { email: email.trim() === '' ? null : email.trim() } : {}),
      },
      {
        onSuccess: (kept) => {
          setToken('');
          setSaved(`${ISSUE_TRACKER_LABELS[kept.kind]} at ${kept.account} is signed in.`);
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      aria-label="Sign in to a tracker"
      className="flex flex-col gap-3 rounded-lg border border-line bg-card px-5 py-4"
    >
      <Dropdown
        label="Tracker"
        value={kind}
        options={TOKEN_TRACKERS.map((one) => ({ value: one, label: ISSUE_TRACKER_LABELS[one] }))}
        onChange={(next) => {
          setKind(next);
          setSaved(null);
        }}
        className="max-w-xs"
      />
      <p className="m-0 text-xs text-neutral-700">{ISSUE_TRACKER_SIGN_IN[kind]}</p>
      <label className="flex flex-col gap-1 text-xs text-neutral-700">
        {asks.label}
        <input
          aria-label={asks.label}
          value={account}
          required
          placeholder={asks.placeholder}
          onChange={(event) => setAccount(event.target.value)}
          className={`${FIELD} font-mono`}
        />
      </label>
      {kind === IssueTrackerKind.Jira && (
        <label className="flex flex-col gap-1 text-xs text-neutral-700">
          Atlassian email (Jira Cloud; leave empty for a Data Center token)
          <input
            aria-label="Atlassian email"
            type="email"
            value={email}
            placeholder="you@example.com"
            onChange={(event) => setEmail(event.target.value)}
            className={FIELD}
          />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs text-neutral-700">
        Token
        <input
          aria-label="Token"
          type="password"
          autoComplete="off"
          value={token}
          required
          minLength={8}
          onChange={(event) => setToken(event.target.value)}
          className={`${FIELD} font-mono`}
        />
        <span className="text-neutral-600">Kept in the Keychain. The console never shows it again.</span>
      </label>
      {save.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Could not save: {save.error.message}
        </p>
      )}
      {saved && (
        <p role="status" className="m-0 text-xs text-ok">
          {saved}
        </p>
      )}
      <div className="flex justify-end">
        <Button
          type="submit"
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={save.isPending || account.trim() === '' || token.trim().length < 8}
        >
          {save.isPending && <Spinner />}
          Save sign-in
        </Button>
      </div>
    </form>
  );
}

/** Settings › Issue trackers: the tracker sign-ins the Issues page uses, each a token in the Keychain. */
export function IssueTrackersPane() {
  const accounts = useIssueTrackerAccounts();
  const remove = useDeleteIssueTrackerAccount();
  const [removing, setRemoving] = useState<IssueTrackerAccount | null>(null);
  const kept = accounts.data ?? [];
  return (
    <div>
      <Section
        title="Signed in"
        sub="GitHub and GitLab issues go through the gh and glab sign-ins in Integrations. Jira and Shortcut also work through their Connectors when no token is kept here."
      >
        {accounts.isError ? (
          <p role="alert" className="m-0 px-1 text-xs text-accent-700">
            Could not read the tracker sign-ins: {accounts.error.message}
          </p>
        ) : kept.length === 0 ? (
          <p className="m-0 px-1 text-xs text-neutral-600">
            {accounts.isPending ? 'Reading…' : 'No tracker token kept.'}
          </p>
        ) : (
          <ul aria-label="Tracker sign-ins" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {kept.map((one) => (
              <li
                key={`${one.kind}:${one.account}`}
                className="flex items-center gap-3 rounded-lg border border-line bg-card px-4 py-2.5 text-[13px]"
              >
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{ISSUE_TRACKER_LABELS[one.kind]}</span>{' '}
                  <span className="font-mono text-neutral-700">{one.account}</span>
                  {one.email && <span className="block text-xs text-neutral-600">{one.email}</span>}
                </span>
                <span className="font-mono text-xs text-neutral-600" title="The token stays in the Keychain">
                  ••••••••
                </span>
                <Button
                  className="px-2.5 py-1 text-xs"
                  aria-label={`Remove ${ISSUE_TRACKER_LABELS[one.kind]} ${one.account}`}
                  onClick={() => setRemoving(one)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Add a sign-in" sub="A token for a tracker account, or a new one for an account already listed.">
        <SignInForm />
      </Section>
      {removing && (
        <ConfirmDialog
          title={`Remove ${ISSUE_TRACKER_LABELS[removing.kind]} ${removing.account}?`}
          action="Remove"
          pending={remove.isPending}
          error={remove.error?.message ?? null}
          onConfirm={() => remove.mutate(removing, { onSuccess: () => setRemoving(null) })}
          onCancel={() => setRemoving(null)}
        >
          The token is deleted from the Keychain. The Issues page cannot read this tracker until you sign in again.
        </ConfirmDialog>
      )}
    </div>
  );
}
