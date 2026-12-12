import {
  GMAIL_CLIENT_ID,
  GMAIL_REDIRECT_URL,
  GMAIL_SECRET_LENGTH,
  GMAIL_SIGN_IN_AGAIN,
  HealthStatus,
} from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { COPY_FAILED, copyLabel, useCopy } from '../lib/clipboard';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

const field = 'w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

/** What a sign-in that worked and then ended adds: a Testing client's sign-in ends after 7 days. */
export const GMAIL_SEVEN_DAYS =
  'A client whose audience is External and in Testing ends its sign-in after 7 days. Set the audience to Internal (Google Workspace) or publish it, then Reconnect.';

/**
 * The operator's own Google OAuth client, then Google's sign-in through Claude Code. The secret goes to the Keychain
 * and the field empties; Reconnect with it empty keeps the one held.
 */
export function GmailStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const savedId = typeof connector.config.client_id === 'string' ? connector.config.client_id : '';
  const held = connector.config.secret_stored === true;
  const [clientId, setClientId] = useState(savedId);
  const [secret, setSecret] = useState('');
  const [copied, copy] = useCopy();
  const waiting = connector.sign_in !== null;
  const verb = connector.status === HealthStatus.Ok ? 'Reconnect' : 'Connect';
  const typedId = clientId.trim();
  const typedSecret = secret.trim();
  const changed = typedId !== savedId || typedSecret !== '';
  const blocked = !GMAIL_CLIENT_ID.test(typedId)
    ? 'Enter your Google client ID'
    : typedSecret === '' && !held
      ? 'Enter the client secret'
      : typedSecret !== '' &&
          (typedSecret.length < GMAIL_SECRET_LENGTH.min || typedSecret.length > GMAIL_SECRET_LENGTH.max)
        ? `A client secret is ${GMAIL_SECRET_LENGTH.min} to ${GMAIL_SECRET_LENGTH.max} characters`
        : undefined;
  return (
    <>
      <ChoiceCard label="Your Google client">
        <div className="flex flex-col gap-1.5 text-xs">
          <span className="font-semibold">Set up a client in Google Cloud first</span>
          <ol className="m-0 flex list-decimal flex-col gap-1 pl-4.5 text-neutral-700">
            <li>In a Google Cloud project, enable the Gmail API and the Gmail MCP API.</li>
            <li>
              Set up the consent screen: Internal for a Google Workspace, or External with yourself as a test user.
            </li>
            <li>
              Create an OAuth client of type Web application, tick "Use this client for an AI-powered agent", and add
              this redirect URL:
            </li>
          </ol>
          <div className="flex items-center gap-2 border border-divider bg-bg py-1 pr-1 pl-2 font-mono">
            <span className="min-w-0 flex-1">{GMAIL_REDIRECT_URL}</span>
            <Button
              className="shrink-0 px-2.5 py-1 text-xs"
              title={copied === 'failed' ? COPY_FAILED : 'Copy the redirect URL'}
              onClick={() => copy(GMAIL_REDIRECT_URL)}
            >
              {copyLabel(copied, 'Copy')}
            </Button>
          </div>
        </div>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-semibold">Client ID</span>
          <input
            value={clientId}
            autoComplete="off"
            spellCheck={false}
            placeholder="123456789012-abc.apps.googleusercontent.com"
            disabled={waiting}
            onChange={(event) => setClientId(event.target.value)}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-semibold">Client secret</span>
          <input
            type="password"
            value={secret}
            autoComplete="off"
            spellCheck={false}
            placeholder={held ? 'Held in the Keychain; paste a new one to replace it' : undefined}
            disabled={waiting}
            onChange={(event) => setSecret(event.target.value)}
            className={field}
          />
          <span className="text-neutral-700">
            The console keeps the secret in the macOS Keychain and never shows it again.
          </span>
        </label>
      </ChoiceCard>
      <SignInStep
        connector={connector}
        pending={pending}
        cancelling={cancelling}
        title="Sign in to Google"
        provider="Google"
        onConnect={() => {
          onConnect(typedSecret === '' ? { client_id: typedId } : { client_id: typedId, client_secret: typedSecret });
          setClientId(typedId);
          // The secret is gone from the page once sent; a refused one is typed again.
          setSecret('');
        }}
        onCancel={onCancel}
        detail={
          connector.status !== HealthStatus.Off && changed
            ? `${verb} adds Gmail again in every Claude account with this client, which ends the old sign-in, and opens Google's sign-in.`
            : undefined
        }
        blocked={blocked}
      />
      {connector.status === HealthStatus.Auth && connector.status_detail === GMAIL_SIGN_IN_AGAIN && !waiting && (
        <div className="text-xs text-neutral-700">{GMAIL_SEVEN_DAYS}</div>
      )}
    </>
  );
}
