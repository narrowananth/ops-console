import { z } from 'zod';
import { HealthStatus, McpTransport, signedInCheckSchema } from './mcp';

/** In the fixed order the list returns them. */
export enum ConnectorId {
  Datadog = 'datadog',
  Jira = 'jira',
  Github = 'github',
  Gitlab = 'gitlab',
  Bitbucket = 'bitbucket',
  Slack = 'slack',
  Sentry = 'sentry',
  Shopify = 'shopify',
  Slashdocs = 'slashdocs',
  GoogleDocs = 'google_docs',
  GoogleSheets = 'google_sheets',
  GoogleDrive = 'google_drive',
  /** Logs a Collector's file exporter writes to a folder on this Mac. */
  OtelLogs = 'otel_logs',
  /** Logs of an AWS account, read with the AWS CLI. */
  CloudWatchLogs = 'cloudwatch_logs',
  /** Logs of a Loki data source in a Grafana Cloud stack, read through Grafana's hosted MCP server. */
  LokiLogs = 'loki_logs',
  /** Logs of a New Relic account, read through New Relic's hosted MCP server. */
  NewRelicLogs = 'new_relic_logs',
  /** Figma's designs, through its hosted MCP server. */
  Figma = 'figma',
  /** Notion's pages and databases, through its hosted MCP server. Its tools are sorted into Tool classes: read, write and delete. */
  Notion = 'notion',
  /** Shortcut's stories, epics and iterations, through its hosted MCP server. Its tool names are unpublished, so the Tool classes are a rule on the words of the name. */
  Shortcut = 'shortcut',
  /** Render's services, deploys, logs and databases, through its hosted MCP server and an API key the operator pastes. Tool classes as Notion's. */
  Render = 'render',
  /** HCP Terraform's workspaces, runs, state and registry, through HashiCorp's hosted MCP server and an API token the operator pastes. Tool classes as Render's. */
  Terraform = 'terraform',
  /** Vercel's teams, projects, deployments and their logs, through its hosted MCP server and Claude Code's sign-in. */
  Vercel = 'vercel',
  /** Cloudflare's whole API in Code Mode (search and execute), through its hosted API server and an OAuth sign-in. */
  Cloudflare = 'cloudflare',
  /** Stripe's API, through its hosted MCP server and an OAuth sign-in that lasts 14 days. */
  Stripe = 'stripe',
  /** A Jenkins controller's jobs, builds, logs and tests, through the jenkinsci MCP Server plugin and an API token the operator pastes. */
  Jenkins = 'jenkins',
  /** Any AWS API, through AWS's hosted MCP server and the `mcp-proxy-for-aws-cli` proxy signing with an AWS profile. */
  Aws = 'aws',
  /** Azure DevOps's repositories, work items, pipelines, wiki and test plans, through Microsoft's local MCP server. */
  AzureDevOps = 'azure_devops',
  /** Mail, calendars, Teams, OneDrive and SharePoint, through Softeria's local MCP server and its own sign-in. */
  Microsoft365 = 'microsoft_365',
  /** Gmail, through Google's hosted Gmail MCP server, the operator's own Google OAuth client and Claude Code's sign-in. */
  Gmail = 'gmail',
}

export const CONNECTOR_ORDER: ConnectorId[] = Object.values(ConnectorId);

/** The Connectors that sign in to Google with the client the build ships. */
const GOOGLE_CONNECTORS: ConnectorId[] = [ConnectorId.GoogleDocs, ConnectorId.GoogleSheets, ConnectorId.GoogleDrive];

export const isGoogleConnector = (id: ConnectorId): boolean => GOOGLE_CONNECTORS.includes(id);

/**
 * The scopes each Google Connector asks for: the one its tools need (Docs and Sheets read and write, Drive only reads),
 * and `openid email` to show which Google account signed in.
 */
export const GOOGLE_SCOPES: Record<string, string[]> = {
  [ConnectorId.GoogleDocs]: ['openid', 'email', 'https://www.googleapis.com/auth/documents'],
  [ConnectorId.GoogleSheets]: ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets'],
  [ConnectorId.GoogleDrive]: ['openid', 'email', 'https://www.googleapis.com/auth/drive.readonly'],
};

export const CONNECTOR_NAMES: Record<ConnectorId, string> = {
  [ConnectorId.Datadog]: 'Datadog',
  [ConnectorId.Jira]: 'Jira',
  [ConnectorId.Github]: 'GitHub',
  [ConnectorId.Gitlab]: 'GitLab',
  [ConnectorId.Bitbucket]: 'Bitbucket',
  [ConnectorId.Slack]: 'Slack',
  [ConnectorId.Sentry]: 'Sentry',
  [ConnectorId.Shopify]: 'Shopify',
  [ConnectorId.Slashdocs]: 'slashdocs',
  [ConnectorId.GoogleDocs]: 'Google Docs',
  [ConnectorId.GoogleSheets]: 'Google Sheets',
  [ConnectorId.GoogleDrive]: 'Google Drive',
  [ConnectorId.OtelLogs]: 'OpenTelemetry logs',
  [ConnectorId.CloudWatchLogs]: 'CloudWatch logs',
  [ConnectorId.LokiLogs]: 'Loki logs',
  [ConnectorId.NewRelicLogs]: 'New Relic logs',
  [ConnectorId.Figma]: 'Figma',
  [ConnectorId.Notion]: 'Notion',
  [ConnectorId.Shortcut]: 'Shortcut',
  [ConnectorId.Render]: 'Render',
  [ConnectorId.Terraform]: 'Terraform',
  [ConnectorId.Vercel]: 'Vercel',
  [ConnectorId.Cloudflare]: 'Cloudflare',
  [ConnectorId.Stripe]: 'Stripe',
  [ConnectorId.Jenkins]: 'Jenkins',
  [ConnectorId.Aws]: 'AWS',
  [ConnectorId.AzureDevOps]: 'Azure DevOps',
  [ConnectorId.Microsoft365]: 'Microsoft 365',
  [ConnectorId.Gmail]: 'Gmail',
};

/** How the console reaches the service (ADR 0005). */
export const CONNECTOR_VIA: Record<ConnectorId, string> = {
  [ConnectorId.Datadog]: 'pup CLI + datadog-pup MCP',
  [ConnectorId.Jira]: 'Atlassian MCP',
  [ConnectorId.Github]: 'gh CLI + GitHub MCP',
  [ConnectorId.Gitlab]: 'glab CLI',
  [ConnectorId.Bitbucket]: 'bkt CLI + Atlassian MCP',
  [ConnectorId.Slack]: 'Slack MCP',
  [ConnectorId.Sentry]: 'Sentry MCP',
  [ConnectorId.Shopify]: 'Shopify Dev MCP',
  [ConnectorId.Slashdocs]: 'slashdocs CLI',
  [ConnectorId.GoogleDocs]: 'Google Docs API',
  [ConnectorId.GoogleSheets]: 'Google Sheets API',
  [ConnectorId.GoogleDrive]: 'Google Drive API',
  [ConnectorId.OtelLogs]: 'a local folder',
  [ConnectorId.CloudWatchLogs]: 'aws CLI + CloudWatch MCP',
  [ConnectorId.LokiLogs]: 'Grafana Cloud MCP',
  [ConnectorId.NewRelicLogs]: 'New Relic MCP',
  [ConnectorId.Figma]: 'Figma MCP',
  [ConnectorId.Notion]: 'Notion MCP',
  [ConnectorId.Shortcut]: 'Shortcut MCP',
  [ConnectorId.Render]: 'Render MCP',
  [ConnectorId.Terraform]: 'Terraform MCP',
  [ConnectorId.Vercel]: 'Vercel MCP',
  [ConnectorId.Cloudflare]: 'Cloudflare MCP',
  [ConnectorId.Stripe]: 'Stripe MCP',
  [ConnectorId.Jenkins]: 'Jenkins MCP plugin',
  [ConnectorId.Aws]: 'aws CLI + AWS MCP',
  [ConnectorId.AzureDevOps]: 'Azure DevOps MCP',
  [ConnectorId.Microsoft365]: 'Microsoft 365 MCP (Softeria)',
  [ConnectorId.Gmail]: 'Gmail MCP · your own Google client',
};

/**
 * An OAuth app the service registered for MCP clients, for a server that offers no dynamic client registration. Its
 * one allowed redirect is `http://localhost:<callback_port>/callback`. `scopes`, space-separated, pins what the sign-in
 * asks for.
 */
export type McpOAuthClient = { client_id: string; callback_port: number; scopes?: string };

/** The Slack app the Slack Connector signs in through: Claude's, the one Claude Code's Slack plugin uses, or the operator's own. */
export const SLACK_APPS = ['claude', 'own'] as const;
export type SlackApp = (typeof SLACK_APPS)[number];

/** A Slack app's client ID. It names the app and is not a secret. */
export const SLACK_CLIENT_ID = /^\d+\.\d+$/;

/** Both Slack apps allow this redirect: the one Claude Code builds for this callback port. */
const SLACK_CALLBACK_PORT = 3118;
export const SLACK_REDIRECT_URL = `http://localhost:${SLACK_CALLBACK_PORT}/callback`;

/** Claude Code's Slack plugin's app. Slack's server takes only internal and Marketplace apps, and this one is listed. */
const CLAUDE_SLACK_CLIENT_ID = '1601185624273.8899143856786';

/** The OAuth client of the Slack app chosen. The operator's own app signs in with PKCE and its client ID alone. */
export function slackOAuthClient(config: { slack_app: SlackApp; client_id: string }): McpOAuthClient {
  return {
    client_id: config.slack_app === 'own' ? config.client_id : CLAUDE_SLACK_CLIENT_ID,
    callback_port: SLACK_CALLBACK_PORT,
  };
}

/** A Google OAuth client's ID. It names the client and is not a secret. */
export const GMAIL_CLIENT_ID = /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/;

/** How long a Google client secret Connect takes may be, trimmed. */
export const GMAIL_SECRET_LENGTH = { min: 8, max: 200 } as const;

/** What Gmail reads once a sign-in that worked has ended. */
export const GMAIL_SIGN_IN_AGAIN = 'Gmail needs signing in again';

/** The redirect the operator's Google client must allow: the one Claude Code builds for this callback port. */
const GMAIL_CALLBACK_PORT = 3119;
export const GMAIL_REDIRECT_URL = `http://localhost:${GMAIL_CALLBACK_PORT}/callback`;

/** Read, compose and send, modify, and basic settings (filters): everything the operator's rights allow. */
const GMAIL_SCOPES = ['gmail.readonly', 'gmail.compose', 'gmail.modify', 'gmail.settings.basic']
  .map((scope) => `https://www.googleapis.com/auth/${scope}`)
  .join(' ');

/**
 * The server the Gmail Connector registers: Google's, at the address with the send tools, signed in by Claude Code with
 * the operator's own client. Its secret reaches Claude Code only when the server is added (`mcp-client-secret:gmail`).
 */
export function gmailServer(clientId: string): {
  name: string;
  transport: McpTransport;
  target: string;
  oauth: McpOAuthClient;
} {
  const base = CONNECTOR_SERVERS[ConnectorId.Gmail] as { name: string; target: string };
  return {
    name: base.name,
    transport: McpTransport.Http,
    target: base.target,
    oauth: { client_id: clientId, callback_port: GMAIL_CALLBACK_PORT, scopes: GMAIL_SCOPES },
  };
}

/** New Relic's hosted MCP server address in each region. */
export const NEW_RELIC_MCP_URLS: Record<(typeof NEW_RELIC_REGIONS)[number], string> = {
  US: 'https://mcp.newrelic.com/mcp/',
  EU: 'https://mcp.eu.newrelic.com/mcp/',
  JP: 'https://mcp.jp.newrelic.com/mcp/',
};

/**
 * The MCP Server each Connector registers when it connects. Jira and Bitbucket share Atlassian's; Disconnect removes a
 * server once no connected Connector rides it.
 */
export const CONNECTOR_SERVERS: Partial<
  Record<ConnectorId, { name: string; transport: McpTransport; target: string; oauth?: McpOAuthClient }>
> = {
  [ConnectorId.Datadog]: { name: 'datadog-pup', transport: McpTransport.Stdio, target: 'pup mcp serve' },
  [ConnectorId.Github]: { name: 'github', transport: McpTransport.Stdio, target: 'github-mcp-server stdio' },
  [ConnectorId.Jira]: { name: 'atlassian', transport: McpTransport.Http, target: 'https://mcp.atlassian.com/v2/mcp' },
  [ConnectorId.Bitbucket]: {
    name: 'atlassian',
    transport: McpTransport.Http,
    target: 'https://mcp.atlassian.com/v2/mcp',
  },
  // Claude's Slack app until the operator picks their own; Connect registers the one the Connector's config names.
  [ConnectorId.Slack]: {
    name: 'slack',
    transport: McpTransport.Http,
    target: 'https://mcp.slack.com/mcp',
    oauth: slackOAuthClient({ slack_app: 'claude', client_id: '' }),
  },
  [ConnectorId.Sentry]: { name: 'sentry', transport: McpTransport.Http, target: 'https://mcp.sentry.dev/mcp' },
  [ConnectorId.Shopify]: { name: 'shopify', transport: McpTransport.Stdio, target: 'npx -y @shopify/dev-mcp@latest' },
  // The Google bridge (`ops-console google-mcp <product>`): it reads the sign-in from the Keychain and calls the product's REST API.
  [ConnectorId.GoogleDocs]: {
    name: 'google-docs',
    transport: McpTransport.Stdio,
    target: 'ops-console google-mcp docs',
  },
  [ConnectorId.GoogleSheets]: {
    name: 'google-sheets',
    transport: McpTransport.Stdio,
    target: 'ops-console google-mcp sheets',
  },
  [ConnectorId.GoogleDrive]: {
    name: 'google-drive',
    transport: McpTransport.Stdio,
    target: 'ops-console google-mcp drive',
  },
  // Grafana Cloud's hosted server. The console signs in to it itself and registers it for the agent.
  [ConnectorId.LokiLogs]: { name: 'grafana', transport: McpTransport.Http, target: 'https://mcp.grafana.com/mcp' },
  // New Relic's hosted server; Connect registers the address of the Region chosen.
  [ConnectorId.NewRelicLogs]: { name: 'newrelic', transport: McpTransport.Http, target: NEW_RELIC_MCP_URLS.US },
  // Figma's hosted server. It takes the sign-in of Claude Code's own client, so none is pinned here.
  [ConnectorId.Figma]: { name: 'figma', transport: McpTransport.Http, target: 'https://mcp.figma.com/mcp' },
  // Notion's hosted server registers its own OAuth client (dynamic client registration), so none is pinned here.
  [ConnectorId.Notion]: { name: 'notion', transport: McpTransport.Http, target: 'https://mcp.notion.com/mcp' },
  // Shortcut's hosted server takes the sign-in of Claude Code's own client, so none is pinned here.
  [ConnectorId.Shortcut]: { name: 'shortcut', transport: McpTransport.Http, target: 'https://mcp.shortcut.com/mcp' },
  // Render's hosted server signs in with an API key header. `mcp-remote` bridges stdio to it and expands `${RENDER_AUTH}`
  // from its own environment, so the key (`Bearer <key>`) stays in the Keychain and reaches only that process.
  [ConnectorId.Render]: {
    name: 'render',
    transport: McpTransport.Stdio,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
    target: 'npx -y mcp-remote https://mcp.render.com/mcp --header Authorization:${RENDER_AUTH}',
  },
  // HashiCorp's hosted server (HCP Terraform only) signs in with a user or team token as a bearer header, bridged as Render's.
  [ConnectorId.Terraform]: {
    name: 'terraform',
    transport: McpTransport.Stdio,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own variable reference, not a template
    target: 'npx -y mcp-remote https://mcp.terraform.io/mcp --header Authorization:${TERRAFORM_AUTH}',
  },
  // Vercel's hosted server takes only clients it has reviewed, Claude Code among them, so none is pinned here.
  [ConnectorId.Vercel]: { name: 'vercel', transport: McpTransport.Http, target: 'https://mcp.vercel.com' },
  // Cloudflare's API server in Code Mode, its default: two tools over the whole API. Its per-product servers are deprecated.
  [ConnectorId.Cloudflare]: {
    name: 'cloudflare',
    transport: McpTransport.Http,
    target: 'https://mcp.cloudflare.com/mcp',
  },
  // Stripe's hosted server signs in with OAuth; it refuses secret keys from 2027-01-11.
  [ConnectorId.Stripe]: { name: 'stripe', transport: McpTransport.Http, target: 'https://mcp.stripe.com' },
  // The jenkinsci plugin's server, on the operator's own Jenkins: Connect registers `jenkinsServer` with its URL.
  [ConnectorId.Jenkins]: { name: 'jenkins', transport: McpTransport.Stdio, target: 'npx -y mcp-remote' },
  // AWS's hosted server through its SigV4 proxy: Connect registers `awsServer` with the profile and regions.
  [ConnectorId.Aws]: { name: 'aws', transport: McpTransport.Stdio, target: 'uvx mcp-proxy-for-aws-cli@latest' },
  // Microsoft's local server: Connect registers `azureDevOpsServer` with the organization and the sign-in chosen.
  [ConnectorId.AzureDevOps]: {
    name: 'azure-devops',
    transport: McpTransport.Stdio,
    target: 'npx -y @azure-devops/mcp',
  },
  // Softeria's server in org mode, every tool loaded. It keeps its own sign-in, which the daemon starts with `--login`.
  [ConnectorId.Microsoft365]: {
    name: 'ms365',
    transport: McpTransport.Stdio,
    target: 'npx -y @softeria/ms-365-mcp-server --org-mode',
  },
  // Google's hosted server; Connect registers `gmailServer` with the operator's client.
  [ConnectorId.Gmail]: {
    name: 'gmail',
    transport: McpTransport.Http,
    target: 'https://gmailmcp.googleapis.com/mcp/v1',
  },
  // AWS Labs' CloudWatch server. The Connector registers it with its profile and region in the environment.
  [ConnectorId.CloudWatchLogs]: {
    name: 'cloudwatch',
    transport: McpTransport.Stdio,
    target: 'uvx awslabs.cloudwatch-mcp-server@latest',
  },
};

/**
 * The server the Jenkins Connector registers for the Jenkins at `url` (its root, with any context path, no closing
 * slash): `mcp-remote` bridges stdio to the plugin's streamable endpoint and expands `${JENKINS_AUTH}`, the
 * `Basic <base64>` header the launcher hands it from the Keychain. Jenkins has no OAuth, so a refused token ends the
 * start instead of opening a browser. A plain `http://` Jenkins needs `--allow-http`.
 */
export function jenkinsServer(url: string): { name: string; transport: McpTransport; target: string } {
  const allowHttp = url.startsWith('http://') ? ' --allow-http' : '';
  return {
    name: (CONNECTOR_SERVERS[ConnectorId.Jenkins] as { name: string }).name,
    transport: McpTransport.Stdio,
    target: `npx -y mcp-remote ${url}/mcp-server/mcp --transport http-only --no-oauth${allowHttp} --header Authorization:\${JENKINS_AUTH}`,
  };
}

/** The regions AWS's MCP Server runs in; its address must be in one of them. */
export const AWS_MCP_REGIONS = [
  'us-east-1',
  'us-west-2',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-northeast-1',
  'eu-central-1',
  'eu-west-1',
  'eu-west-2',
] as const;

export type AwsMcpRegion = (typeof AWS_MCP_REGIONS)[number];

/**
 * The server the AWS Connector registers: AWS's proxy, started with `uvx`, signs each request to the server in
 * `server_region` with the profile's SigV4 credentials and asks it to act in `region`. With writes off `--read-only`
 * hides the tools that do not say they only read. The profile and regions are no secret.
 */
export function awsServer(config: { profile: string; server_region: string; region: string; allow_writes: boolean }): {
  name: string;
  transport: McpTransport;
  target: string;
} {
  const base = CONNECTOR_SERVERS[ConnectorId.Aws] as { name: string; target: string };
  const readOnly = config.allow_writes ? '' : ' --read-only';
  return {
    name: base.name,
    transport: McpTransport.Stdio,
    target: `${base.target} https://aws-mcp.${config.server_region}.api.aws/mcp --profile ${config.profile} --metadata AWS_REGION=${config.region}${readOnly}`,
  };
}

/** How the Azure DevOps server signs in: its own Microsoft sign-in on first use, or a personal access token. */
export const AZURE_DEVOPS_AUTHS = ['interactive', 'pat'] as const;

export type AzureDevOpsAuth = (typeof AZURE_DEVOPS_AUTHS)[number];

/** An Azure DevOps organization name: letters, digits and hyphens, starting and ending with a letter or digit. */
const AZURE_DEVOPS_ORGANIZATION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,48}[A-Za-z0-9])?$/;
// A clone URL carries a user (`https://example-org@dev.azure.com/…`), and an address may carry a port.
const DEV_AZURE_URL = /^https?:\/\/(?:[^@/?#]+@)?dev\.azure\.com(?::\d+)?\/([^/?#]*)/i;
const VISUAL_STUDIO_URL = /^https?:\/\/(?:[^@/?#]+@)?([^./?#:@]+)\.visualstudio\.com(?::\d+)?(?:[/?#]|$)/i;

/**
 * The organization the operator typed: the name, or the name cut from a pasted `https://dev.azure.com/<name>` or
 * `https://<name>.visualstudio.com` URL; null for any other shape.
 */
export function azureDevOpsOrganization(typed: string): string | null {
  const value = typed.trim();
  const name = /^https?:\/\//i.test(value)
    ? (DEV_AZURE_URL.exec(value)?.[1] ?? VISUAL_STUDIO_URL.exec(value)?.[1] ?? '')
    : value;
  return AZURE_DEVOPS_ORGANIZATION.test(name) ? name : null;
}

/**
 * The server the Azure DevOps Connector registers: Microsoft's, started with `npx` for one organization, every domain
 * loaded. On the token route `-a pat` has it read `PERSONAL_ACCESS_TOKEN`, which the launcher hands it from the Keychain.
 */
export function azureDevOpsServer(config: { organization: string; auth: AzureDevOpsAuth }): {
  name: string;
  transport: McpTransport;
  target: string;
} {
  const base = CONNECTOR_SERVERS[ConnectorId.AzureDevOps] as { name: string; target: string };
  const pat = config.auth === 'pat' ? ' -a pat' : '';
  return { name: base.name, transport: McpTransport.Stdio, target: `${base.target} ${config.organization}${pat}` };
}

/**
 * Loki logs and OpenTelemetry logs each keep two setups, Local and Prod, and one is active at a time. The active one is
 * kept in the Connector's own fields, which everything that reads the Connector already uses; the other is `parked`.
 * Switching swaps them: it deletes no Service and no Alert, and the other setup's fields come back as they were.
 */
export const LOG_SETUPS = ['local', 'prod'] as const;

export type LogSetup = (typeof LOG_SETUPS)[number];

/**
 * How a Loki is reached: Grafana Cloud's hosted MCP server; a self-hosted Grafana at a URL, through its data source
 * proxy with a service account token; or the Loki's own HTTP API at a URL.
 */
export const LOKI_ROUTES = ['grafana_cloud', 'grafana_url', 'direct'] as const;

const lokiSetupShape = {
  route: z.enum(LOKI_ROUTES).default('grafana_cloud'),
  datasource_uid: z.string(),
  url: z.string().default(''),
  org_id: z.string().default(''),
};

/**
 * The status the parked setup reads, from its own check, so the pane shows both setups' state while only the active one is read.
 * `status` is `off` until the setup has been configured and checked.
 */
const parkedStatusShape = {
  status: z.enum([HealthStatus.Ok, HealthStatus.Auth, HealthStatus.Fail, HealthStatus.Off]).default(HealthStatus.Off),
  status_detail: z.string().nullable().default(null),
  checked_at: z.string().nullable().default(null),
};

const lokiParkedSchema = z.strictObject({
  route: z.enum(LOKI_ROUTES),
  datasource_uid: z.string(),
  url: z.string(),
  org_id: z.string(),
  ...parkedStatusShape,
});

const otelParkedSchema = z.strictObject({ folder: z.string(), ...parkedStatusShape });

const PARKED_STATUS_DEFAULT = { status: HealthStatus.Off, status_detail: null, checked_at: null } as const;

/** What the parked setup holds before the operator has set it: a Loki on this Mac's usual port. */
const LOKI_PARKED_DEFAULT = {
  route: 'direct',
  datasource_uid: '',
  url: 'http://localhost:3100',
  org_id: '',
  ...PARKED_STATUS_DEFAULT,
} as const;
const OTEL_PARKED_DEFAULT = { folder: '', ...PARKED_STATUS_DEFAULT } as const;

/** `POST /connectors/:id/setup`: makes Local or Prod the active setup of `loki_logs` or `otel_logs`. */
export const switchSetupSchema = z.strictObject({ setup: z.enum(LOG_SETUPS) });

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const count = z.number().int().min(1);
/** An AWS profile or region name: it goes into the MCP server's command line, so no spaces or quotes. */
const awsName = z.string().regex(/^(?!-)[A-Za-z0-9_.@+=,-]*$/, 'letters, digits and . _ @ + = , -');
/** An AWS region name, such as `eu-north-1` or `us-gov-west-1`. */
export const awsRegion = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/, 'an AWS region such as eu-north-1');

/** Where a New Relic account lives: its data center. */
export const NEW_RELIC_REGIONS = ['US', 'EU', 'JP'] as const;

/** How New Relic logs are read: through New Relic's MCP server (`mcp`) or with a User API key through its API (`key`). */
const NEW_RELIC_ROUTES = ['mcp', 'key'] as const;
export type NewRelicRoute = (typeof NEW_RELIC_ROUTES)[number];

/** One CloudWatch log group the operator picked, and the Service it is. */
export const logGroupSchema = z.strictObject({
  name: z.string().min(1),
  service: z.string().min(1),
  env: z.string().min(1),
});

export type LogGroupPick = z.infer<typeof logGroupSchema>;

/** `GET /connectors/cloudwatch_logs/log-groups`: the log groups of the Connector's profile and region. */
export const logGroupListSchema = z.object({
  data: z.array(z.object({ name: z.string() })),
  meta: z.object({ next_cursor: z.null() }),
});

export const connectorConfigSchemas = {
  [ConnectorId.Datadog]: z.strictObject({
    site: z.string().min(1),
    environments: z.array(z.string().min(1)),
    daily_scan_time: time,
    default_interval: z.enum(['24h', '12h', '6h']),
    rapid_errors_per_10m: count,
    failing_errors_per_hour: count,
    ignore: z.array(z.strictObject({ kind: z.enum(['status_class', 'route']), value: z.string().min(1) })),
    reports_folder: z.string().min(1),
  }),
  [ConnectorId.Jira]: z.strictObject({ site: z.string() }),
  [ConnectorId.Github]: z.strictObject({ org: z.string().nullable() }),
  [ConnectorId.Gitlab]: z.strictObject({ host: z.string().min(1) }),
  [ConnectorId.Bitbucket]: z.strictObject({
    workspace: z.string(),
    ssh_key_path: z.string().min(1),
    pr_target_branch: z.string().min(1),
  }),
  /**
   * `slack_app` and `client_id`: the Slack app the sign-in goes through, applied at the next Connect (see `SLACK_APPS`).
   * Your own app needs its client ID.
   */
  [ConnectorId.Slack]: z
    .strictObject({
      workspace: z.string(),
      alert_channel: z.string(),
      review_dm_to: z.string(),
      slack_app: z.enum(SLACK_APPS).default('claude'),
      client_id: z.union([z.literal(''), z.string().regex(SLACK_CLIENT_ID)]).default(''),
    })
    .refine((config) => config.slack_app === 'claude' || config.client_id !== '', {
      path: ['client_id'],
      message: "your own Slack app's client ID is required",
    }),
  [ConnectorId.Sentry]: z.strictObject({ org: z.string().nullable() }),
  [ConnectorId.Shopify]: z.strictObject({}),
  /** The slashdocs server to sign in to; blank uses the CLI's active one. */
  [ConnectorId.Slashdocs]: z.strictObject({ server: z.string() }),
  [ConnectorId.GoogleDocs]: z.strictObject({}),
  [ConnectorId.GoogleSheets]: z.strictObject({}),
  [ConnectorId.GoogleDrive]: z.strictObject({}),
  /**
   * `folder`: the absolute path of the Log folder; empty until chosen. It is the ACTIVE setup's folder: `active_setup` names
   * it, and `parked` holds the other setup's folder until the operator switches (see `LOG_SETUPS`).
   */
  [ConnectorId.OtelLogs]: z.strictObject({
    folder: z.string(),
    active_setup: z.enum(LOG_SETUPS).default('prod'),
    parked: otelParkedSchema.default(OTEL_PARKED_DEFAULT),
    environments: z.array(z.string().min(1)),
    daily_scan_time: time,
    default_interval: z.enum(['24h', '12h', '6h']),
    rapid_errors_per_10m: count,
    failing_errors_per_hour: count,
    ignore: z.array(z.strictObject({ kind: z.enum(['status_class', 'route']), value: z.string().min(1) })),
    reports_folder: z.string().min(1),
  }),
  /** `profile` and `region`: empty until chosen. Each picked log group is one Service. */
  [ConnectorId.CloudWatchLogs]: z.strictObject({
    profile: awsName,
    region: awsName,
    log_groups: z.array(logGroupSchema),
    environments: z.array(z.string().min(1)),
    daily_scan_time: time,
    default_interval: z.enum(['24h', '12h', '6h']),
    rapid_errors_per_10m: count,
    failing_errors_per_hour: count,
    ignore: z.array(z.strictObject({ kind: z.enum(['status_class', 'route']), value: z.string().min(1) })),
    reports_folder: z.string().min(1),
  }),
  /**
   * The ACTIVE setup's Loki: `route` says how it is reached, `datasource_uid` is the Loki data source of a Grafana Cloud
   * stack (empty until chosen), `url` and `org_id` are a Loki's own address and tenant for the direct route. `active_setup`
   * names the active one and `parked` holds the other until the operator switches (see `LOG_SETUPS`). The sign-in and any
   * token are in the Keychain, never here.
   */
  [ConnectorId.LokiLogs]: z.strictObject({
    ...lokiSetupShape,
    active_setup: z.enum(LOG_SETUPS).default('prod'),
    parked: lokiParkedSchema.default(LOKI_PARKED_DEFAULT),
    environments: z.array(z.string().min(1)),
    daily_scan_time: time,
    default_interval: z.enum(['24h', '12h', '6h']),
    rapid_errors_per_10m: count,
    failing_errors_per_hour: count,
    ignore: z.array(z.strictObject({ kind: z.enum(['status_class', 'route']), value: z.string().min(1) })),
    reports_folder: z.string().min(1),
  }),
  /**
   * `account_id`: digits, empty until chosen. `region` picks the server's or the API's address. `route` says which
   * sign-in is in use: Claude Code's for the MCP server, or the User API key in the Keychain, never here.
   */
  [ConnectorId.NewRelicLogs]: z.strictObject({
    account_id: z.string().regex(/^\d*$/, 'digits only'),
    region: z.enum(NEW_RELIC_REGIONS),
    route: z.enum(NEW_RELIC_ROUTES).default('mcp'),
    environments: z.array(z.string().min(1)),
    daily_scan_time: time,
    default_interval: z.enum(['24h', '12h', '6h']),
    rapid_errors_per_10m: count,
    failing_errors_per_hour: count,
    ignore: z.array(z.strictObject({ kind: z.enum(['status_class', 'route']), value: z.string().min(1) })),
    reports_folder: z.string().min(1),
  }),
  [ConnectorId.Figma]: z.strictObject({}),
  [ConnectorId.Notion]: z.strictObject({}),
  [ConnectorId.Shortcut]: z.strictObject({}),
  [ConnectorId.Render]: z.strictObject({}),
  [ConnectorId.Terraform]: z.strictObject({}),
  [ConnectorId.Vercel]: z.strictObject({}),
  [ConnectorId.Cloudflare]: z.strictObject({}),
  [ConnectorId.Stripe]: z.strictObject({}),
  [ConnectorId.Jenkins]: z.strictObject({ url: z.string(), username: z.string() }),
  /**
   * `profile`: the AWS CLI profile the proxy signs with; `server_region`: the AWS MCP Server's own region, one of eight;
   * `region`: the region its calls act in, any; `allow_writes`: true by default, so the profile's IAM rights are the
   * only bound; false starts the proxy with `--read-only`. The rest is empty until the first Connect.
   */
  [ConnectorId.Aws]: z.strictObject({
    profile: awsName,
    server_region: z.union([z.literal(''), z.enum(AWS_MCP_REGIONS)]),
    region: z.union([z.literal(''), awsRegion]),
    allow_writes: z.boolean(),
  }),
  /** `organization`: the name, empty until the first Connect; `auth`: the sign-in chosen. Neither is a secret. */
  [ConnectorId.AzureDevOps]: z.strictObject({
    organization: z.union([z.literal(''), z.string().regex(AZURE_DEVOPS_ORGANIZATION)]),
    auth: z.enum(AZURE_DEVOPS_AUTHS),
  }),
  [ConnectorId.Microsoft365]: z.strictObject({}),
  /** `client_id`: the operator's Google OAuth client, empty until the first Connect; its secret is in the Keychain. */
  [ConnectorId.Gmail]: z.strictObject({ client_id: z.union([z.literal(''), z.string().regex(GMAIL_CLIENT_ID)]) }),
} satisfies Record<ConnectorId, z.ZodType>;

export const DEFAULT_CONNECTOR_CONFIG: Record<ConnectorId, Record<string, unknown>> = {
  [ConnectorId.Datadog]: {
    site: 'datadoghq.com',
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  },
  [ConnectorId.Jira]: { site: '' },
  [ConnectorId.Github]: { org: null },
  [ConnectorId.Gitlab]: { host: 'gitlab.com' },
  [ConnectorId.Bitbucket]: { workspace: '', ssh_key_path: '~/.ssh/id_ed25519', pr_target_branch: 'main' },
  [ConnectorId.Slack]: { workspace: '', alert_channel: '', review_dm_to: '', slack_app: 'claude', client_id: '' },
  [ConnectorId.Sentry]: { org: null },
  [ConnectorId.Shopify]: {},
  [ConnectorId.Slashdocs]: { server: '' },
  [ConnectorId.GoogleDocs]: {},
  [ConnectorId.GoogleSheets]: {},
  [ConnectorId.GoogleDrive]: {},
  [ConnectorId.OtelLogs]: {
    folder: '',
    active_setup: 'prod',
    parked: OTEL_PARKED_DEFAULT,
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  },
  [ConnectorId.CloudWatchLogs]: {
    profile: '',
    region: '',
    log_groups: [],
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  },
  [ConnectorId.LokiLogs]: {
    route: 'grafana_cloud',
    datasource_uid: '',
    url: '',
    org_id: '',
    active_setup: 'prod',
    parked: LOKI_PARKED_DEFAULT,
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  },
  [ConnectorId.NewRelicLogs]: {
    account_id: '',
    region: 'US',
    route: 'mcp',
    environments: ['prod'],
    daily_scan_time: '09:00',
    default_interval: '24h',
    rapid_errors_per_10m: 100,
    failing_errors_per_hour: 5,
    ignore: [],
    reports_folder: 'reports',
  },
  [ConnectorId.Figma]: {},
  [ConnectorId.Notion]: {},
  [ConnectorId.Shortcut]: {},
  [ConnectorId.Render]: {},
  [ConnectorId.Terraform]: {},
  [ConnectorId.Vercel]: {},
  [ConnectorId.Cloudflare]: {},
  [ConnectorId.Stripe]: {},
  [ConnectorId.Jenkins]: { url: '', username: '' },
  [ConnectorId.Aws]: { profile: '', server_region: '', region: '', allow_writes: true },
  [ConnectorId.AzureDevOps]: { organization: '', auth: 'interactive' },
  [ConnectorId.Microsoft365]: {},
  [ConnectorId.Gmail]: { client_id: '' },
};

/**
 * `POST /connectors/:id/connect`: the choices a pane makes above Connect or after sign-in. Each Connector reads its own
 * and checks the values (422 `validation_failed`); a field left out keeps its stored value. New Relic's `region` is
 * `US`, `EU` or `JP`; CloudWatch's is an AWS region, and so is AWS's, the default region its calls act in.
 */
export const connectBodySchema = z.object({
  region: z.string().optional(),
  /** New Relic: the account to read, when the sign-in can read several. */
  account_id: z.string().optional(),
  /**
   * New Relic: a User API key to read through New Relic's API, in place of the MCP sign-in. Render, Terraform and Jenkins: the
   * API key or token, which Connect requires. Any of them goes to the Keychain.
   */
  api_key: z.string().trim().min(1).max(200).optional(),
  /** Jenkins: the user the API token belongs to. */
  username: z.string().trim().min(1).max(200).optional(),
  /** Loki: the data source to read, when the stack has several. */
  datasource_uid: z.string().optional(),
  /** Slack: the Slack app to sign in through. Left out keeps the one kept. */
  slack_app: z.enum(SLACK_APPS).optional(),
  /**
   * Slack: the operator's own app's client ID (`SLACK_CLIENT_ID`). Gmail: the operator's Google client ID
   * (`GMAIL_CLIENT_ID`). Each Connector checks its own shape; left out keeps the one kept.
   */
  client_id: z.string().trim().max(200).optional(),
  /** Gmail: the Google client's secret, which goes to the Keychain; left out keeps the one held. */
  client_secret: z.string().trim().min(GMAIL_SECRET_LENGTH.min).max(GMAIL_SECRET_LENGTH.max).optional(),
  /** CloudWatch and AWS: the AWS profile to sign in. */
  profile: z.string().optional(),
  /** AWS: the AWS MCP Server's region (one of `AWS_MCP_REGIONS`), and whether Sessions may change AWS. */
  server_region: z.string().optional(),
  allow_writes: z.boolean().optional(),
  /**
   * Azure DevOps: the organization, its name or a pasted URL; the sign-in, left out keeps the kept one; and on the token
   * route a personal access token, left out uses the one held. The token goes to the Keychain.
   */
  organization: z.string().max(500).optional(),
  auth: z.enum(AZURE_DEVOPS_AUTHS).optional(),
  pat: z.string().trim().max(200).optional(),
  log_groups: z.array(logGroupSchema).optional(),
  /** OpenTelemetry: the Log folder, as the folder dialog answered. */
  folder: z.string().optional(),
  /**
   * Which setup this Connect configures, Local or Prod; the active one when left out. A Connect for the setup that is not
   * active saves it as the parked setup and leaves the active one, its status and the Monitor alone.
   */
  setup: z.enum(LOG_SETUPS).optional(),
  /** Loki: how it is reached (see `LOKI_ROUTES`). */
  route: z.enum(LOKI_ROUTES).optional(),
  /**
   * Loki, `direct` route: the Loki's own address (`http://localhost:3100`), its tenant, and a token when it has one. `grafana_url`
   * route: the Grafana's address, a service account token (required), and `datasource_uid` for its Loki data source.
   * Jenkins: the root URL of the Jenkins, with its context path if it has one.
   */
  url: z.string().trim().max(500).optional(),
  org_id: z.string().trim().max(200).optional(),
  token: z.string().trim().min(1).max(2000).optional(),
});

export type ConnectBody = z.infer<typeof connectBodySchema>;

/**
 * `GET /connectors/loki_logs/datasources` and `GET /connectors/new_relic_logs/accounts`: what a signed-in Connector can
 * read, for the picker. 409 `invalid_state` while the Connector is not signed in.
 */
export const pickableListSchema = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string() })),
  meta: z.object({ next_cursor: z.null() }),
});

export type Pickable = z.infer<typeof pickableListSchema>['data'][number];

/** `GET /connectors/cloudwatch_logs/profiles`: the AWS profiles on this Mac, `default` first, and each one's region. */
export const awsProfileListSchema = z.object({
  data: z.array(z.object({ name: z.string(), region: z.string().nullable() })),
  meta: z.object({ next_cursor: z.null() }),
});

export type AwsProfile = z.infer<typeof awsProfileListSchema>['data'][number];

/** The commercial AWS regions, for CloudWatch's Region picker. */
export const AWS_REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'eu-central-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-north-1',
  'eu-south-1',
  'ap-south-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-southeast-3',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-northeast-3',
  'ap-east-1',
  'sa-east-1',
  'me-south-1',
  'af-south-1',
] as const;

export const connectorSchema = z.object({
  id: z.enum(ConnectorId),
  name: z.string(),
  via: z.string(),
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  account_label: z.string().nullable(),
  login: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  last_checked_at: z.string().nullable(),
  /** Set while a sign-in waits on the operator; `code` is the one-time code GitHub asks for, else `null`. */
  sign_in: z.object({ code: z.string().nullable(), url: z.string().nullable() }).nullable(),
  /**
   * Set when the sign-in finished and waits for the operator to pick a Loki data source or a New Relic account, which
   * the pane lists from `GET /connectors/loki_logs/datasources` or `/new_relic_logs/accounts`; `null` otherwise.
   */
  pick: z.enum(['data_source', 'account']).nullable(),
  /** The last Signed-in check of the sign-in the agent uses; `null` when none ran or none applies. */
  check: signedInCheckSchema.nullable().default(null),
});

export type Connector = z.infer<typeof connectorSchema>;

export const connectorListSchema = z.object({
  data: z.array(connectorSchema),
  meta: z.object({ next_cursor: z.null() }),
});

export const updateConnectorSchema = z.object({ config: z.record(z.string(), z.unknown()) });

const connectorCheckSchema = z.object({
  status: z.enum(HealthStatus),
  status_detail: z.string().nullable(),
  account_label: z.string().nullable(),
  login: z.string().nullable(),
  last_checked_at: z.string(),
});

export type ConnectorCheck = z.infer<typeof connectorCheckSchema>;
