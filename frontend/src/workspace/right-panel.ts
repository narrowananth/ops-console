import { z } from 'zod';
import { readStored, setStored, useStored } from '../lib/remember';

/**
 * One tab of a Session's right panel (t3code's right panel tabs): the Session panel, the Diff panel, the Browser
 * panel, the Files list, the terminals, a side chat, or one file of the Session's folder.
 */
export const panelTabSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session') }),
  z.object({ kind: z.literal('diff') }),
  z.object({ kind: z.literal('browser') }),
  z.object({ kind: z.literal('files') }),
  z.object({ kind: z.literal('terminal') }),
  z.object({ kind: z.literal('side'), id: z.string() }),
  z.object({
    kind: z.literal('file'),
    path: z.string(),
    repo_id: z.string().nullable(),
    line: z.number().int().nullable(),
  }),
]);
export type PanelTab = z.infer<typeof panelTabSchema>;
export type PanelKind = PanelTab['kind'];

/** What `view.reopenClosed` brings back, newest last: a tab, or a Browser panel tab by its address. */
const closedSchema = z.union([z.object({ tab: panelTabSchema }), z.object({ url: z.string() })]);
export type ClosedEntry = z.infer<typeof closedSchema>;

const stateSchema = z.object({
  tabs: z.array(panelTabSchema),
  /** The tab shown; null while the panel is closed. */
  active: z.string().nullable(),
  /** The tab the panel shows when it opens again. */
  last: z.string().nullable(),
  closed: z.array(closedSchema),
});
export type PanelState = z.infer<typeof stateSchema>;

/** Closed tabs a Session keeps to reopen, as t3code keeps its closed views. */
export const MAX_CLOSED = 20;

/** A tab's identity in the strip: one of each surface, one per side chat and per file. */
export function tabKey(tab: PanelTab): string {
  if (tab.kind === 'side') return `side:${tab.id}`;
  if (tab.kind === 'file') return `file:${tab.repo_id ?? ''}:${tab.path}`;
  return tab.kind;
}

export const panelStateKey = (sessionId: string) => `workspace.right-panel.${sessionId}`;

/**
 * The panel a Session opens with before it has one of its own: the surface the operator last left open in any
 * Session, as the console kept one choice for every Session before its panel had tabs.
 */
export const LAST_SURFACE = {
  key: 'workspace.right-panel-last',
  schema: z.enum(['session', 'diff', 'browser', 'files', 'none']),
};

function firstPanel(): PanelState {
  const legacy = (key: string, fallback: boolean) => readStored(key, z.boolean(), fallback);
  const last = readStored(
    LAST_SURFACE.key,
    LAST_SURFACE.schema,
    legacy('workspace.session-browser-open', false)
      ? 'browser'
      : legacy('workspace.session-diff-open', false)
        ? 'diff'
        : legacy('workspace.session-panel-open', true)
          ? 'session'
          : 'none',
  );
  if (last === 'none') return { tabs: [{ kind: 'session' }], active: null, last: 'session', closed: [] };
  const tabs: PanelTab[] = last === 'session' ? [{ kind: 'session' }] : [{ kind: 'session' }, { kind: last }];
  return { tabs, active: last, last, closed: [] };
}

/** The Session's right panel, kept per Session in this browser, and the changes the strip and the commands make. */
export function useRightPanel(sessionId: string) {
  const key = panelStateKey(sessionId);
  const [state, setState] = useStored(key, stateSchema, EMPTY);
  // A Session with nothing kept yet starts from the operator's last choice, read once.
  const current = state === EMPTY ? firstPanel() : state;
  const update = (change: (now: PanelState) => PanelState) =>
    setState((now) => {
      const next = change(now === EMPTY ? firstPanel() : now);
      const kind = next.tabs.find((tab) => tabKey(tab) === next.active)?.kind;
      writeLast(kind === undefined ? 'none' : kind === 'side' || kind === 'file' || kind === 'terminal' ? null : kind);
      return next;
    });
  return { state: current, ...panelActions(update) };
}

/** Writes the surface a new Session opens with; null leaves the last one. */
function writeLast(kind: 'session' | 'diff' | 'browser' | 'files' | 'none' | null) {
  if (kind === null) return;
  setStored(LAST_SURFACE.key, LAST_SURFACE.schema, 'session', kind);
}

/** Opens `tab` in the Session's panel from outside its view, as Ask in side chat does before the Session shows. */
export function showInPanel(sessionId: string, tab: PanelTab): void {
  setStored(panelStateKey(sessionId), stateSchema, EMPTY, (now) => openTab(now === EMPTY ? firstPanel() : now, tab));
}

const EMPTY: PanelState = { tabs: [], active: null, last: null, closed: [] };

function openTab(now: PanelState, tab: PanelTab): PanelState {
  const key = tabKey(tab);
  const at = now.tabs.findIndex((one) => tabKey(one) === key);
  // A file opened again at another line keeps its place and takes the new line.
  const tabs = at === -1 ? [...now.tabs, tab] : now.tabs.map((one, index) => (index === at ? tab : one));
  return { ...now, tabs, active: key, last: key };
}

function closeTab(now: PanelState, key: string): PanelState {
  const at = now.tabs.findIndex((one) => tabKey(one) === key);
  const tab = now.tabs[at];
  if (tab === undefined) return now;
  const tabs = now.tabs.filter((_, index) => index !== at);
  const neighbour = tabs[Math.min(at, tabs.length - 1)];
  const active = now.active === key ? (neighbour ? tabKey(neighbour) : null) : now.active;
  return {
    tabs,
    active,
    last: active ?? (neighbour ? tabKey(neighbour) : null),
    closed: [...now.closed, { tab }].slice(-MAX_CLOSED),
  };
}

function panelActions(update: (change: (now: PanelState) => PanelState) => void) {
  return {
    /** Shows `tab`, adding it to the strip when it is not there. */
    open: (tab: PanelTab) => update((now) => openTab(now, tab)),
    /** Shows the tab already in the strip under `key`. */
    select: (key: string) => update((now) => ({ ...now, active: key, last: key })),
    /** Closes one tab, keeping it to reopen. */
    close: (key: string) => update((now) => closeTab(now, key)),
    /** Closes every tab but `key`, or those after it. */
    closeOthers: (key: string, which: 'others' | 'right') =>
      update((now) => {
        const at = now.tabs.findIndex((one) => tabKey(one) === key);
        return now.tabs
          .filter((_, index) => (which === 'others' ? index !== at : index > at))
          .reduce<PanelState>((state, one) => closeTab(state, tabKey(one)), { ...now, active: key, last: key });
      }),
    /** Folds the panel away; its tabs stay for the next open. */
    hide: () => update((now) => ({ ...now, active: null })),
    /** Opens the panel on the tab it showed last, or the Session panel. */
    show: () =>
      update((now) => {
        const last = now.tabs.find((tab) => tabKey(tab) === now.last) ?? now.tabs[0];
        return last ? { ...now, active: tabKey(last), last: tabKey(last) } : openTab(now, { kind: 'session' });
      }),
    /** Shows `tab`, or folds the panel when `tab` is the one showing. */
    toggle: (tab: PanelTab) =>
      update((now) => (now.active === tabKey(tab) ? { ...now, active: null } : openTab(now, tab))),
    /** Remembers a Browser panel tab the operator closed, for `view.reopenClosed`. */
    rememberUrl: (url: string) => update((now) => ({ ...now, closed: [...now.closed, { url }].slice(-MAX_CLOSED) })),
    /** Takes the newest closed entry off the list; the caller opens it. */
    takeClosed: (at?: number) => {
      let taken: ClosedEntry | null = null;
      update((now) => {
        const index = at ?? now.closed.length - 1;
        taken = now.closed[index] ?? null;
        return taken === null ? now : { ...now, closed: now.closed.filter((_, one) => one !== index) };
      });
      return taken as ClosedEntry | null;
    },
  };
}

export type RightPanel = ReturnType<typeof useRightPanel>;
