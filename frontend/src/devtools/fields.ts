import { AccessLevel, ConnectionType, type FoundDatabase } from '@ops-console/shared';

/** The PROD tag, wherever a Connection shows it. */
export const PROD_TIP = 'Reaches production data. The agent only reads it: a PROD Connection never gets write access.';

/** What each Access Level lets the agent do on a Connection. */
export const ACCESS_TIPS: Record<AccessLevel, string> = {
  [AccessLevel.None]: 'The agent cannot see this database. You can still query it yourself in Dev tools.',
  [AccessLevel.Read]: 'The agent reads only: its MCP Server starts in read-only mode.',
  [AccessLevel.Write]: 'The agent may read and write. Each write it proposes waits for your approval.',
};

export type Field = { key: string; label: string; kind: 'text' | 'number' | 'list'; placeholder?: string };

export const TYPE_LABELS: Record<ConnectionType, string> = {
  [ConnectionType.Postgres]: 'Postgres',
  [ConnectionType.Mongodb]: 'MongoDB',
  [ConnectionType.Redis]: 'Redis',
  [ConnectionType.Clickhouse]: 'ClickHouse',
  [ConnectionType.Firebase]: 'Firebase',
  [ConnectionType.Kafka]: 'Kafka',
};

/** One line under each type on the Pick a type screen. */
export const TYPE_BLURBS: Record<ConnectionType, string> = {
  [ConnectionType.Postgres]: 'Relational SQL database',
  [ConnectionType.Mongodb]: 'Document database',
  [ConnectionType.Redis]: 'Key-value store and cache',
  [ConnectionType.Clickhouse]: 'Columnar analytics database',
  [ConnectionType.Firebase]: 'Project services via a service account',
  [ConnectionType.Kafka]: 'Event streaming cluster',
};

export const SECRET_LABELS: Record<ConnectionType, { label: string; optional: boolean; multiline?: boolean }> = {
  [ConnectionType.Postgres]: { label: 'Password', optional: false },
  [ConnectionType.Mongodb]: { label: 'Connection string', optional: false },
  [ConnectionType.Redis]: { label: 'Password', optional: true },
  [ConnectionType.Clickhouse]: { label: 'Password', optional: true },
  [ConnectionType.Firebase]: { label: 'Service account key (JSON or base64)', optional: false, multiline: true },
  [ConnectionType.Kafka]: { label: 'SASL password', optional: true },
};

export const FIELDS: Record<ConnectionType, Field[]> = {
  [ConnectionType.Postgres]: [
    { key: 'host', label: 'Host', kind: 'text', placeholder: 'db.example.com' },
    { key: 'port', label: 'Port', kind: 'number', placeholder: '5432' },
    { key: 'database', label: 'Database', kind: 'text' },
    { key: 'user', label: 'User', kind: 'text' },
  ],
  [ConnectionType.Mongodb]: [{ key: 'database', label: 'Database (optional)', kind: 'text' }],
  [ConnectionType.Redis]: [
    { key: 'host', label: 'Host', kind: 'text' },
    { key: 'port', label: 'Port', kind: 'number', placeholder: '6379' },
    { key: 'db_index', label: 'DB index', kind: 'number', placeholder: '0' },
  ],
  [ConnectionType.Clickhouse]: [
    { key: 'host', label: 'Host', kind: 'text' },
    { key: 'http_port', label: 'HTTP port', kind: 'number', placeholder: '8123' },
    { key: 'database', label: 'Database', kind: 'text', placeholder: 'default' },
    { key: 'user', label: 'User', kind: 'text', placeholder: 'default' },
  ],
  [ConnectionType.Firebase]: [
    { key: 'project_id', label: 'Project id', kind: 'text', placeholder: 'my-project-123' },
    {
      key: 'services',
      label: 'Services (comma separated)',
      kind: 'list',
      placeholder: 'realtime_database, firestore, auth, storage',
    },
    {
      key: 'database_url',
      label: 'Realtime Database URL (optional)',
      kind: 'text',
      placeholder: 'https://my-project-default-rtdb.firebaseio.com',
    },
  ],
  [ConnectionType.Kafka]: [
    { key: 'bootstrap_servers', label: 'Bootstrap servers', kind: 'text' },
    { key: 'sasl_mechanism', label: 'SASL mechanism', kind: 'text' },
    { key: 'schema_registry_url', label: 'Schema registry URL', kind: 'text' },
    { key: 'kafbat_url', label: 'Kafbat URL', kind: 'text' },
  ],
};

/** The config body from the form drafts: numbers as numbers, lists split, blanks dropped. */
export function toConfig(type: ConnectionType, drafts: Record<string, string>): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of FIELDS[type]) {
    const draft = (drafts[field.key] ?? '').trim();
    if (draft === '') continue;
    config[field.key] =
      field.kind === 'number'
        ? Number(draft)
        : field.kind === 'list'
          ? draft
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          : draft;
  }
  return config;
}

export function hostOf(config: Record<string, unknown>): string {
  const host = config.host ?? config.project_id ?? config.bootstrap_servers ?? '';
  return String(host) + (config.port ? `:${String(config.port)}` : '');
}

/** What the console found of a database: the form fields it fills in, read only. MongoDB's address lives in its connection string, so it has none. */
export type Found = Pick<FoundDatabase, 'name' | 'host' | 'port' | 'detail'>;

export function foundDrafts(type: ConnectionType, found: Found): Record<string, string> {
  const port = String(found.port);
  switch (type) {
    case ConnectionType.Postgres:
    case ConnectionType.Redis:
      return { host: found.host, port };
    case ConnectionType.Clickhouse:
      return { host: found.host, http_port: port };
    case ConnectionType.Kafka:
      return { bootstrap_servers: `${found.host}:${port}` };
    default:
      return {};
  }
}

/** Whether a search (already lower case) appears in any of the words; an empty search matches all. */
export const matches = (search: string, ...words: string[]): boolean =>
  search === '' || words.some((word) => word.toLowerCase().includes(search));
