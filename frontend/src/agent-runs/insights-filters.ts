import { MAIN_AGENT_FILTER } from '@ops-console/shared';

/** The address keys of Insights filters. `agent` is the API's `agent_type`. */
export const FILTER_KEYS = ['day', 'account', 'work', 'repo', 'model', 'agent', 'tool', 'tool_agent'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filters = Record<FilterKey, string | null>;

/** The dimensions a mark filters by: a cell sets `tool` and `tool_agent` together. */
export type Dimension = 'day' | 'account' | 'work' | 'repo' | 'model' | 'agent' | 'cell';

/** The query params the insights read sends for these filters. */
export function filterParams(filters: Filters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value === null) continue;
    out[key === 'agent' ? 'agent_type' : key] = value;
  }
  // A tool agent means nothing without its tool.
  if (out.tool === undefined) delete out.tool_agent;
  return out;
}

/** The address change that clears every filter. */
export const noFilters = (): Filters => Object.fromEntries(FILTER_KEYS.map((key) => [key, null])) as unknown as Filters;

export const hasFilters = (filters: Filters) => FILTER_KEYS.some((key) => filters[key] !== null);

/** A cell's tool agent: `main` for the main agent, which has no type. */
export const toolAgentOf = (type: string | null) => type ?? MAIN_AGENT_FILTER;
