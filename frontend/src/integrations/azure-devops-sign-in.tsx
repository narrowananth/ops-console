import { AZURE_DEVOPS_AUTHS, type AzureDevOpsAuth, azureDevOpsOrganization, HealthStatus } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Segmented } from '../components/ui/segmented';
import { ChoiceCard, type ConnectPane } from './sign-in-step';

const AUTH_LABELS: Record<AzureDevOpsAuth, string> = {
  interactive: 'Microsoft sign-in',
  pat: 'Personal access token',
};

const TOKEN_DOCS =
  'https://learn.microsoft.com/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate';

const field = 'w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

/**
 * Azure DevOps's one step: the organization, and the sign-in Microsoft's server uses, its own browser sign-in on the
 * first call or a personal access token. The token goes to the Keychain and the field empties; Reconnect with it empty
 * keeps the one held.
 */
export function AzureDevOpsStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const savedOrganization = typeof connector.config.organization === 'string' ? connector.config.organization : '';
  const savedAuth = AZURE_DEVOPS_AUTHS.find((value) => value === connector.config.auth) ?? 'interactive';
  const [organization, setOrganization] = useState(savedOrganization);
  const [auth, setAuth] = useState<AzureDevOpsAuth>(savedAuth);
  const [token, setToken] = useState('');
  const waiting = connector.sign_in !== null;
  const connected = connector.status !== HealthStatus.Off;
  // The console holds a token only while connected on the token route.
  const holdsToken = connected && savedAuth === 'pat';
  const ready = organization.trim() !== '' && (auth === 'interactive' || token.trim() !== '' || holdsToken);
  const name = azureDevOpsOrganization(organization);
  const tokenPage = name ? `https://dev.azure.com/${name}/_usersSettings/tokens` : TOKEN_DOCS;
  return (
    <ChoiceCard label="Azure DevOps sign-in">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Organization</span>
        <input
          spellCheck={false}
          autoComplete="off"
          value={organization}
          placeholder="example-org"
          disabled={waiting}
          onChange={(event) => setOrganization(event.target.value)}
          className={field}
        />
        <span className="text-neutral-700">The name in dev.azure.com/&lt;name&gt;, or that address pasted.</span>
      </label>
      <Segmented
        label="Sign-in"
        value={auth}
        onChange={setAuth}
        options={AZURE_DEVOPS_AUTHS.map((value) => ({ value, label: AUTH_LABELS[value], disabled: waiting }))}
      />
      {auth === 'interactive' ? (
        <>
          <p className="m-0 text-xs text-neutral-700">
            The first time a Session calls Azure DevOps, Microsoft's sign-in opens in your browser. Sign in with an
            account that can open this organization.
          </p>
          {holdsToken && (
            <p className="m-0 text-xs text-accent-700">
              Reconnect deletes the token the console holds and opens Microsoft's sign-in on the first call.
            </p>
          )}
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-semibold">Personal access token</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              disabled={waiting}
              onChange={(event) => setToken(event.target.value)}
              className={field}
            />
          </label>
          <p className="m-0 text-xs text-neutral-700">
            For organizations backed by Microsoft accounts, or to skip the browser. Give it the scopes Sessions need:
            Code, Work Items, Build, Wiki, Test Management; read or read and write.
          </p>
          <p className="m-0 text-xs text-neutral-700">
            <a href={tokenPage} target="_blank" rel="noreferrer" className="underline">
              Create one in User settings › Personal access tokens
            </a>
            . The console keeps it in the macOS Keychain and never shows it again.
            {holdsToken && ' Reconnect uses the token it holds; paste a new token to replace it.'}
          </p>
        </>
      )}
      {connector.status_detail && !waiting && (
        <div role="alert" className="text-xs text-accent-700">
          {connector.status_detail}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant={connected ? 'secondary' : 'primary'}
          disabled={pending || waiting || !ready}
          onClick={() => {
            const sent = name ?? organization.trim();
            const pat = auth === 'pat' ? token.trim() : '';
            onConnect(pat === '' ? { organization: sent, auth } : { organization: sent, auth, pat });
            setOrganization(sent);
            // The token is gone from the page once sent; a refused one is typed again.
            setToken('');
          }}
        >
          {waiting ? 'Waiting…' : connected ? 'Reconnect' : 'Connect'}
        </Button>
        {waiting && (
          <Button title="Stop waiting for this connection" disabled={cancelling} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </ChoiceCard>
  );
}
