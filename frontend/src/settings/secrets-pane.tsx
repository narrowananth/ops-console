import { isSecretReference, Scope, type SecretProvider } from '@ops-console/shared';
import { useId, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { useScopes } from '../lib/remote-queries';
import { useCheckSecret, useSaveOnePasswordAccount, useSecrets } from '../lib/secrets-queries';

const SMALL = 'px-3 py-1.25 text-xs';
const INPUT =
  'min-w-0 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400 read-only:text-neutral-700';

/** Where a Keychain item's key says it belongs. */
function itemName(key: string): string {
  const [kind = '', ...rest] = key.split(':');
  const name = rest.join(':');
  if (kind === 'mcp') return `MCP server ${name}`;
  if (kind === 'connection') return `Connection ${name}`;
  return key;
}

function ProviderSection({ provider, canChange }: { provider: SecretProvider; canChange: boolean }) {
  const id = useId();
  const save = useSaveOnePasswordAccount();
  const [account, setAccount] = useState<string | null>(null);
  const value = account ?? provider.account;
  return (
    <Section
      title={provider.label}
      sub={
        <>
          Paste a reference such as <code>{provider.prefix}vault/item/field</code> wherever the console asks for a
          secret: a Connection's password, an MCP server's variable. The Keychain keeps the reference; the console asks{' '}
          {provider.label} for the secret each time it is used, keeps it in memory for five minutes, and masks it
          everywhere.
        </>
      }
    >
      <div className="divide-y divide-line">
        <div className="flex flex-wrap items-center gap-4 px-5 py-4" data-testid="onepassword-status">
          <div className="min-w-0 flex-1">
            <div className="font-semibold">
              {provider.version === null
                ? 'Not installed'
                : provider.signed_in_as
                  ? `Signed in as ${provider.signed_in_as}`
                  : 'Not signed in'}
            </div>
            <div className="text-xs text-neutral-700">
              {provider.version !== null && `op ${provider.version}. `}
              {provider.problem ??
                'References resolve through the 1Password app, which may ask for Touch ID or your password.'}
              {provider.version === null && (
                <>
                  {' '}
                  Install it from{' '}
                  <a
                    className="text-accent-700 underline"
                    href="https://developer.1password.com/docs/cli/get-started/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    1Password's CLI guide
                  </a>
                  ; the console finds it on your PATH without a restart.
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2 px-5 py-4">
          <div className="flex items-center gap-3">
            <label htmlFor={id} className="w-20 flex-none font-semibold">
              Account
            </label>
            <input
              id={id}
              className={INPUT}
              value={value}
              readOnly={!canChange}
              placeholder="1Password's default account"
              onChange={(event) => setAccount(event.target.value)}
            />
            {save.isPending && <Spinner />}
            <Button
              variant="primary"
              className={SMALL}
              disabled={!canChange || save.isPending || value.trim() === provider.account}
              onClick={() => save.mutate(value.trim(), { onSuccess: () => setAccount(null) })}
            >
              Save
            </Button>
          </div>
          <p className="m-0 text-xs text-neutral-700">
            {save.isError
              ? `Not saved: ${save.error.message}`
              : 'The sign-in address, email or account id op reads from when you have more than one account.'}
          </p>
        </div>
      </div>
    </Section>
  );
}

function CheckSection({ canChange }: { canChange: boolean }) {
  const id = useId();
  const check = useCheckSecret();
  const [reference, setReference] = useState('');
  const valid = isSecretReference(reference);
  return (
    <Section
      title="Check a reference"
      sub="Reads it now and says whether it resolved. The secret itself stays on this machine."
    >
      <div className="flex flex-col gap-2 px-5 py-4">
        <div className="flex items-center gap-3">
          <label htmlFor={id} className="w-20 flex-none font-semibold">
            Reference
          </label>
          <input
            id={id}
            className={INPUT}
            value={reference}
            placeholder="op://vault/item/field"
            onChange={(event) => {
              setReference(event.target.value);
              check.reset();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && valid && canChange) check.mutate(reference.trim());
            }}
          />
          {check.isPending && <Spinner />}
          <Button
            className={SMALL}
            disabled={!canChange || !valid || check.isPending}
            onClick={() => check.mutate(reference.trim())}
          >
            Check
          </Button>
        </div>
        <p
          role="status"
          className={`m-0 text-xs ${check.data && !check.data.ok ? 'text-accent-700' : 'text-neutral-700'}`}
        >
          {check.isError
            ? check.error.message
            : check.data
              ? `${check.data.ok ? 'Resolved.' : 'Did not resolve.'} ${check.data.message}`
              : reference.trim() !== '' && !valid
                ? 'A reference reads op://vault/item/field, or op://vault/item/section/field.'
                : ''}
        </p>
      </div>
    </Section>
  );
}

/** Settings › Secrets: Secret providers (1Password), the items that use references, and a Secret check. */
export function SecretsPane() {
  const canChange = useScopes().holds(Scope.Settings);
  const secrets = useSecrets();
  if (secrets.isPending) return <Empty>Reading the Secret providers…</Empty>;
  if (secrets.isError) return <Empty>Could not read the Secret providers: {secrets.error.message}</Empty>;
  const { providers, uses } = secrets.data;
  return (
    <div>
      {providers.map((provider) => (
        <ProviderSection key={provider.id} provider={provider} canChange={canChange} />
      ))}
      <CheckSection canChange={canChange} />
      <Section title="Where references are used" sub="Keychain items that hold a reference instead of a secret.">
        {uses.length === 0 ? (
          <Empty>No stored secret is a reference yet.</Empty>
        ) : (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {uses.map((use) => (
              <li key={use.key} className="px-5 py-3">
                <div className="font-semibold">{itemName(use.key)}</div>
                {use.references.map((reference) => (
                  <div key={reference} className="font-mono text-xs text-neutral-700">
                    {reference}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
