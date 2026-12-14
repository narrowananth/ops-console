import {
  CONNECTOR_SERVERS,
  type Connector,
  ConnectorId,
  DEFAULT_CONNECTOR_CONFIG,
  HealthStatus,
  isGoogleConnector,
  type McpServer,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { rowAction } from './integration-row';

/** What Delete takes from the Keychain for a Connector, beside the console's items for its MCP Server. */
const SECRETS: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Github]: 'the copy of your gh token its MCP Server holds',
  [ConnectorId.GoogleDocs]: 'the Google refresh token',
  [ConnectorId.GoogleSheets]: 'the Google refresh token',
  [ConnectorId.GoogleDrive]: 'the Google refresh token',
  [ConnectorId.LokiLogs]: "the console's Grafana sign-in and both setups' Loki tokens",
  [ConnectorId.NewRelicLogs]: 'your User API key',
  [ConnectorId.Render]: 'the API key',
  [ConnectorId.Terraform]: 'the API token',
  [ConnectorId.Jenkins]: 'the API token',
  [ConnectorId.AzureDevOps]: 'any personal access token',
  [ConnectorId.Gmail]: 'the Google refresh token',
};

/** The settings Delete puts back to their defaults. */
const SETTINGS: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Datadog]: 'the site, environments and scan settings',
  [ConnectorId.Jira]: 'the site',
  [ConnectorId.Github]: 'the org',
  [ConnectorId.Gitlab]: 'the host',
  [ConnectorId.Bitbucket]: 'the workspace, SSH key and target branch',
  [ConnectorId.Slack]: 'the Slack app and client ID you picked',
  [ConnectorId.Sentry]: 'the org',
  [ConnectorId.Slashdocs]: 'the slashdocs server',
  [ConnectorId.OtelLogs]: "both setups' Log folders and the scan settings",
  [ConnectorId.CloudWatchLogs]: 'the profile, region, log groups and scan settings',
  [ConnectorId.LokiLogs]: 'both setups and the scan settings',
  [ConnectorId.NewRelicLogs]: 'the Region, account and scan settings',
  [ConnectorId.Jenkins]: 'the URL and username',
  [ConnectorId.Aws]: 'the profile and regions',
  [ConnectorId.AzureDevOps]: 'the organization and sign-in',
};

const GOOGLE_GRANT = 'Google keeps the access you granted: remove it at myaccount.google.com/permissions.';

/** Where to take the access back: Delete revokes nothing at the service. */
const REVOKE: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Render]: 'The key stays valid at Render: delete it in the Render dashboard.',
  [ConnectorId.Terraform]: 'The token stays valid at HCP Terraform: delete it in your HCP Terraform settings.',
  [ConnectorId.Jenkins]: "The token stays valid at Jenkins: revoke it on your Jenkins user's Security page.",
  [ConnectorId.AzureDevOps]:
    'A token stays valid at Azure DevOps: revoke it in User settings › Personal access tokens. A Microsoft sign-in the server kept stays where the server keeps it.',
  [ConnectorId.NewRelicLogs]: 'A User API key stays valid at New Relic: delete it on its API keys page.',
  [ConnectorId.GoogleDocs]: GOOGLE_GRANT,
  [ConnectorId.GoogleSheets]: GOOGLE_GRANT,
  [ConnectorId.GoogleDrive]: GOOGLE_GRANT,
  [ConnectorId.Gmail]: GOOGLE_GRANT,
  [ConnectorId.Outlook]:
    "Runs the server's --logout first. Remove its access in My Apps to revoke it at Microsoft. The server's own folder, ~/Library/Application Support/ms-365-mcp-server, stays.",
  [ConnectorId.Teams]:
    "Runs the server's --logout first. Remove its access in My Apps to revoke it at Microsoft. The server's own folder, ~/Library/Application Support/ms-365-mcp-server, stays.",
  [ConnectorId.Stripe]: 'Revoke the session under OAuth sessions in your Stripe user settings.',
};

/** The operator's own CLI a Connector signs in with: Delete leaves it signed in, as Disconnect does. */
const OWN_CLI: Partial<Record<ConnectorId, string>> = {
  [ConnectorId.Datadog]: 'pup',
  [ConnectorId.Github]: 'gh',
  [ConnectorId.Gitlab]: 'glab',
  [ConnectorId.Bitbucket]: 'bkt',
  [ConnectorId.Slashdocs]: 'slashdocs',
  [ConnectorId.CloudWatchLogs]: 'aws, and the AWS profile stays as it is',
  [ConnectorId.Aws]: 'aws, and the AWS profile stays as it is',
};

/** Connectors with nothing to sign in to at a service. */
const NO_SERVICE = [ConnectorId.Shopify, ConnectorId.OtelLogs];

/** Key order aside, the same JSON value. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Whether Delete has anything to remove: the Connector is in use, its settings differ from the defaults, a secret is
 * held, or MCP servers still lists its server as removed after a Disconnect.
 */
export function deletable(connector: Connector, hosted: McpServer | undefined): boolean {
  const { secret_stored: held, ...config } = connector.config;
  return (
    connector.status !== HealthStatus.Off ||
    connector.sign_in !== null ||
    held === true ||
    (hosted !== undefined && !hosted.registered) ||
    canonical(config) !== canonical(DEFAULT_CONNECTOR_CONFIG[connector.id])
  );
}

function listed(parts: string[]): string {
  if (parts.length < 2) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * What Delete's confirm says goes for this Connector, what stays, and where to revoke. `sharedWith` names a connected
 * Connector riding the same MCP Server, which then stays.
 */
export function deleteText(connector: Connector, hosted: McpServer | undefined, sharedWith: string | null): string {
  const server = CONNECTOR_SERVERS[connector.id];
  const parts = [
    // After a Disconnect the server is gone from every folder; only the row MCP servers keeps of it is left.
    server && sharedWith === null && (connector.status !== HealthStatus.Off || hosted?.registered)
      ? `the ${server.name} MCP Server from the Claude Code home and every Claude account, with Claude Code's sign-in to it in each`
      : server && sharedWith === null && hosted !== undefined
        ? `the ${server.name} row MCP servers kept after the Disconnect`
        : null,
    hosted?.sign_in?.holder === 'console' && sharedWith === null ? "the console's own sign-in to it" : null,
    SECRETS[connector.id] ? `${SECRETS[connector.id]} from the Keychain` : null,
    SETTINGS[connector.id] ?? null,
    'its status and check history',
  ].filter((part): part is string => part !== null);
  const cli = OWN_CLI[connector.id];
  return [
    `Removes ${listed(parts)}. The next Connect starts fresh.`,
    server && sharedWith !== null ? `The ${server.name} MCP Server stays while ${sharedWith} uses it.` : null,
    cli ? `Nothing is revoked, and your own terminal stays signed in to ${cli}.` : null,
    !cli && !NO_SERVICE.includes(connector.id)
      ? `Nothing is revoked at ${isGoogleConnector(connector.id) ? 'Google' : connector.name}.${REVOKE[connector.id] ? ` ${REVOKE[connector.id]}` : ''}`
      : null,
  ]
    .filter((line): line is string => line !== null)
    .join(' ');
}

/** The row's Delete…: it opens the pane with the confirm showing. */
export function RowDelete({ name, onDelete }: { name: string; onDelete: () => void }) {
  return (
    <button
      type="button"
      className={`${rowAction} text-accent-700`}
      title={`Remove everything the console keeps for ${name}. Asks first.`}
      onClick={onDelete}
    >
      Delete…
    </button>
  );
}

/** Delete… and its confirm, naming what goes. */
export function DeleteSection({
  name,
  blurb,
  text,
  pending,
  startOpen = false,
  onOpened,
  onDelete,
}: {
  name: string;
  /** The line beside Delete…. */
  blurb: string;
  /** What goes, what stays, and where to revoke. */
  text: string;
  pending: boolean;
  /** The row's Delete… asked for the confirm; `onOpened` says it shows, so the ask is spent. */
  startOpen?: boolean;
  onOpened?: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!startOpen) return;
    setConfirming(true);
    onOpened?.();
  }, [startOpen, onOpened]);
  return confirming ? (
    <div className="mx-5 mb-4 flex flex-col gap-2.5 rounded-lg bg-accent-100 px-4 py-3.5">
      <div className="font-semibold text-accent-900">Delete {name}?</div>
      <div className="text-xs text-accent-900">{text}</div>
      <div className="flex gap-2">
        <Button variant="primary" disabled={pending} onClick={onDelete}>
          Delete
        </Button>
        <Button onClick={() => setConfirming(false)}>Cancel</Button>
      </div>
    </div>
  ) : (
    <div className="mx-5 flex items-center gap-3 border-t border-line py-3.5">
      <div className="flex-1 text-xs text-neutral-700">{blurb}</div>
      <Button
        className="border-accent text-accent-700"
        title={`Remove everything the console keeps for ${name}. Asks first.`}
        onClick={() => setConfirming(true)}
      >
        Delete…
      </Button>
    </div>
  );
}
