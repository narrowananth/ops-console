import { HealthStatus } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ChoiceCard, type ConnectPane } from './sign-in-step';

const field = 'w-full border border-divider bg-card px-2 py-1.5 text-[13px] text-text';

/** A plain `http://` URL to a host other than this Mac: the header crosses the network in the clear. */
function inTheClear(typed: string): boolean {
  try {
    const url = new URL(typed.trim());
    return url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1';
  } catch {
    return false;
  }
}

const saved = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Jenkins's one step: the Jenkins URL, the username and an API token. The token goes to the Keychain and the field
 * empties; Reconnect with it empty keeps the one held, for the same username.
 */
export function JenkinsStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const savedUser = saved(connector.config.username);
  const [url, setUrl] = useState(saved(connector.config.url));
  const [username, setUsername] = useState(savedUser);
  const [token, setToken] = useState('');
  const waiting = connector.sign_in !== null;
  const connected = connector.status !== HealthStatus.Off;
  // The held token names its user: another username needs its own token.
  const keepsToken = connected && username.trim() === savedUser;
  const ready = url.trim() !== '' && username.trim() !== '' && (token.trim() !== '' || keepsToken);
  return (
    <ChoiceCard label="Jenkins sign-in">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Jenkins URL</span>
        <input
          spellCheck={false}
          value={url}
          placeholder="https://ci.example.com"
          disabled={waiting}
          onChange={(event) => setUrl(event.target.value)}
          className={`${field} font-mono`}
        />
      </label>
      {inTheClear(url) && <div className="-mt-2 text-xs text-accent-700">This sends your token unencrypted.</div>}
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Username</span>
        <input
          autoComplete="off"
          spellCheck={false}
          value={username}
          disabled={waiting}
          onChange={(event) => setUsername(event.target.value)}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">API token</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          disabled={waiting}
          onChange={(event) => setToken(event.target.value)}
          className={`${field} font-mono`}
        />
      </label>
      <p className="m-0 text-xs text-neutral-700">
        Create a token in Jenkins under your user › Security › API Token. The console keeps it in the macOS Keychain and
        never shows it again.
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
          disabled={pending || waiting || !ready}
          onClick={() => {
            const sent = { url: url.trim(), username: username.trim() };
            onConnect(token.trim() === '' ? sent : { ...sent, api_key: token.trim() });
            setUrl(sent.url);
            setUsername(sent.username);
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
