import { ConnectorId } from '@ops-console/shared';

/** A group of Services on the Integrations page. */
export enum ServiceGroup {
  Code = 'code',
  Logs = 'logs',
  Docs = 'docs',
  Run = 'run',
  Chat = 'chat',
  More = 'more',
}

export const SERVICE_GROUPS: { id: ServiceGroup; title: string; sub: string }[] = [
  { id: ServiceGroup.Code, title: 'Code & tickets', sub: 'Repositories, pull requests and tickets' },
  { id: ServiceGroup.Logs, title: 'Logs & monitoring', sub: 'Where the Monitor reads failing requests' },
  { id: ServiceGroup.Docs, title: 'Docs & design', sub: 'Specs, notes and designs for Sessions to read' },
  { id: ServiceGroup.Run, title: 'Run & ship', sub: 'Hosting, deploys, payments and storefronts' },
  { id: ServiceGroup.Chat, title: 'Chat', sub: 'Where your team talks: chat and mail' },
  { id: ServiceGroup.More, title: 'More services', sub: 'Other services you sign in to' },
];

const MEMBERS: Record<Exclude<ServiceGroup, ServiceGroup.More>, ConnectorId[]> = {
  [ServiceGroup.Code]: [
    ConnectorId.Github,
    ConnectorId.Gitlab,
    ConnectorId.Bitbucket,
    ConnectorId.AzureDevOps,
    ConnectorId.Jira,
    ConnectorId.Shortcut,
  ],
  [ServiceGroup.Logs]: [
    ConnectorId.Datadog,
    ConnectorId.Sentry,
    ConnectorId.NewRelicLogs,
    ConnectorId.LokiLogs,
    ConnectorId.CloudWatchLogs,
    ConnectorId.OtelLogs,
  ],
  [ServiceGroup.Docs]: [
    ConnectorId.Figma,
    ConnectorId.Notion,
    ConnectorId.Slashdocs,
    ConnectorId.GoogleDocs,
    ConnectorId.GoogleSheets,
    ConnectorId.GoogleDrive,
  ],
  [ServiceGroup.Run]: [
    ConnectorId.Render,
    ConnectorId.Terraform,
    ConnectorId.Jenkins,
    ConnectorId.Aws,
    ConnectorId.Vercel,
    ConnectorId.Cloudflare,
    ConnectorId.Stripe,
    ConnectorId.Shopify,
  ],
  [ServiceGroup.Chat]: [ConnectorId.Slack, ConnectorId.Teams, ConnectorId.Outlook, ConnectorId.Gmail],
};

/** The group a Connector is listed in; one the lists do not name goes in More services, so a new one always shows. */
export function groupOf(id: ConnectorId): ServiceGroup {
  for (const [group, ids] of Object.entries(MEMBERS)) if (ids.includes(id)) return group as ServiceGroup;
  return ServiceGroup.More;
}
