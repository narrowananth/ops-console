import {
  CONNECTOR_NAMES,
  CONNECTOR_SERVERS,
  type ConnectBody,
  type Connector,
  ConnectorId,
  type HealthItem,
  HealthStatus,
  isFailing,
  isGoogleConnector,
  type McpServer,
} from '@ops-console/shared';
import { useState } from 'react';
import { BrandIcon, CONNECTOR_BRAND } from '../components/ui/brand-icon';
import { Button } from '../components/ui/button';
import {
  useCancelConnectorSignIn,
  useConnectConnector,
  useConnectConnectorWith,
  useConnectors,
  useDeleteConnector,
  useDisconnectConnector,
  useMcpServers,
} from '../lib/queries';
import { accountsToSignIn, SignInOthersButton, SignInSection } from '../mcp/sign-in-section';
import { checkedFor, checkedLook, type StatusLook } from '../mcp/status';
import { AwsStep } from './aws-profile';
import { AzureDevOpsStep } from './azure-devops-sign-in';
import { DeleteSection, deletable, deleteText, RowDelete } from './integration-delete';
import { IntegrationRow, rowAction, rowActionAttention } from './integration-row';
import { JenkinsStep } from './jenkins-key';
import { LogFolderStep, savedFolder } from './log-folder';
import { CloudWatchStep, savedCloudWatch } from './log-groups';
import { logSetupLine } from './log-setup';
import { LokiStep } from './loki-logs';
import { NewRelicStep } from './new-relic-logs';
import { OutlookStep } from './outlook-sign-in';
import { RenderStep } from './render-key';
import { RECONNECTS, SignInStep, waitingTip } from './sign-in-step';
import { SlackStep } from './slack-app';
import { TerraformStep } from './terraform-key';

/** The Connectors that hold a key or token the operator pasted, or may: Azure DevOps on its token route. */
const KEYED = [ConnectorId.Render, ConnectorId.Terraform, ConnectorId.Jenkins, ConnectorId.AzureDevOps];

/** What Connect does for a Connector that reads logs instead of signing in to a service. */
const NOT_SET_UP: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.OtelLogs]: 'Not set up yet. Choose the Log folder, then Connect starts reading it.',
  [ConnectorId.CloudWatchLogs]:
    'Not set up yet. Connect signs the AWS profile in, in your browser, and starts reading the log groups.',
  [ConnectorId.LokiLogs]:
    'Not set up yet. Connect signs in to Grafana Cloud, in your browser, and starts reading Loki.',
  [ConnectorId.NewRelicLogs]: 'Not set up yet. Connect signs in to New Relic, in your browser, and starts reading it.',
  [ConnectorId.Render]: 'Not set up yet. Paste a Render API key, then Connect adds its MCP Server.',
  [ConnectorId.Terraform]: 'Not set up yet. Paste an HCP Terraform API token, then Connect adds its MCP Server.',
  [ConnectorId.Jenkins]:
    'Not set up yet. Enter your Jenkins URL, username and API token, then Connect adds its MCP Server.',
  [ConnectorId.Aws]: "Not set up yet. Connect signs the AWS profile in, in your browser, and adds AWS's MCP Server.",
  [ConnectorId.AzureDevOps]:
    "Not set up yet. Enter your organization and choose a sign-in, then Connect adds Microsoft's MCP Server.",
  [ConnectorId.Outlook]:
    'Not set up yet. Choose your kind of Microsoft account; Connect shows a code to enter at Microsoft, then adds the Outlook MCP Server.',
  [ConnectorId.Teams]: 'Not set up yet. Connect shows a code to enter at Microsoft, then adds the Teams MCP Server.',
  [ConnectorId.Gmail]: "Not set up yet. Connect opens Google's sign-in, read only, then adds the Gmail MCP Server.",
};

/** The row and the pane read the same: signing in, not connected, or the check's status. */
function connectorStatus(connector: Connector): StatusLook {
  if (connector.sign_in)
    return {
      glyph: '◌ signing in',
      className: 'text-neutral-700',
      tip: waitingTip(connector.id),
    };
  if (connector.status === HealthStatus.Off)
    return {
      glyph: '○ not connected',
      className: 'text-neutral-700',
      tip: NOT_SET_UP[connector.id] ?? 'Not set up yet. Connect signs you in and adds its MCP Server when it has one.',
    };
  return checkedLook(connector.status, connector.check);
}

/** What Disconnect says for a Connector that reads logs. */
const DISCONNECT: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Outlook]:
    'Signs the Outlook server out on this machine. Teams stays signed in. Remove its access in My Apps to revoke it at Microsoft.',
  [ConnectorId.Teams]:
    'Signs the Teams server out on this machine. Outlook stays signed in. Remove its access in My Apps to revoke it at Microsoft.',
  [ConnectorId.AzureDevOps]:
    "Stops Sessions using Azure DevOps and removes Microsoft's MCP Server, the organization, and the personal access token from the Keychain if one is held. A token stays valid at Azure DevOps: revoke it in User settings › Personal access tokens. A Microsoft sign-in the server kept stays where the server keeps it.",
  [ConnectorId.OtelLogs]: 'Stops the console reading the Log folder. The folder and its files stay as they are.',
  [ConnectorId.CloudWatchLogs]:
    'Stops the console reading the log groups. Your AWS profile and account stay as they are.',
  [ConnectorId.LokiLogs]:
    "Stops the console reading Loki, removes the Grafana MCP Server and the console's sign-in from the Keychain. Grafana Cloud and its logs stay as they are, and the data source you picked stays for the next Connect.",
  [ConnectorId.NewRelicLogs]:
    'Stops the console reading New Relic and removes the New Relic MCP Server. New Relic and its logs stay as they are, and the Region and account you picked stay for the next Connect.',
  [ConnectorId.Slack]:
    'Signs out and stops the agent from using Slack. Monitor and tasks that rely on it pause. The Slack app you picked stays for the next Connect.',
  [ConnectorId.Figma]:
    'Stops Sessions reading Figma and removes the Figma MCP Server. Your Figma account and files stay as they are.',
  [ConnectorId.Notion]:
    'Stops Sessions using Notion and removes the Notion MCP Server. Your Notion account and pages stay as they are.',
  [ConnectorId.Shortcut]:
    'Stops Sessions using Shortcut and removes the Shortcut MCP Server. Your Shortcut account, stories and epics stay as they are.',
  [ConnectorId.Render]:
    'Stops Sessions using Render and removes the Render MCP Server and the API key from the Keychain. The key stays valid at Render: delete it in the Render dashboard. Your services and databases stay as they are.',
  [ConnectorId.Terraform]:
    'Stops Sessions using Terraform and removes the Terraform MCP Server and the API token from the Keychain. The token stays valid at HCP Terraform: delete it in your HCP Terraform settings. Your workspaces, runs and state stay as they are.',
  [ConnectorId.Vercel]:
    'Stops Sessions using Vercel and removes the Vercel MCP Server. Your Vercel projects and deployments stay as they are.',
  [ConnectorId.Cloudflare]:
    'Stops Sessions using Cloudflare and removes the Cloudflare MCP Server. Your Cloudflare account and its settings stay as they are.',
  [ConnectorId.Stripe]:
    'Stops Sessions using Stripe and removes the Stripe MCP Server. Your Stripe account stays as it is; revoke the session under OAuth sessions in your Stripe user settings.',
  [ConnectorId.Jenkins]:
    "Stops Sessions using Jenkins and removes the Jenkins MCP Server, the API token from the Keychain, and the URL and username. The token stays valid at Jenkins: revoke it on your Jenkins user's Security page. Your jobs and builds stay as they are.",
  [ConnectorId.Aws]:
    "Stops Sessions using AWS and removes AWS's MCP Server and the profile and regions chosen. The AWS profile stays signed in, and CloudWatch logs stays as it is.",
};

/** What Disconnect says for New Relic logs read with a User API key. */
const NEW_RELIC_KEY_DISCONNECT =
  'Stops the console reading New Relic and removes your User API key from the Keychain. New Relic and its logs stay as they are, and the Region and account you picked stay for the next Connect.';

/** What a pane says under its sign-in step about what Sessions do with the service. */
const NOTES: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Gmail]:
    'Read only. Sessions can search and read your mail and threads and list your labels. They cannot send, draft, label, archive or delete.',
  [ConnectorId.Outlook]:
    "Uses Softeria's open-source server and its sign-in app, with Outlook's tools only. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and send mail, manage your calendar and read and change your contacts.",
  [ConnectorId.Teams]:
    "Uses Softeria's open-source server and its sign-in app, with Teams's tools only. Needs a work or school account: Microsoft's API has no Teams for personal accounts, and its sign-in page says the code expired if you use one. If your organization blocks apps users add themselves, ask your admin to grant consent first. Sessions can read and post in chats and channels, and manage meetings and your presence.",
  [ConnectorId.AzureDevOps]:
    'Sessions can read and change your repositories, pull requests, work items, pipelines, wiki and test plans, as far as the sign-in allows.',
  [ConnectorId.Aws]:
    "Sessions can read and change your AWS account through AWS's MCP server, as far as this profile's IAM rights allow. Turn the switch off to hide the server's write tools.",
  [ConnectorId.Jenkins]:
    'Needs the MCP Server plugin on Jenkins 2.541.3 or later. Sessions can read your jobs, builds, logs and tests, and start, stop, rebuild and replay builds and create pipelines, as far as this user may.',
  [ConnectorId.Figma]:
    "Sessions can read your designs and call Figma's other tools. Figma's own limits apply: Dev and Full seats on a paid plan get 200 calls a day on Professional, View and Collab seats 20 a month, and Starter plans none.",
  [ConnectorId.Notion]:
    "Sessions can read and change your workspace. Notion's own limits apply: 180 requests a minute, 600 on Business and Enterprise.",
  [ConnectorId.Shortcut]:
    "Sessions can read and change your stories, epics and iterations. Shortcut's own limit is 200 requests a minute.",
  [ConnectorId.Render]:
    'Create the key with Read only to let Sessions read your services, deploys and logs, or with Read and write to let them make changes too, deploys and environment changes included.',
  [ConnectorId.Terraform]:
    'HCP Terraform, US only; use a user or team token; an organization token cannot start runs. Sessions can read your workspaces, runs, state and the registry, and change them: create a workspace, set a variable, start a run.',
  [ConnectorId.Vercel]: "Sessions can read your teams, projects, deployments and their logs, and search Vercel's docs.",
  [ConnectorId.Cloudflare]:
    "Sessions can search Cloudflare's API and call it with the permissions you grant at sign-in. Some features need a paid Workers plan.",
  [ConnectorId.Stripe]:
    "Sessions can read your Stripe account and change it through Stripe's API. Stripe asks you to confirm refunds and money moves in its Dashboard. The sign-in lasts 14 days; Reconnect after that.",
};

const DISCONNECT_TITLE: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.OtelLogs]: 'Stop the console reading the Log folder. Asks first.',
  [ConnectorId.CloudWatchLogs]: 'Stop the console reading the log groups. Asks first.',
  [ConnectorId.LokiLogs]: 'Stop the console reading Loki and remove its sign-in. Asks first.',
  [ConnectorId.NewRelicLogs]: 'Stop the console reading New Relic and remove its MCP Server. Asks first.',
  [ConnectorId.Figma]: 'Stop Sessions reading Figma and remove its MCP Server. Asks first.',
  [ConnectorId.Notion]: 'Stop Sessions using Notion and remove its MCP Server. Asks first.',
  [ConnectorId.Shortcut]: 'Stop Sessions using Shortcut and remove its MCP Server. Asks first.',
  [ConnectorId.Render]: 'Stop Sessions using Render and remove its MCP Server and API key. Asks first.',
  [ConnectorId.Terraform]: 'Stop Sessions using Terraform and remove its MCP Server and API token. Asks first.',
  [ConnectorId.Vercel]: 'Stop Sessions using Vercel and remove its MCP Server. Asks first.',
  [ConnectorId.Cloudflare]: 'Stop Sessions using Cloudflare and remove its MCP Server. Asks first.',
  [ConnectorId.Stripe]: 'Stop Sessions using Stripe and remove its MCP Server. Asks first.',
  [ConnectorId.Jenkins]: 'Stop Sessions using Jenkins and remove its MCP Server and API token. Asks first.',
  [ConnectorId.Aws]: "Stop Sessions using AWS and remove AWS's MCP Server. Asks first.",
  [ConnectorId.AzureDevOps]: 'Stop Sessions using Azure DevOps and remove its MCP Server and any token. Asks first.',
  [ConnectorId.Outlook]: 'Sign the Outlook server out on this machine and remove it. Asks first.',
  [ConnectorId.Teams]: 'Sign the Teams server out on this machine and remove it. Asks first.',
};

/** One Connector: Connect, Reconnect, Disconnect or Delete. Nothing else is set here. */
export function ConnectorDrawer({
  connector,
  onBack,
  startDeleting = false,
  onDeleteShown,
}: {
  connector: Connector;
  onBack: () => void;
  /** Opened from the row's Delete…: the confirm shows at once, and `onDeleteShown` follows. */
  startDeleting?: boolean;
  onDeleteShown?: () => void;
}) {
  const connect = useConnectConnector();
  const connectWith = useConnectConnectorWith();
  const disconnect = useDisconnectConnector();
  const remove = useDeleteConnector();
  const cancel = useCancelConnectorSignIn();
  const servers = useMcpServers();
  const connectors = useConnectors();
  // The hosted server the Connector signs in to, with who holds that sign-in.
  const serverName = CONNECTOR_SERVERS[connector.id]?.name;
  const hosted = servers.data?.data.find((item) => item.name === serverName);
  // A connected Connector riding the same server keeps it through a Delete.
  const sharedWith =
    connectors.data?.data.find(
      (item) =>
        item.id !== connector.id && item.status !== HealthStatus.Off && CONNECTOR_SERVERS[item.id]?.name === serverName,
    )?.name ?? null;
  const [confirming, setConfirming] = useState(false);
  const saved = typeof connector.config.server === 'string' ? connector.config.server : '';
  const [server, setServer] = useState(saved);
  const asksServer = connector.id === ConnectorId.Slashdocs;
  const connected = connector.status !== HealthStatus.Off;
  const error = connect.error ?? connectWith.error ?? disconnect.error ?? remove.error ?? cancel.error;
  const onConnect = () =>
    asksServer && server.trim() !== saved
      ? connectWith.mutate({ id: connector.id, config: { server: server.trim() } })
      : connect.mutate({ id: connector.id });
  const logPane = {
    connector,
    pending: connect.isPending,
    cancelling: cancel.isPending,
    onConnect: (body: ConnectBody) => connect.mutate({ id: connector.id, body }),
    onCancel: () => cancel.mutate(connector.id),
  };
  const status = connectorStatus(connector);

  return (
    <div>
      <div className="flex items-center gap-2.5 border-b border-line px-5 py-2.5">
        <BrandIcon brand={CONNECTOR_BRAND[connector.id]} size="sm" />
        <strong className="text-[13px]">{connector.name}</strong>
        <span title={status.tip} className={`ml-auto font-mono text-xs ${status.className}`}>
          {status.glyph}
        </span>
        <Button className="px-2.5 py-1 text-xs" onClick={onBack}>
          Close
        </Button>
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <div>
          <div className="text-[15px] font-semibold">Connect {connector.name} to Ops Console</div>
          <div className="text-xs text-neutral-700">Reached through {connector.via}.</div>
        </div>
        {asksServer && (
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-semibold">slashdocs server</span>
            <input
              value={server}
              onChange={(event) => setServer(event.target.value)}
              placeholder="slashdocs.example.com"
              disabled={connector.sign_in !== null}
              className="w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text"
            />
            <span className="text-neutral-700">Blank uses the server the slashdocs CLI already signed in to.</span>
          </label>
        )}
        {connector.id === ConnectorId.OtelLogs ? (
          <LogFolderStep {...logPane} />
        ) : connector.id === ConnectorId.CloudWatchLogs ? (
          <CloudWatchStep {...logPane} />
        ) : connector.id === ConnectorId.LokiLogs ? (
          <LokiStep {...logPane} />
        ) : connector.id === ConnectorId.NewRelicLogs ? (
          <NewRelicStep {...logPane} />
        ) : connector.id === ConnectorId.Render ? (
          <RenderStep {...logPane} />
        ) : connector.id === ConnectorId.Terraform ? (
          <TerraformStep {...logPane} />
        ) : connector.id === ConnectorId.Jenkins ? (
          <JenkinsStep {...logPane} />
        ) : connector.id === ConnectorId.Aws ? (
          <AwsStep {...logPane} />
        ) : connector.id === ConnectorId.AzureDevOps ? (
          <AzureDevOpsStep {...logPane} />
        ) : connector.id === ConnectorId.Slack ? (
          <SlackStep {...logPane} />
        ) : connector.id === ConnectorId.Outlook ? (
          <OutlookStep {...logPane} />
        ) : (
          <SignInStep
            connector={connector}
            pending={connect.isPending || connectWith.isPending}
            cancelling={cancel.isPending}
            onConnect={onConnect}
            onCancel={() => cancel.mutate(connector.id)}
          />
        )}
        {NOTES[connector.id] && <div className="text-xs text-neutral-700">{NOTES[connector.id]}</div>}
        {/* Its own check passed, but the MCP Server runs use fails: the card and the health bar say so too. */}
        {connector.status === HealthStatus.Ok && hosted?.registered && hosted.enabled && isFailing(hosted.status) && (
          <div role="alert" className="text-xs text-accent-700">
            MCP Server {hosted.name}: {hosted.status_detail ?? 'not answering'}
          </div>
        )}
        {error && (
          <div role="alert" className="text-xs text-accent-700">
            {error.message}
          </div>
        )}
      </div>
      {connected && hosted && <SignInSection server={hosted} />}
      {connected &&
        (confirming ? (
          <div data-asking className="mx-5 mb-4 flex flex-col gap-2.5 rounded-lg bg-accent-100 px-4 py-3.5">
            <div className="font-semibold text-accent-900">Disconnect {connector.name}?</div>
            <div className="text-xs text-accent-900">
              {(connector.id === ConnectorId.NewRelicLogs && connector.config.route === 'key'
                ? NEW_RELIC_KEY_DISCONNECT
                : null) ??
                DISCONNECT[connector.id] ??
                (isGoogleConnector(connector.id)
                  ? 'Stops the console using it and takes its access back at Google. Every agent account loses it.'
                  : 'Signs out and stops the agent from using it. Monitor and tasks that rely on it pause. Your own terminal stays signed in to the CLI.')}
            </div>
            <div className="flex gap-2">
              <Button
                variant="primary"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate(connector.id, { onSuccess: onBack })}
              >
                Disconnect
              </Button>
              <Button onClick={() => setConfirming(false)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="mx-5 flex items-center gap-3 border-t border-line py-3.5">
            <div className="flex-1 text-xs text-neutral-700">Stops the console using {connector.name}.</div>
            <Button
              className="border-accent text-accent-700"
              title={
                (connector.id === ConnectorId.NewRelicLogs && connector.config.route === 'key'
                  ? 'Stop the console reading New Relic and remove its User API key. Asks first.'
                  : null) ??
                DISCONNECT_TITLE[connector.id] ??
                `Sign out of ${connector.name} and stop the console using it. Asks first.`
              }
              onClick={() => setConfirming(true)}
            >
              Disconnect…
            </Button>
          </div>
        ))}
      {deletable(connector, hosted) && (
        <DeleteSection
          name={connector.name}
          blurb={`Removes everything the console keeps for ${connector.name}, so the next Connect starts fresh.`}
          text={deleteText(connector, hosted, sharedWith)}
          pending={remove.isPending}
          startOpen={startDeleting}
          onOpened={onDeleteShown}
          onDelete={() => remove.mutate(connector.id)}
        />
      )}
    </div>
  );
}

const folderSuffix = (connector: Connector) => (savedFolder(connector) ? ` · ${savedFolder(connector)}` : '');

const profileSuffix = (connector: Connector) => {
  const { profile, region } = savedCloudWatch(connector);
  return [profile, region]
    .filter((part) => part !== '')
    .map((part) => ` · ${part}`)
    .join('');
};

/** What the row's second line adds to how the Connector is reached: the folder, the profile and region, the account. */
function lineSuffix(connector: Connector): string {
  if (connector.id === ConnectorId.OtelLogs) return folderSuffix(connector);
  if (connector.id === ConnectorId.CloudWatchLogs) return profileSuffix(connector);
  const checked = connector.check ? ` · ${checkedFor(connector.check)}` : '';
  return `${connector.account_label ? ` · ${connector.account_label}` : ''}${checked}`;
}

/** A Connector in the Integrations list. Off reads "not connected": a Connector is never disabled. */
export function ConnectorAction({
  connector,
  hosted,
  onOpen,
}: {
  connector: Connector;
  /** The hosted server it signs in to, when it has one. */
  hosted?: McpServer;
  onOpen: () => void;
}) {
  if (connector.status === HealthStatus.Ok && accountsToSignIn(hosted).length > 0 && hosted) {
    return <SignInOthersButton server={hosted} className={rowActionAttention} />;
  }
  // A log source, AWS, and the Connectors that hold a pasted key or token, sign in again from the pane's Reconnect.
  const reconnects = RECONNECTS.includes(connector.id) || KEYED.includes(connector.id);
  const action =
    connector.status === HealthStatus.Off
      ? 'Connect'
      : connector.status === HealthStatus.Auth && !reconnects
        ? 'Sign in'
        : connector.status === HealthStatus.Auth || connector.status === HealthStatus.Fail
          ? 'Reconnect'
          : 'Manage';
  const attention = connector.status === HealthStatus.Auth || connector.status === HealthStatus.Fail;
  return (
    <button type="button" className={attention ? rowActionAttention : rowAction} onClick={onOpen}>
      {action}
    </button>
  );
}

export function ConnectorRow({
  connector,
  hosted,
  health,
  selected,
  onOpen,
  onDelete,
}: {
  connector: Connector;
  /** The hosted server it signs in to, when it has one. */
  hosted?: McpServer;
  health?: HealthItem;
  selected: boolean;
  onOpen: () => void;
  /** Opens the pane with Delete's confirm showing. */
  onDelete: () => void;
}) {
  const status = connectorStatus(connector);
  const missing = accountsToSignIn(hosted);
  return (
    <IntegrationRow
      label={CONNECTOR_NAMES[connector.id]}
      brand={CONNECTOR_BRAND[connector.id]}
      name={connector.name}
      line={
        logSetupLine(connector) ??
        `${connector.via}${lineSuffix(connector)}${missing.length > 0 ? ` · needs a sign-in for ${missing.join(', ')}` : ''}`
      }
      alert={missing.length > 0}
      status={status}
      health={health}
      selected={selected}
      onOpen={onOpen}
      action={
        <>
          {connector.status !== HealthStatus.Ok && deletable(connector, hosted) && (
            <RowDelete name={connector.name} onDelete={onDelete} />
          )}
          <ConnectorAction connector={connector} hosted={hosted} onOpen={onOpen} />
        </>
      }
    />
  );
}
