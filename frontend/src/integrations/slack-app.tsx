import { HealthStatus, SLACK_APPS, SLACK_CLIENT_ID, SLACK_REDIRECT_URL, type SlackApp } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Segmented } from '../components/ui/segmented';
import { COPY_FAILED, copyLabel, useCopy } from '../lib/clipboard';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

const APP_LABELS: Record<SlackApp, string> = { claude: "Claude's app", own: 'Your own app' };
const APP_NAMES: Record<SlackApp, string> = { claude: "Claude's Slack app", own: 'your own Slack app' };

/** The Slack app and client ID the Connector keeps; Claude's app until the operator picks their own. */
function savedSlackApp(config: Record<string, unknown>): { app: SlackApp; clientId: string } {
  return {
    app: SLACK_APPS.find((app) => app === config.slack_app) ?? 'claude',
    clientId: typeof config.client_id === 'string' ? config.client_id : '',
  };
}

/**
 * The Slack app the sign-in goes through, then the sign-in. Claude's app needs nothing; the operator's own app needs its
 * client ID and PKCE turned on in Slack. Connect sends the choice, which the console keeps.
 */
export function SlackStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const saved = savedSlackApp(connector.config);
  const [app, setApp] = useState(saved.app);
  const [clientId, setClientId] = useState(saved.clientId);
  const [copied, copy] = useCopy();
  const waiting = connector.sign_in !== null;
  // The sign-in step's button reads Reconnect only while connected; any other status but off reads Connect.
  const verb = connector.status === HealthStatus.Ok ? 'Reconnect' : 'Connect';
  const own = app === 'own';
  const typed = clientId.trim();
  const changed = app !== saved.app || (own && typed !== saved.clientId);
  return (
    <>
      <ChoiceCard label="Slack app">
        <Segmented
          label="Slack app"
          value={app}
          onChange={setApp}
          options={SLACK_APPS.map((value) => ({ value, label: APP_LABELS[value], disabled: waiting }))}
        />
        {own ? (
          <>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-semibold">Client ID</span>
              <input
                value={clientId}
                autoComplete="off"
                spellCheck={false}
                placeholder="1234567890.1234567890123"
                disabled={waiting}
                onChange={(event) => setClientId(event.target.value)}
                className="w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text"
              />
              <span className="text-neutral-700">
                From the app's Basic Information page at api.slack.com/apps. The console needs no client secret.
              </span>
            </label>
            <div className="flex flex-col gap-1.5 text-xs">
              <span className="font-semibold">Set up the app in Slack first</span>
              <ol className="m-0 flex list-decimal flex-col gap-1 pl-4.5 text-neutral-700">
                <li>Agents: turn on the Slack MCP Server.</li>
                <li>OAuth &amp; Permissions: turn on PKCE, and add this redirect URL:</li>
              </ol>
              <div className="flex items-center gap-2 border border-divider bg-bg py-1 pr-1 pl-2 font-mono">
                <span className="min-w-0 flex-1">{SLACK_REDIRECT_URL}</span>
                <Button
                  className="shrink-0 px-2.5 py-1 text-xs"
                  title={copied === 'failed' ? COPY_FAILED : 'Copy the redirect URL'}
                  onClick={() => copy(SLACK_REDIRECT_URL)}
                >
                  {copyLabel(copied, 'Copy')}
                </Button>
              </div>
              <ol start={3} className="m-0 flex list-decimal flex-col gap-1 pl-4.5 text-neutral-700">
                <li>
                  Add the user token scopes for the tools Sessions use, then install the app. It must be an internal or
                  Marketplace app, and a workspace admin approves it.
                </li>
              </ol>
            </div>
            <p className="m-0 text-xs text-neutral-700">
              Slack asks you to sign in again every 30 days with PKCE apps: the pane then reads needs auth, and
              Reconnect signs in.
            </p>
          </>
        ) : (
          <p className="m-0 text-xs text-neutral-700">
            Signs in through the Slack app Claude Code's Slack plugin uses. Nothing to set up in Slack.
          </p>
        )}
      </ChoiceCard>
      <SignInStep
        connector={connector}
        pending={pending}
        cancelling={cancelling}
        onConnect={() => onConnect(own ? { slack_app: 'own', client_id: typed } : { slack_app: 'claude' })}
        onCancel={onCancel}
        detail={
          connector.status !== HealthStatus.Off && changed
            ? `${verb} moves Slack to ${APP_NAMES[app]} in every Claude account and opens Slack's sign-in.`
            : undefined
        }
        blocked={own && !SLACK_CLIENT_ID.test(typed) ? "Enter your Slack app's client ID" : undefined}
      />
    </>
  );
}
