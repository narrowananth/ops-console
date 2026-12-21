import { AccessLevel, type ConnectionType, catalogEntry } from '@ops-console/shared';

/** What each Access Level lets the agent do on a Connection. */
export const ACCESS_TIPS: Record<AccessLevel, string> = {
  [AccessLevel.None]: 'The agent cannot see this database.',
  [AccessLevel.Read]: 'The agent reads only: its MCP Server starts in read-only mode.',
  [AccessLevel.Write]: 'The agent may read and write.',
};

/** The config body from the form drafts: numbers as numbers, lists split, blanks dropped. */
export function toConfig(type: ConnectionType, drafts: Record<string, string>): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of catalogEntry(type).fields) {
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

/** A config as form drafts: the reverse of `toConfig`, for a URL import. */
export function toDrafts(config: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(config)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value)]),
  );
}

/** Where a Connection points, as far as its config says. */
export function addressOf(config: Record<string, unknown>): string {
  const host =
    config.host ??
    config.path ??
    config.url ??
    config.endpoint ??
    config.cluster ??
    config.account ??
    config.account_id ??
    config.project_id ??
    config.bootstrap_servers ??
    config.region ??
    config.database ??
    '';
  const port = config.port ?? config.http_port;
  return String(host) + (port ? `:${String(port)}` : '');
}

/** Whether a search (already lower case) appears in any of the words; an empty search matches all. */
export const matches = (search: string, ...words: string[]): boolean =>
  search === '' || words.some((word) => word.toLowerCase().includes(search));
