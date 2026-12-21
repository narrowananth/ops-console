import { Agent, type ConnectionType, ConnectorId, catalogEntry, GitHost } from '@ops-console/shared';
import { BRANDS, type Brand, type BrandSlug } from './brands';

/** Each agent's mark, on its group in Settings › Accounts and beside its models. */
export const AGENT_BRAND: Record<Agent, BrandSlug> = {
  [Agent.Claude]: 'claude',
  [Agent.Codex]: 'codex',
  [Agent.Gemini]: 'gemini',
  [Agent.Grok]: 'grok',
  [Agent.DeepSeek]: 'deepseek',
  [Agent.Antigravity]: 'antigravity',
  [Agent.Cursor]: 'cursor',
};

/** A Connection type's mark, as its catalog entry names it; the MCP mark for a slug the icon set lacks. */
export function connectionBrand(type: ConnectionType): BrandSlug {
  const slug = catalogEntry(type).icon;
  return slug in BRANDS ? (slug as BrandSlug) : 'modelcontextprotocol';
}

export const CONNECTOR_BRAND: Record<ConnectorId, BrandSlug> = {
  [ConnectorId.Datadog]: 'datadog',
  [ConnectorId.Jira]: 'jira',
  [ConnectorId.Github]: 'github',
  [ConnectorId.Gitlab]: 'gitlab',
  [ConnectorId.Bitbucket]: 'bitbucket',
  [ConnectorId.Slack]: 'slack',
  [ConnectorId.Sentry]: 'sentry',
  [ConnectorId.Shopify]: 'shopify',
  [ConnectorId.Slashdocs]: 'slashdocs',
  [ConnectorId.GoogleDocs]: 'googledocs',
  [ConnectorId.GoogleSheets]: 'googlesheets',
  [ConnectorId.GoogleDrive]: 'googledrive',
  [ConnectorId.OtelLogs]: 'opentelemetry',
  [ConnectorId.CloudWatchLogs]: 'cloudwatch',
  [ConnectorId.LokiLogs]: 'loki',
  [ConnectorId.NewRelicLogs]: 'newrelic',
  [ConnectorId.Figma]: 'figma',
  [ConnectorId.Notion]: 'notion',
  [ConnectorId.Shortcut]: 'shortcut',
  [ConnectorId.Render]: 'render',
  [ConnectorId.Terraform]: 'terraform',
  [ConnectorId.Vercel]: 'vercel',
  [ConnectorId.Cloudflare]: 'cloudflare',
  [ConnectorId.Stripe]: 'stripe',
  [ConnectorId.Jenkins]: 'jenkins',
  [ConnectorId.Aws]: 'aws',
  [ConnectorId.AzureDevOps]: 'azuredevops',
  [ConnectorId.Outlook]: 'microsoft',
  [ConnectorId.Teams]: 'microsoft',
  [ConnectorId.Gmail]: 'gmail',
};

/** Words in an MCP Server's name or command that say whose it is; the first match wins. */
const SERVER_HINTS: [RegExp, BrandSlug][] = [
  [/github/, 'github'],
  [/gitlab/, 'gitlab'],
  [/bitbucket/, 'bitbucket'],
  [/jira/, 'jira'],
  [/atlassian|confluence/, 'atlassian'],
  [/datadog|\bpup\b/, 'datadog'],
  [/slack/, 'slack'],
  [/sentry/, 'sentry'],
  [/shopify/, 'shopify'],
  [/slashdocs/, 'slashdocs'],
  [/gmail/, 'gmail'],
  [/google-docs/, 'googledocs'],
  [/google-sheets/, 'googlesheets'],
  [/google-drive/, 'googledrive'],
  [/mongo/, 'mongodb'],
  [/postgres|\bpg[-_]|\bpg$/, 'postgresql'],
  [/mariadb/, 'mariadb'],
  [/mysql/, 'mysql'],
  [/cockroach/, 'cockroachlabs'],
  [/tidb/, 'tidb'],
  [/oceanbase/, 'oceanbase'],
  [/sqlite/, 'sqlite'],
  [/bigquery/, 'googlebigquery'],
  [/spanner/, 'googlecloudspanner'],
  [/snowflake/, 'snowflake'],
  [/duckdb|motherduck/, 'duckdb'],
  [/trino/, 'trino'],
  [/presto/, 'presto'],
  [/influx/, 'influxdb'],
  [/turso|libsql/, 'turso'],
  [/teradata/, 'teradata'],
  [/\bhana\b|\bsap\b/, 'sap'],
  [/redis/, 'redis'],
  [/clickhouse/, 'clickhouse'],
  [/firebase|firestore/, 'firebase'],
  [/kafka/, 'apachekafka'],
  [/notion/, 'notion'],
  [/shortcut/, 'shortcut'],
  [/\brender\b/, 'render'],
  [/linear/, 'linear'],
  [/figma/, 'figma'],
  [/stripe/, 'stripe'],
  [/vercel/, 'vercel'],
  [/cloudflare/, 'cloudflare'],
  [/jenkins/, 'jenkins'],
  [/azure-devops|azuredevops/, 'azuredevops'],
  [/ms-?365|microsoft-?365|outlook|\bteams\b/, 'microsoft'],
  [/supabase/, 'supabase'],
  [/cloudwatch/, 'cloudwatch'],
  [/docker/, 'docker'],
  [/kubernetes|\bk8s\b|kubectl/, 'kubernetes'],
  [/gcloud|google-cloud|\bgcp\b/, 'googlecloud'],
  [/terraform/, 'terraform'],
  [/opentofu|\btofu\b/, 'opentofu'],
  [/\bhelm\b/, 'helm'],
  [/azure/, 'azure'],
  [/\baws\b|amazon/, 'aws'],
];

/** Whose mark an MCP Server gets, from its name then its command or URL; the MCP mark when nothing matches. */
export function serverBrand(name: string, target = ''): BrandSlug {
  for (const text of [name.toLowerCase(), target.toLowerCase()]) {
    const hit = SERVER_HINTS.find(([pattern]) => pattern.test(text));
    if (hit) return hit[1];
  }
  return 'modelcontextprotocol';
}

/** Light brand colours (ClickHouse yellow) take a dark mark; the rest take white. */
function inkOn(hex: string): string {
  const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.6 ? '#161414' : '#ffffff';
}

const SIZES = {
  xxs: 'size-3.5 rounded-[4px] p-0.5',
  xs: 'size-4.5 rounded-[5px] p-0.75',
  sm: 'size-6 rounded-md p-1',
  md: 'size-8 rounded-lg p-1.5',
  lg: 'size-11 rounded-xl p-2.5',
};

/** A service's mark on a tile of its brand colour, in front of its name. */
export function BrandIcon({ brand, size = 'md' }: { brand: BrandSlug; size?: keyof typeof SIZES }) {
  const { title, hex, path, viewBox, evenodd }: Brand = BRANDS[brand];
  return (
    <span
      title={title}
      className={`inline-flex flex-none items-center justify-center shadow-[inset_0_0_0_1px_var(--color-line)] ${SIZES[size]}`}
      style={{ background: hex }}
    >
      <svg viewBox={viewBox ?? '0 0 24 24'} className="size-full" fill={inkOn(hex)} aria-hidden>
        <path d={path} fillRule={evenodd ? 'evenodd' : undefined} />
      </svg>
    </span>
  );
}

const HOST_BRAND: Partial<Record<GitHost, BrandSlug>> = {
  [GitHost.Github]: 'github',
  [GitHost.Gitlab]: 'gitlab',
  [GitHost.Bitbucket]: 'bitbucket',
};

/** A Repo's Git host mark; a folder for a local Repo. */
export function RepoIcon({ host, size = 'md' }: { host: GitHost; size?: keyof typeof SIZES }) {
  const brand = HOST_BRAND[host];
  if (brand) return <BrandIcon brand={brand} size={size} />;
  return (
    <span
      title="Local folder"
      className={`inline-flex flex-none items-center justify-center bg-neutral-200 text-neutral-700 ${SIZES[size]}`}
    >
      <svg viewBox="0 0 24 24" className="size-full" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
