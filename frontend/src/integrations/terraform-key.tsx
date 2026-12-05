import { HealthStatus } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ChoiceCard, type ConnectPane } from './sign-in-step';

const TOKEN_PAGE = 'https://app.terraform.io/app/settings/tokens';

/** Terraform's one step: a user or team API token of HCP Terraform. It goes to the Keychain and the field empties. */
export function TerraformStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const [key, setKey] = useState('');
  const waiting = connector.sign_in !== null;
  const connected = connector.status !== HealthStatus.Off;
  return (
    <ChoiceCard label="API token">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Terraform API token</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          disabled={waiting}
          onChange={(event) => setKey(event.target.value)}
          className="w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text"
        />
      </label>
      <p className="m-0 text-xs text-neutral-700">
        <a href={TOKEN_PAGE} target="_blank" rel="noreferrer" className="underline">
          Create a user or team API token in HCP Terraform
        </a>
        . The console keeps it in the macOS Keychain and never shows it again.
        {connected && ' Reconnect uses the token it holds; paste a new token to replace it.'}
      </p>
      {connector.status_detail && !waiting && (
        <div role="alert" className="text-xs text-accent-700">
          {connector.status_detail}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant={connected ? 'secondary' : 'primary'}
          disabled={pending || waiting || (key.trim() === '' && !connected)}
          onClick={() => {
            // An empty field on Reconnect keeps the one the Keychain holds.
            onConnect(key.trim() === '' ? {} : { api_key: key.trim() });
            // The token is gone from the page once sent; a refused one is typed again.
            setKey('');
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
