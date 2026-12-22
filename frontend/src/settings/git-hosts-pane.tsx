import {
  ACCOUNT_HOSTS,
  GitHost,
  type GitHostAccount,
  HostAccountStatus,
  HostAuth,
  type HostSignIn,
  PUBLIC_SERVER,
  type Repo,
} from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import {
  useAddGitHostAccount,
  useCheckGitHostAccount,
  useGitHostAccounts,
  useRemoveGitHostAccount,
  useReplaceGitHostToken,
  useSetRepoHostAccount,
  useSignInGitHostAccount,
} from '../lib/pr-host-queries';
import { useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import { RuleRow } from './cleanup-rules';

const INPUT =
  'w-60 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

const SMALL = 'px-3 py-1.25 text-xs';

const HOST_LABEL: Record<GitHost, string> = {
  [GitHost.Github]: 'GitHub',
  [GitHost.Gitlab]: 'GitLab',
  [GitHost.Bitbucket]: 'Bitbucket',
  [GitHost.AzureDevops]: 'Azure DevOps',
  [GitHost.Forgejo]: 'Forgejo',
  [GitHost.Local]: 'Local',
};

/** The CLI each host signs in with. */
const HOST_CLI: Partial<Record<GitHost, string>> = {
  [GitHost.Github]: 'gh',
  [GitHost.Gitlab]: 'glab',
  [GitHost.AzureDevops]: 'az',
  [GitHost.Bitbucket]: 'bkt',
};

/** The default sign-in a Repo with no account uses. */
const CLI_DEFAULT = 'cli';

const serverOf = (repo: Repo) => repo.host_server ?? PUBLIC_SERVER[repo.host] ?? '';

/**
 * Settings › Git hosts: the accounts pull requests are read and written with, a pasted token or the host CLI's browser
 * sign-in, and which one each Repo uses. A Repo with none uses the host CLI's own sign-in.
 */
export function GitHostsPane() {
  const accounts = useGitHostAccounts();
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <Section
        title="Accounts"
        sub="Pull requests are read and written with the host CLI's sign-in (gh, glab, az, bkt) unless a Repo picks an account here. A pasted token is checked with the server, then kept in the Keychain and never shown again."
        aside={
          !adding && (
            <Button className={SMALL} onClick={() => setAdding(true)}>
              Add account
            </Button>
          )
        }
      >
        {adding && <AddAccount onDone={() => setAdding(false)} />}
        {accounts.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-warn">
            Could not read the accounts: {accounts.error.message}
          </p>
        )}
        {accounts.isPending && <p className="m-0 px-5 py-4 text-xs text-neutral-700">Loading…</p>}
        {accounts.data?.length === 0 && !adding && (
          <div className="px-5 py-4">
            <Empty>No accounts yet. Every Repo uses its host CLI's sign-in.</Empty>
          </div>
        )}
        {accounts.data && accounts.data.length > 0 && (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {accounts.data.map((account) => (
              <AccountRow key={account.id} account={account} />
            ))}
          </ul>
        )}
      </Section>
      <RepoAccounts accounts={accounts.data ?? []} />
    </div>
  );
}

/** The form that adds an account: the host, its server, and a token or the CLI's sign-in. */
function AddAccount({ onDone }: { onDone: () => void }) {
  const add = useAddGitHostAccount();
  const [host, setHost] = useState<(typeof ACCOUNT_HOSTS)[number]>(GitHost.Github);
  const [server, setServer] = useState(PUBLIC_SERVER[GitHost.Github] ?? '');
  const [auth, setAuth] = useState<HostAuth>(HostAuth.Token);
  const [token, setToken] = useState('');
  const [prompt, setPrompt] = useState<HostSignIn | null>(null);
  const noCli = host === GitHost.Forgejo;
  const pickHost = (next: (typeof ACCOUNT_HOSTS)[number]) => {
    setHost(next);
    setServer(PUBLIC_SERVER[next] ?? '');
    if (next === GitHost.Forgejo) setAuth(HostAuth.Token);
  };
  const ready = server.trim() !== '' && (auth === HostAuth.Cli || token.trim().length >= 8);
  const submit = () =>
    add.mutate(
      { host, server: server.trim(), auth, ...(auth === HostAuth.Token ? { token: token.trim() } : {}) },
      {
        onSuccess: (signIn) => {
          setToken('');
          if (signIn.code !== null || signIn.url !== null) setPrompt(signIn);
          else onDone();
        },
      },
    );
  if (prompt) return <SignInPrompt signIn={prompt} onDone={onDone} />;
  return (
    <form
      aria-label="Add a Git host account"
      className="flex flex-col gap-3 border-b border-line px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) submit();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Dropdown
          label="Host"
          className="min-w-40"
          value={host}
          onChange={pickHost}
          options={ACCOUNT_HOSTS.map((one) => ({ value: one, label: HOST_LABEL[one] }))}
        />
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Server
          <input
            value={server}
            onChange={(event) => setServer(event.target.value)}
            placeholder="git.example.com"
            autoComplete="off"
            spellCheck={false}
            className={INPUT}
          />
        </label>
        <Segmented
          label="Sign in with"
          value={auth}
          onChange={setAuth}
          options={[
            { value: HostAuth.Token, label: 'Token' },
            {
              value: HostAuth.Cli,
              label: `${HOST_CLI[host] ?? 'CLI'} sign-in`,
              disabled: noCli,
              title: noCli ? 'Forgejo has no CLI sign-in; paste a token' : 'Signs the host CLI in through your browser',
            },
          ]}
        />
      </div>
      {auth === HostAuth.Token && (
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Personal access token
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Paste it here"
            className={INPUT}
          />
        </label>
      )}
      {add.isError && (
        <p role="alert" className="m-0 text-xs text-warn">
          {add.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" className={SMALL} disabled={!ready || add.isPending}>
          {add.isPending ? (auth === HostAuth.Token ? 'Checking…' : 'Starting…') : 'Add'}
        </Button>
        <Button className={SMALL} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The page and one-time code a CLI sign-in printed, for the operator to finish in the browser. */
function SignInPrompt({ signIn, onDone }: { signIn: HostSignIn; onDone: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-2 border-b border-line px-5 py-4 text-xs">
      <p className="m-0">
        Finish signing in to {signIn.account.server} in your browser
        {signIn.url && (
          <>
            {' '}
            at{' '}
            <a href={signIn.url} target="_blank" rel="noreferrer">
              {signIn.url}
            </a>
          </>
        )}
        {signIn.code && (
          <>
            {' '}
            with the code <code className="font-semibold">{signIn.code}</code>
          </>
        )}
        . The account turns ready once the CLI says who you are.
      </p>
      <div>
        <Button className={SMALL} onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

const STATUS_TEXT: Record<HostAccountStatus, string> = {
  [HostAccountStatus.Ok]: 'Ready',
  [HostAccountStatus.SigningIn]: 'Signing in…',
  [HostAccountStatus.Failed]: 'Failed',
};

/** One account: who it is, how it signs in, which Repos use it, and its Check, sign-in or token, and Remove. */
function AccountRow({ account }: { account: GitHostAccount }) {
  const check = useCheckGitHostAccount();
  const signIn = useSignInGitHostAccount();
  const replace = useReplaceGitHostToken();
  const remove = useRemoveGitHostAccount();
  const [token, setToken] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const name = `${HOST_LABEL[account.host]} ${account.server}`;
  const how = account.auth === HostAuth.Token ? 'token' : `${HOST_CLI[account.host] ?? 'CLI'} sign-in`;
  const used =
    account.repo_count === 0 ? 'no Repos' : `${account.repo_count} Repo${account.repo_count === 1 ? '' : 's'}`;
  const failed = [check, signIn, replace, remove].find((one) => one.isError)?.error;
  const prompt = signIn.data && signIn.data.account.status === HostAccountStatus.SigningIn ? signIn.data : null;
  return (
    <li aria-label={`${name} account`}>
      <RuleRow
        title={`${name} · ${account.login ?? 'not signed in yet'}`}
        text={
          <>
            {how} · used by {used} ·{' '}
            <span className={account.status === HostAccountStatus.Failed ? 'text-warn' : ''}>
              {STATUS_TEXT[account.status]}
            </span>
            {account.error && <> · {account.error}</>}
          </>
        }
      >
        <div className="flex flex-wrap gap-2">
          <Button className={SMALL} disabled={check.isPending} onClick={() => check.mutate(account.id)}>
            {check.isPending ? 'Checking…' : 'Check'}
          </Button>
          {account.auth === HostAuth.Cli ? (
            <Button className={SMALL} disabled={signIn.isPending} onClick={() => signIn.mutate(account.id)}>
              Sign in again
            </Button>
          ) : (
            <Button className={SMALL} onClick={() => setToken(token === null ? '' : null)}>
              Replace token
            </Button>
          )}
          <Button className={SMALL} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        </div>
      </RuleRow>
      {token !== null && (
        <form
          className="flex flex-wrap items-center gap-2 px-5 pb-4"
          onSubmit={(event) => {
            event.preventDefault();
            replace.mutate({ id: account.id, token: token.trim() }, { onSuccess: () => setToken(null) });
          }}
        >
          <input
            aria-label={`New token for ${name}`}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className={INPUT}
          />
          <Button
            type="submit"
            variant="primary"
            className={SMALL}
            disabled={token.trim().length < 8 || replace.isPending}
          >
            {replace.isPending ? 'Checking…' : 'Save token'}
          </Button>
        </form>
      )}
      {prompt && (prompt.url || prompt.code) && (
        <p role="status" className="m-0 px-5 pb-3 text-xs">
          Finish in your browser
          {prompt.url && (
            <>
              {' '}
              at{' '}
              <a href={prompt.url} target="_blank" rel="noreferrer">
                {prompt.url}
              </a>
            </>
          )}
          {prompt.code && (
            <>
              {' '}
              with the code <code className="font-semibold">{prompt.code}</code>
            </>
          )}
          .
        </p>
      )}
      {failed && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-warn">
          {failed.message}
        </p>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${name}?`}
          action="Remove"
          pending={remove.isPending}
          error={remove.isError ? remove.error.message : null}
          onConfirm={() => remove.mutate(account.id, { onSuccess: () => setRemoving(false) })}
          onCancel={() => setRemoving(false)}
        >
          {account.auth === HostAuth.Token ? 'Its token leaves the Keychain. ' : ''}
          {account.repo_count > 0 ? "The Repos that use it go back to the host CLI's sign-in." : ''}
        </ConfirmDialog>
      )}
    </li>
  );
}

/** Each Repo on a host with accounts: the host CLI's sign-in, or one of the accounts on its host and server. */
function RepoAccounts({ accounts }: { accounts: GitHostAccount[] }) {
  const repos = useRepos();
  const set = useSetRepoHostAccount();
  const hosted = ascending(
    (repos.data?.data ?? []).filter((repo) => (ACCOUNT_HOSTS as readonly GitHost[]).includes(repo.host)),
    (repo) => repo.name,
  );
  return (
    <Section title="Repos" sub="Which account each Repo's pull requests are read and written with.">
      {repos.isError && (
        <p role="alert" className="m-0 px-5 py-3 text-xs text-warn">
          Could not read the Repos: {repos.error.message}
        </p>
      )}
      {repos.data && hosted.length === 0 && (
        <div className="px-5 py-4">
          <Empty>No Repos on GitHub, GitLab, Azure DevOps or Forgejo yet.</Empty>
        </div>
      )}
      {set.isError && (
        <p role="alert" className="m-0 px-5 py-2 text-xs text-warn">
          Could not save: {set.error.message}
        </p>
      )}
      {hosted.length > 0 && (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {hosted.map((repo) => {
            const server = serverOf(repo);
            const mine = accounts.filter((one) => one.host === repo.host && one.server === server);
            return (
              <li key={repo.id}>
                <RuleRow title={repo.name} text={`${HOST_LABEL[repo.host]} · ${server}`}>
                  <Dropdown
                    label={`Account for ${repo.name}`}
                    className="min-w-48"
                    value={repo.host_account_id ?? CLI_DEFAULT}
                    disabled={set.isPending}
                    onChange={(next) => set.mutate({ id: repo.id, account: next === CLI_DEFAULT ? null : next })}
                    options={[
                      {
                        value: CLI_DEFAULT,
                        label: `${HOST_CLI[repo.host] ?? 'CLI'} sign-in`,
                        description: "The host CLI's own sign-in on this machine",
                      },
                      ...mine.map((one) => ({
                        value: one.id,
                        label: one.login ?? one.server,
                        description:
                          one.status !== HostAccountStatus.Ok
                            ? 'Not ready: check it or sign in again above'
                            : one.auth === HostAuth.Token
                              ? 'Pasted token'
                              : 'CLI sign-in',
                        disabled: one.status !== HostAccountStatus.Ok,
                      })),
                    ]}
                  />
                </RuleRow>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
