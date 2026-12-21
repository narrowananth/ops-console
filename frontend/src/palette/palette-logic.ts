import { type KeybindingCommand, SESSION_JUMP_COMMANDS } from '@ops-console/shared';
import type { ReactNode } from 'react';
import {
  foldSearchQuery,
  isWholeNameMatch,
  PALETTE_SECONDARY_LIMIT,
  PALETTE_SESSION_LIMIT,
  rankSearchGroups,
  type SearchMatch,
  type SearchRange,
  type SessionSearchSubject,
  scoreSearchTerms,
  scoreSessionSearch,
} from './palette-search';

/** Recent Sessions listed with no query. */
export const RECENT_SESSION_LIMIT = 12;

/** What the palette searches: commands, then files by name, then the text inside the Repo's files. */
export type PaletteMode = 'command' | 'files' | 'content';

export type PaletteItem = {
  kind: 'action' | 'submenu';
  value: string;
  /** The name first, then keywords. */
  searchTerms: readonly string[];
  title: string;
  description?: string;
  /** Keeps a Session's Repo and branch, or a file's folder, on a line of their own. */
  descriptionBelow?: boolean;
  icon?: ReactNode;
  disabled?: boolean;
  /** The command whose shortcut the row shows. */
  shortcutCommand?: KeybindingCommand;
  /** A key the row's right shows that no command names, such as Mod+Enter. */
  keyHint?: string;
  /** Session rows rank by this, with recency, instead of by `searchTerms`. */
  sessionSearch?: SessionSearchSubject;
  /** A relative time on the right of a Session row. */
  timestamp?: string;
  /** Listed last in its group, and never decides where the group sits: the Session already open. */
  secondary?: boolean;
  /** Shown on the row's right, such as "Current" on the theme in use. */
  trailing?: string;
  /** Matched ranges of the title, set by a search. */
  ranges?: SearchRange[];
  /** A message snippet that matched, shown in place of the description. */
  snippet?: string;
};

export type PaletteAction = PaletteItem & {
  kind: 'action';
  /** The palette stays open after it runs: it opens another view of the palette. */
  keepOpen?: boolean;
  /** Set on toggles, read as `aria-checked`. */
  checked?: boolean;
  run: () => void | Promise<void>;
};

/** A submenu whose rows come from what is typed, not from a list: Add Repo's Local folder, Git URL and New Repo. */
export type PaletteFlow = 'browse' | 'clone' | 'new-repo';

export type PaletteSubmenu = PaletteItem & {
  kind: 'submenu';
  groups: readonly PaletteGroup[];
  initialQuery?: string;
  flow?: PaletteFlow;
};

export type PaletteEntry = PaletteAction | PaletteSubmenu;

export type PaletteGroup = { value: string; label: string; items: readonly PaletteEntry[] };

export type PaletteView = {
  value: string;
  title: string;
  groups: readonly PaletteGroup[];
  initialQuery?: string;
  flow?: PaletteFlow;
};

/** The query and the stack of submenus opened, each with the query it was opened from. */
export type PaletteSearchState = { query: string; views: { view: PaletteView; parentQuery: string }[] };

export type PaletteSearchAction =
  | { type: 'query'; query: string }
  | { type: 'push'; view: PaletteView }
  | { type: 'back' }
  | { type: 'reset'; query?: string };

export function reducePaletteSearch(state: PaletteSearchState, action: PaletteSearchAction): PaletteSearchState {
  switch (action.type) {
    case 'query':
      return { ...state, query: action.query };
    case 'push':
      return {
        query: action.view.initialQuery ?? '',
        views: [...state.views, { view: action.view, parentQuery: state.query }],
      };
    case 'back': {
      const parent = state.views.at(-1);
      return parent ? { query: parent.parentQuery, views: state.views.slice(0, -1) } : state;
    }
    case 'reset':
      return { query: action.query ?? '', views: [] };
  }
}

export const viewOf = (item: PaletteSubmenu): PaletteView => ({
  value: item.value,
  title: item.title,
  groups: item.groups,
  ...(item.initialQuery === undefined ? {} : { initialQuery: item.initialQuery }),
  ...(item.flow === undefined ? {} : { flow: item.flow }),
});

/** Numbers the first nine rows with the `session.jump` shortcuts: while the palette is open, they pick these rows. */
export function numberItems<T extends PaletteItem>(items: readonly T[]): T[] {
  return items.map((item, index) => {
    const command = SESSION_JUMP_COMMANDS[index];
    if (command) return { ...item, shortcutCommand: command };
    const { shortcutCommand: _dropped, ...rest } = item;
    return rest as T;
  });
}

export function buildRootGroups(actions: readonly PaletteEntry[], recent: readonly PaletteAction[]): PaletteGroup[] {
  const groups: PaletteGroup[] = [];
  if (actions.length > 0) groups.push({ value: 'actions', label: 'Actions', items: actions });
  if (recent.length > 0) groups.push({ value: 'recent-sessions', label: 'Recent Sessions', items: recent });
  return groups;
}

/** Every option inside a submenu as one row of the root search: "New Session in ops-console", "Change theme: Dark". */
export function buildNestedSearchItems(items: readonly PaletteEntry[], query: string): PaletteAction[] {
  const topLevel = new Set(items.map((item) => item.title));
  const folded = foldSearchQuery(query);
  return items.flatMap((parent) => {
    if (parent.kind !== 'submenu') return [];
    const stem = parent.title.replace(/(\.\.\.|…)$/u, '');
    // A query that only names the submenu ("new session in") wants the submenu row itself.
    if (foldSearchQuery(stem).startsWith(folded)) return [];
    const prefix = stem === parent.title ? `${stem}: ` : `${stem.trimEnd()} `;
    return parent.groups.flatMap((group) =>
      group.items.flatMap((child) => {
        if (child.kind !== 'action') return [];
        const title = `${prefix}${child.title}`;
        if (topLevel.has(title)) return [];
        // Only the combined title: a child keyword like "theme" would list every theme.
        return [{ ...child, title, searchTerms: [title] }];
      }),
    );
  });
}

function scoreItem(item: PaletteEntry, query: string, now: number, options: { typos: boolean }): SearchMatch | null {
  const match = item.sessionSearch
    ? scoreSessionSearch(query, item.sessionSearch, now, options)
    : scoreSearchTerms(
        query,
        item.title === item.searchTerms[0] ? item.searchTerms : [item.title, ...item.searchTerms],
        options,
      );
  // A row listed last in its group does not decide where the group sits.
  return match && item.secondary ? { ...match, groupQuality: 0 } : match;
}

export type FilterInput = {
  groups: readonly PaletteGroup[];
  query: string;
  inSubmenu: boolean;
  /** Submenu options join the root search; a submenu with no match falls back to it. */
  all?: { rootGroups: readonly PaletteGroup[]; nested: readonly PaletteAction[] };
  sessions: readonly PaletteAction[];
  repos: readonly PaletteAction[];
  settings?: readonly PaletteAction[];
  /** Sessions whose messages match, best first; Sessions already listed are skipped. */
  messages?: readonly PaletteAction[];
  now?: number;
};

/**
 * The groups a query shows. `>` keeps only the actions. With no query the root shows its actions and recent Sessions;
 * a query searches the actions, the options inside submenus, the Sessions, the Repos and the settings, ranked by
 * match class. Equal classes put commands before Sessions, so "new" runs "New Session". Beside matching Sessions,
 * other groups show their best three rows.
 */
export function filterGroups(input: FilterInput): PaletteGroup[] {
  if (input.all && input.inSubmenu) {
    const { all, ...scopedInput } = input;
    const scoped = filterGroups(scopedInput);
    if (scoped.length > 0 || input.query.trim() === '') return scoped;
    return filterGroups({ ...input, groups: all.rootGroups, inSubmenu: false });
  }
  const actionsOnly = input.query.startsWith('>');
  const searchQuery = actionsOnly ? input.query.slice(1) : input.query;
  const normalized = foldSearchQuery(searchQuery);
  if (normalized.length === 0) {
    return actionsOnly ? input.groups.filter((group) => group.value === 'actions') : [...input.groups];
  }
  let base = [...input.groups];
  if (actionsOnly) base = base.filter((group) => group.value === 'actions');
  else if (!input.inSubmenu) base = base.filter((group) => group.value !== 'recent-sessions');
  const everything = !input.inSubmenu && !actionsOnly;
  const searchable: { group: PaletteGroup; items: readonly PaletteEntry[] }[] = base.map((group) => ({
    group,
    items: group.items,
  }));
  if (everything) {
    const extra: PaletteGroup[] = [
      { value: 'nested-search', label: 'Suggestions', items: input.all?.nested ?? [] },
      { value: 'sessions-search', label: 'Sessions', items: input.sessions },
      { value: 'repos-search', label: 'Repos', items: input.repos },
      { value: 'settings-search', label: 'Settings', items: input.settings ?? [] },
    ];
    for (const group of extra) if (group.items.length > 0) searchable.push({ group, items: group.items });
  }
  const now = input.now ?? Date.now();
  const ranked = rankSearchGroups(searchable, (item, options) => scoreItem(item, normalized, now, options));
  const sessionsMatch = ranked.some(({ group }) => group.value === 'sessions-search');
  const groups: PaletteGroup[] = [];
  for (const { group, ranked: entries } of ranked) {
    const limit =
      group.value === 'sessions-search'
        ? PALETTE_SESSION_LIMIT
        : group.value === 'nested-search' || (everything && sessionsMatch)
          ? PALETTE_SECONDARY_LIMIT
          : entries.length;
    // Secondary rows stay below the rest; the sort is stable, so score order holds.
    const items = entries
      .toSorted((left, right) => Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false))
      .slice(0, limit)
      .map(({ item, match }) => ({ ...item, ranges: match.ranges }));
    if (items.length > 0) groups.push({ ...group, items });
  }
  const messages = everything ? (input.messages ?? []) : [];
  if (messages.length === 0) return groups;
  const listed = new Set(groups.flatMap((group) => group.items.map((item) => item.value)));
  const others = messages.filter((item) => !listed.has(item.value));
  // A whole-name match leads; messages follow every name match.
  const leading = groups.filter((group) =>
    group.items.some((item) => isWholeNameMatch(scoreItem(item, normalized, now, { typos: false })?.quality ?? 0)),
  );
  const rest = groups.filter((group) => !leading.includes(group));
  return [
    ...leading,
    ...rest,
    ...(others.length > 0 ? [{ value: 'session-messages', label: 'In messages', items: others }] : []),
  ];
}

export type PaletteRow =
  | { kind: 'label'; key: string; label: string; first: boolean }
  | { kind: 'item'; key: string; item: PaletteEntry; itemIndex: number | null };

/** The rows the list draws, and the values of the rows the keyboard can reach, in order. */
export function buildRows(groups: readonly PaletteGroup[]): { rows: PaletteRow[]; values: string[] } {
  const rows: PaletteRow[] = [];
  const values: string[] = [];
  for (const group of groups) {
    if (group.label)
      rows.push({ kind: 'label', key: `group:${group.value}`, label: group.label, first: rows.length === 0 });
    for (const item of group.items) {
      const itemIndex = item.disabled ? null : values.length;
      if (itemIndex !== null) values.push(item.value);
      rows.push({ kind: 'item', key: `${group.value}:${item.value}`, item, itemIndex });
    }
  }
  return { rows, values };
}

export function findItem(groups: readonly PaletteGroup[], value: string | null): PaletteEntry | null {
  if (value === null) return null;
  for (const group of groups) for (const item of group.items) if (item.value === value && !item.disabled) return item;
  return null;
}

export function placeholderOf(mode: PaletteMode, inSubmenu: boolean): string {
  if (mode === 'files') return 'Go to a file by name';
  if (mode === 'content') return "Search the Repo's files";
  return inSubmenu ? 'Search…' : 'Search commands, Repos and Sessions…';
}

/** `3m`, `2h`, `5d`, `4w`: how long ago, short enough for a row's right edge. */
export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  return weeks < 52 ? `${weeks}w` : `${Math.floor(days / 365)}y`;
}
