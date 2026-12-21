import {
  type KeybindingCommand,
  type ProjectSearchMatch,
  SESSION_JUMP_COMMANDS,
  SessionKind,
} from '@ops-console/shared';
import {
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { Spinner } from '../components/ui/button';
import { COMMAND_PALETTE_ATTR, useCommand, useShortcutLabel } from '../keybindings/commands';
import { isMacPlatform } from '../keybindings/match';
import { type ProjectSearchOptions, useMessageSearch, useProjectSearch } from '../lib/palette-queries';
import { useFileMenu, useOpenFile, useRepoSessions, useRepos } from '../lib/queries';
import { messageLink } from '../workspace/links';
import { CustomSnoozeDialog, GroupDialog, useLifecycleAct } from '../workspace/session-lifecycle';
import { CHANGE_THEME, FORWARDED_PORTS, NEW_SESSION_IN, useActiveSessionId, usePaletteSources } from './palette-items';
import {
  buildNestedSearchItems,
  buildRootGroups,
  buildRows,
  filterGroups,
  findItem,
  type PaletteAction,
  type PaletteEntry,
  type PaletteGroup,
  type PaletteSearchState,
  type PaletteSubmenu,
  type PaletteView,
  placeholderOf,
  reducePaletteSearch,
  viewOf,
} from './palette-logic';
import { PaletteNotice, showPaletteNotice } from './palette-notice';
import { useRepoFlow } from './palette-repo-flows';
import { PALETTE_MESSAGE_LIMIT, type SearchRange } from './palette-search';
import {
  backToCommands,
  closePalette,
  openPaletteDialog,
  type PaletteIntent,
  returnFocus,
  setTypedQuery,
  togglePalette,
  toggleSearch,
  typedQuery,
  usePalette,
  usePaletteDialog,
} from './palette-store';

/**
 * The command palette (t3code's `CommandPalette`), on every page: `mod+k` opens its commands, `mod+p` Go to file and
 * `mod+shift+f` Search the Repo's files. A command that opens another view keeps it open; any other closes it and
 * gives focus back. The dialogs a Session's menu opens (Add to group, a custom Snooze) show once it has closed.
 */
export function CommandPalette() {
  const open = usePalette((state) => state.open);
  const mode = usePalette((state) => state.mode);
  const dialog = usePaletteDialog((state) => state.dialog);
  const act = useLifecycleAct();
  useCommand('commandPalette.toggle', togglePalette);
  useCommand('filePicker.toggle', () => toggleSearch('files', typedQuery()));
  useCommand('projectSearch.toggle', () => toggleSearch('content', typedQuery()));
  return (
    <>
      {open && <PaletteWindow mode={mode} />}
      <PaletteNotice />
      {dialog?.kind === 'group' && <GroupDialog sessions={[dialog.session]} onClose={() => openPaletteDialog(null)} />}
      {dialog?.kind === 'snooze' && (
        <CustomSnoozeDialog
          title={dialog.session.title}
          onCancel={() => openPaletteDialog(null)}
          onSnooze={(until) => {
            openPaletteDialog(null);
            void act(dialog.session, { action: 'snooze', until });
          }}
        />
      )}
    </>
  );
}

const LABELS = { command: 'Command palette', files: 'Go to file', content: "Search the Repo's files" } as const;

/**
 * The modal window: the page behind it is out of reach while it shows. Escape steps back out of a submenu, or from Go
 * to file and Search the Repo's files to the commands, and closes it from the commands; a held Escape does nothing
 * more. A click on the dimmed page closes it.
 */
function PaletteWindow({ mode }: { mode: 'command' | 'files' | 'content' }) {
  const box = useRef<HTMLDialogElement>(null);
  const escapeHandler = useRef<() => boolean>(() => false);
  const session = usePalette((state) => state.session);

  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      dialog.close();
      returnFocus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (event.repeat || event.nativeEvent.isComposing) return;
    if (mode !== 'command') backToCommands();
    else if (!escapeHandler.current()) closePalette();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape is handled on the dialog's keydown; the click is the backdrop
    <dialog
      ref={box}
      aria-label={LABELS[mode]}
      {...{ [COMMAND_PALETTE_ATTR]: 'true' }}
      data-palette-mode={mode}
      data-testid="command-palette"
      onCancel={(event) => event.preventDefault()}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) closePalette();
      }}
      className={`mx-auto mt-[12vh] mb-auto flex w-[min(40rem,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-line bg-popover p-0 text-text shadow-2xl backdrop:bg-scrim/35 ${mode === 'content' ? 'h-[min(34rem,76vh)]' : ''}`}
    >
      {mode === 'files' ? (
        <FilesView key={session} />
      ) : mode === 'content' ? (
        <ContentView key={session} />
      ) : (
        <CommandView key={session} escapeHandler={escapeHandler} />
      )}
    </dialog>
  );
}

/** The palette's search field, with what the view it is in shows before it. */
function PaletteInput({
  value,
  onChange,
  onKeyDown,
  placeholder,
  label,
  listId,
  activeId,
  disabled = false,
  before,
  after,
}: {
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder: string;
  label: string;
  listId: string;
  activeId: string | null;
  disabled?: boolean;
  before?: ReactNode;
  after?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-3">
      {before}
      <input
        // biome-ignore lint/a11y/noAutofocus: the palette opens to type in
        autoFocus
        role="combobox"
        aria-label={label}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId ?? undefined}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1 bg-transparent py-3 text-sm outline-none placeholder:text-neutral-600 disabled:opacity-60"
      />
      {after}
    </div>
  );
}

const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border border-b-2 border-divider bg-card px-1 font-mono text-[10px] text-neutral-700">
    {children}
  </kbd>
);

/** The keys the view answers, at its foot. */
function Footer({
  action,
  back = false,
  escapeLabel,
  trailing,
}: {
  action?: string;
  back?: boolean;
  escapeLabel: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-surface/40 px-3 py-2 text-[11px] text-neutral-700">
      <span className="flex items-center gap-1">
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd> Navigate
      </span>
      {action && (
        <span className="flex items-center gap-1">
          <Kbd>Enter</Kbd> {action}
        </span>
      )}
      {back && (
        <span className="flex items-center gap-1">
          <Kbd>Backspace</Kbd> Back
        </span>
      )}
      <span className="flex items-center gap-1">
        <Kbd>Esc</Kbd> {escapeLabel}
      </span>
      {trailing && <span className="ml-auto flex items-center gap-1.5">{trailing}</span>}
    </div>
  );
}

/** `text` with its matched ranges in bold. */
function Highlighted({ text, ranges }: { text: string; ranges?: readonly SearchRange[] }) {
  if (!ranges || ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end } of [...ranges].sort((left, right) => left.start - right.start)) {
    if (start < at) continue;
    if (at < start) parts.push(text.slice(at, start));
    parts.push(
      <strong key={start} className="font-semibold text-text">
        {text.slice(start, end)}
      </strong>,
    );
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function ShortcutLabel({ command }: { command: KeybindingCommand }) {
  const label = useShortcutLabel(command);
  return label ? <Kbd>{label}</Kbd> : null;
}

const optionId = (listId: string, value: string) => `${listId}-${value.replace(/[^\w-]/g, '_')}`;

/** One row: its icon, title and what it says below or beside it, then its time, key and a chevron for a submenu. */
function PaletteRowView({
  item,
  id,
  active,
  onRun,
  onHover,
}: {
  item: PaletteEntry;
  id: string;
  active: boolean;
  onRun: (item: PaletteEntry) => void;
  onHover: (value: string) => void;
}) {
  const below = item.snippet ?? (item.descriptionBelow || item.disabled ? item.description : undefined);
  const beside = item.snippet === undefined && !below ? item.description : undefined;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox's keys pick the row
    // biome-ignore lint/a11y/useFocusableInteractive: the combobox keeps focus and points at the row with aria-activedescendant
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={item.disabled || undefined}
      aria-checked={item.kind === 'action' && item.checked !== undefined ? item.checked : undefined}
      data-value={item.value}
      onMouseMove={() => {
        if (!active && !item.disabled) onHover(item.value);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onRun(item)}
      className={`flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm ${item.disabled ? 'opacity-60' : ''} ${active ? 'bg-accent-100 text-accent-900' : 'text-text'}`}
    >
      {item.icon && (
        <span className="flex size-4 flex-none items-center justify-center text-neutral-700">{item.icon}</span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">
            <Highlighted text={item.title} ranges={item.ranges} />
          </span>
          {beside && <span className="max-w-[45%] flex-none truncate text-xs text-neutral-700">{beside}</span>}
        </span>
        {below && <span className="truncate text-xs text-neutral-700">{below}</span>}
      </span>
      {item.trailing && <span className="flex-none text-xs text-neutral-700">{item.trailing}</span>}
      {item.timestamp && (
        <span className="min-w-8 flex-none text-right text-xs text-neutral-700 tabular-nums">{item.timestamp}</span>
      )}
      {item.keyHint && <Kbd>{item.keyHint}</Kbd>}
      {item.shortcutCommand && <ShortcutLabel command={item.shortcutCommand} />}
      {item.kind === 'submenu' && (
        <span aria-hidden className="flex-none -rotate-90 text-neutral-700">
          ›
        </span>
      )}
    </div>
  );
}

/** The rows of a view under their group names, the highlighted one kept in sight. */
function PaletteList({
  groups,
  listId,
  active,
  onRun,
  onHover,
  empty,
}: {
  groups: readonly PaletteGroup[];
  listId: string;
  active: string | null;
  onRun: (item: PaletteEntry) => void;
  onHover: (value: string) => void;
  empty: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { rows } = useMemo(() => buildRows(groups), [groups]);
  useEffect(() => {
    if (active === null) return;
    list.current?.querySelector(`#${CSS.escape(optionId(listId, active))}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);
  return (
    <div
      ref={list}
      id={listId}
      role="listbox"
      aria-label="Results"
      className="max-h-[min(28rem,60vh)] min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
    >
      {rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-neutral-700">{empty}</div>
      ) : (
        rows.map((row) =>
          row.kind === 'label' ? (
            <div
              key={row.key}
              role="presentation"
              className={`px-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-neutral-600 uppercase ${row.first ? 'pt-0.5' : 'pt-3'}`}
            >
              {row.label}
            </div>
          ) : (
            <PaletteRowView
              key={row.key}
              id={optionId(listId, row.item.value)}
              item={row.item}
              active={row.item.value === active}
              onRun={onRun}
              onHover={onHover}
            />
          ),
        )
      )}
    </div>
  );
}

/** Runs a `session.jump` key on the row it numbers while the palette is open. */
function JumpKey({ command, onJump }: { command: KeybindingCommand; onJump: (command: KeybindingCommand) => boolean }) {
  useCommand(command, () => (onJump(command) ? undefined : false));
  return null;
}

/** The submenu a stack entry names, as the console knows it now: its rows follow what changed since it opened. */
function liveSubmenu(entries: readonly PaletteEntry[], value: string): PaletteSubmenu | null {
  for (const entry of entries) {
    if (entry.kind !== 'submenu') continue;
    if (entry.value === value) return entry;
    for (const group of entry.groups) {
      const found = liveSubmenu(group.items, value);
      if (found) return found;
    }
  }
  return null;
}

const INTENT_VIEWS: Record<string, string> = {
  'new-session-in': NEW_SESSION_IN,
  'change-theme': CHANGE_THEME,
  'forwarded-ports': FORWARDED_PORTS,
};

function initialState(intent: PaletteIntent | null): PaletteSearchState {
  if (intent?.kind === 'search') return { query: intent.query, views: [] };
  const value = intent ? INTENT_VIEWS[intent.kind] : undefined;
  if (!value) return { query: '', views: [] };
  return { query: '', views: [{ view: { value, title: '', groups: [] }, parentQuery: '' }] };
}

/** The palette's commands: actions, Sessions, Repos, settings and the messages of Sessions, searched as one. */
function CommandView({ escapeHandler }: { escapeHandler: MutableRefObject<() => boolean> }) {
  const navigate = useNavigate();
  const intent = usePalette((state) => state.intent);
  const [state, dispatch] = useReducer(reducePaletteSearch, intent, initialState);
  const { query } = state;
  const [highlight, setHighlight] = useState<string | null>(null);
  const listId = useId();
  const sources = usePaletteSources(query, true);
  const sessions = useRepoSessions();
  const repos = useRepos();

  const stacked = state.views.at(-1)?.view ?? null;
  const top: PaletteView | null = stacked
    ? (() => {
        const live = liveSubmenu(sources.actions, stacked.value);
        return live ? viewOf(live) : stacked.groups.length > 0 || stacked.flow ? stacked : null;
      })()
    : null;
  const setQuery = (next: string) => {
    setHighlight(null);
    dispatch({ type: 'query', query: next });
  };
  const flow = useRepoFlow(top?.flow ?? null, query, setQuery);

  useEffect(() => setTypedQuery(state.views.length === 0 ? query : ''), [query, state.views.length]);
  // A submenu the intent named that does not exist now (no Session open for Forwarded ports) leaves the commands.
  useEffect(() => {
    if (stacked && top === null && stacked.groups.length === 0) dispatch({ type: 'reset' });
  }, [stacked, top]);

  const atRoot = top === null;
  const messageQuery = atRoot && !query.startsWith('>') ? query : '';
  const messages = useMessageSearch(messageQuery);
  const messageRows = useMemo((): PaletteAction[] => {
    if (messageQuery.trim().length < 3) return [];
    const byId = new Map((sessions.data ?? []).map((session) => [session.id, session]));
    const repoNames = new Map((repos.data?.data ?? []).map((repo) => [repo.id, repo.name]));
    const seen = new Set<string>();
    const rows: PaletteAction[] = [];
    for (const match of messages.data?.matches ?? []) {
      const session = byId.get(match.session_id);
      if (!session || seen.has(session.id)) continue;
      seen.add(session.id);
      rows.push({
        kind: 'action',
        value: `session:${session.id}`,
        title: session.title,
        description: session.repo_id ? (repoNames.get(session.repo_id) ?? 'No Repo') : 'No Repo',
        snippet: `${match.source === 'user' ? 'You' : 'Agent'}: ${match.snippet}`,
        searchTerms: [session.title],
        run: () => navigate(messageLink(match.session_id, match.message_id)),
      });
      if (rows.length >= PALETTE_MESSAGE_LIMIT) break;
    }
    return rows;
  }, [messageQuery, messages.data, sessions.data, repos.data, navigate]);

  const rootGroups = buildRootGroups(sources.actions, sources.recent);
  const nested = buildNestedSearchItems(sources.actions, query.startsWith('>') ? query.slice(1) : query);
  const groups: PaletteGroup[] = top?.flow
    ? flow.groups
    : filterGroups({
        groups: top ? top.groups : rootGroups,
        query,
        inSubmenu: top !== null,
        all: { rootGroups, nested },
        sessions: sources.sessions,
        repos: sources.repos,
        settings: sources.settings,
        messages: messageRows,
      });
  const { values } = buildRows(groups);
  const active = highlight !== null && values.includes(highlight) ? highlight : (values[0] ?? null);

  escapeHandler.current = () => {
    if (state.views.length === 0) return false;
    setHighlight(null);
    dispatch({ type: 'back' });
    return true;
  };

  const run = (item: PaletteEntry | null) => {
    if (!item || item.disabled) return;
    if (item.kind === 'submenu') {
      setHighlight(null);
      dispatch({ type: 'push', view: viewOf(item) });
      return;
    }
    if (!item.keepOpen) closePalette();
    Promise.resolve()
      .then(item.run)
      .catch((error: unknown) =>
        showPaletteNotice(`Couldn't run the command: ${error instanceof Error ? error.message : String(error)}`, true),
      );
  };

  const onJump = (command: KeybindingCommand) => {
    for (const group of groups)
      for (const item of group.items)
        if (item.shortcutCommand === command && !item.disabled && SESSION_JUMP_COMMANDS.includes(command as never)) {
          run(item);
          return true;
        }
    return false;
  };

  const move = (by: 1 | -1) => {
    if (values.length === 0) return;
    const at = active === null ? -1 : values.indexOf(active);
    setHighlight(values[(at + by + values.length) % values.length] ?? null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const mod = isMacPlatform() ? event.metaKey : event.ctrlKey;
    if (event.key === 'Enter' && mod && flow.submit) {
      event.preventDefault();
      flow.submit();
      return;
    }
    if (event.key === 'Tab' && !event.shiftKey && flow.complete) {
      const completed = flow.complete(active);
      if (completed !== null) {
        event.preventDefault();
        setQuery(completed);
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Home' || event.key === 'End') {
      if (values.length === 0) return;
      event.preventDefault();
      setHighlight((event.key === 'Home' ? values[0] : values.at(-1)) ?? null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(findItem(groups, active));
    } else if (event.key === 'Backspace' && query === '' && state.views.length > 0 && !event.repeat) {
      event.preventDefault();
      setHighlight(null);
      dispatch({ type: 'back' });
    }
  };

  const actionsOnly = query.startsWith('>');
  return (
    <>
      {SESSION_JUMP_COMMANDS.map((command) => (
        <JumpKey key={command} command={command} onJump={onJump} />
      ))}
      <PaletteInput
        value={query}
        onChange={setQuery}
        onKeyDown={onKeyDown}
        placeholder={top?.flow ? flow.placeholder : placeholderOf('command', top !== null)}
        label={top ? top.title : 'Search commands'}
        listId={listId}
        activeId={active === null ? null : optionId(listId, active)}
        before={
          top && (
            <span className="flex-none rounded-md bg-accent-100 px-1.5 py-0.5 text-xs font-semibold text-accent-900">
              {top.title}
            </span>
          )
        }
        after={messages.isFetching && messageQuery.trim().length >= 3 ? <Spinner /> : undefined}
      />
      <PaletteList
        groups={groups}
        listId={listId}
        active={active}
        onRun={run}
        onHover={setHighlight}
        empty={actionsOnly ? 'No matching actions.' : 'No matching commands, Repos or Sessions.'}
      />
      <Footer
        action={findItem(groups, active)?.kind === 'submenu' ? 'Open' : 'Run'}
        back={state.views.length > 0}
        escapeLabel={state.views.length > 0 ? 'Back' : 'Close'}
      />
    </>
  );
}

/** The open Session when it works in a Repo: Go to file and Search the Repo's files read its folder. */
function useRepoSession() {
  const id = useActiveSessionId();
  const sessions = useRepoSessions();
  const repos = useRepos();
  const session = sessions.data?.find((one) => one.id === id) ?? null;
  if (!session || session.kind !== SessionKind.Repo) return null;
  const repo = repos.data?.data.find((one) => one.id === session.repo_id);
  return { id: session.id, repoName: repo?.name ?? 'Repo' };
}

/** Go to file: the files of the open Session's folder by name; Enter opens one in the editor. */
function FilesView() {
  const target = useRepoSession();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  const listId = useId();
  const menu = useFileMenu(target?.id ?? '', query, target !== null);
  const openFile = useOpenFile(target?.id ?? '');
  const items = (menu.data?.items ?? []).map(
    (file): PaletteAction => ({
      kind: 'action',
      value: `file:${file.path}`,
      title: file.name,
      description: file.dir || undefined,
      descriptionBelow: true,
      searchTerms: [file.name, file.path],
      ranges: nameRanges(file.name, query),
      run: () =>
        openFile.mutate(
          { path: file.path, repoId: null },
          { onError: (error) => showPaletteNotice(error.message, true) },
        ),
    }),
  );
  const groups: PaletteGroup[] =
    items.length > 0 ? [{ value: 'files', label: target?.repoName ?? 'Files', items }] : [];
  const values = items.map((item) => item.value);
  const active = highlight !== null && values.includes(highlight) ? highlight : (values[0] ?? null);
  const pending = menu.isFetching;
  const empty = !target
    ? 'Open a Session in a Repo to search its files.'
    : menu.isError
      ? menu.error.message
      : pending
        ? query.trim()
          ? 'Searching the files…'
          : 'Listing the files…'
        : query.trim()
          ? 'No matching files.'
          : 'No files found.';
  const run = (item: PaletteEntry | null) => {
    if (!item || item.kind !== 'action') return;
    closePalette();
    void item.run();
  };
  return (
    <>
      <PaletteInput
        value={query}
        onChange={(next) => {
          setHighlight(null);
          setQuery(next);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (values.length === 0) return;
            const at = active === null ? -1 : values.indexOf(active);
            const by = event.key === 'ArrowDown' ? 1 : -1;
            setHighlight(values[(at + by + values.length) % values.length] ?? null);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            run(findItem(groups, active));
          }
        }}
        placeholder={target ? 'Search files…' : 'Open a Session in a Repo first'}
        label="Go to file"
        listId={listId}
        activeId={active === null ? null : optionId(listId, active)}
        disabled={!target}
      />
      <PaletteList groups={groups} listId={listId} active={active} onRun={run} onHover={setHighlight} empty={empty} />
      <Footer
        action="Open file"
        escapeLabel="Back"
        trailing={
          pending && items.length > 0 ? (
            <>
              <Spinner /> Searching…
            </>
          ) : undefined
        }
      />
    </>
  );
}

/** Where a file's name holds the query, any case, to show it in bold. */
function nameRanges(name: string, query: string): SearchRange[] | undefined {
  const typed = query.trim().toLowerCase();
  if (!typed) return undefined;
  const at = name.toLowerCase().indexOf(typed);
  return at < 0 ? undefined : [{ start: at, end: at + typed.length }];
}

/** Whether `text` reads as a regular expression; Use regular expression asks nothing until it does. */
function isRegex(text: string): boolean {
  try {
    new RegExp(text);
    return true;
  } catch {
    return false;
  }
}

/** Where a matched line holds the query, for its bold part. */
function lineRange(match: ProjectSearchMatch, query: string, options: ProjectSearchOptions): SearchRange | null {
  if (options.regex) {
    const found = new RegExp(query, options.caseSensitive ? '' : 'i').exec(match.text);
    return found ? { start: found.index, end: found.index + found[0].length } : null;
  }
  const text = options.caseSensitive ? match.text : match.text.toLowerCase();
  const at = text.indexOf(options.caseSensitive ? query : query.toLowerCase());
  return at < 0 ? null : { start: at, end: at + query.length };
}

const OPTIONS: { key: keyof ProjectSearchOptions; label: string; glyph: ReactNode }[] = [
  { key: 'caseSensitive', label: 'Match case', glyph: 'Aa' },
  { key: 'wholeWord', label: 'Match whole word', glyph: <span className="underline underline-offset-2">ab</span> },
  { key: 'regex', label: 'Use regular expression', glyph: '.*' },
];

/**
 * Search the Repo's files: the lines of the open Session's folder that hold the query, by file, with Match case,
 * Match whole word and Use regular expression. Arrows pick a line; Enter opens its file in the editor.
 */
function ContentView() {
  const target = useRepoSession();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<ProjectSearchOptions>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  const [selected, setSelected] = useState(0);
  const typed = query.trim();
  const invalid = options.regex && typed.length > 0 && !isRegex(typed);
  const search = useProjectSearch(target?.id ?? null, query, options, !invalid);
  const openFile = useOpenFile(target?.id ?? '');
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const matches = typed.length >= 2 && !invalid ? (search.data?.matches ?? []) : [];
  const [resultsFor, setResultsFor] = useState(matches);
  if (resultsFor !== matches) {
    setResultsFor(matches);
    setSelected(0);
  }
  const files = new Map<string, { match: ProjectSearchMatch; index: number }[]>();
  matches.forEach((match, index) => {
    const rows = files.get(match.path) ?? [];
    rows.push({ match, index });
    files.set(match.path, rows);
  });
  const open = (match: ProjectSearchMatch | undefined) => {
    if (!match || search.isFetching) return;
    closePalette();
    openFile.mutate(
      { path: match.path, repoId: null, line: match.line },
      { onError: (error) => showPaletteNotice(error.message, true) },
    );
  };
  useEffect(() => {
    list.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const status = !target
    ? null
    : invalid
      ? 'Invalid regular expression'
      : search.isFetching && typed.length >= 2
        ? 'Searching…'
        : search.isError
          ? search.error.message
          : typed.length >= 2 && search.data
            ? `${matches.length}${search.data.truncated ? '+' : ''} result${matches.length === 1 ? '' : 's'} in ${files.size} file${files.size === 1 ? '' : 's'}`
            : null;
  return (
    <>
      <PaletteInput
        value={query}
        onChange={setQuery}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length > 0) {
            event.preventDefault();
            const by = event.key === 'ArrowDown' ? 1 : -1;
            setSelected((now) => (now + by + matches.length) % matches.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            open(matches[selected]);
          }
        }}
        placeholder={target ? `Search in ${target.repoName}` : 'Open a Session in a Repo first'}
        label={target ? `Search the files of ${target.repoName}` : "Search the Repo's files"}
        listId={listId}
        activeId={matches.length > 0 ? `${listId}-${selected}` : null}
        disabled={!target}
        after={
          <span className="flex flex-none items-center gap-0.5 rounded-lg border border-line p-0.5">
            {OPTIONS.map((option) => (
              <button
                key={option.key}
                type="button"
                aria-label={option.label}
                aria-pressed={options[option.key]}
                title={option.label}
                disabled={!target}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOptions((now) => ({ ...now, [option.key]: !now[option.key] }))}
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${options[option.key] ? 'bg-accent-100 text-accent-900' : 'text-neutral-700 hover:bg-surface'}`}
              >
                {option.glyph}
              </button>
            ))}
          </span>
        }
      />
      {status && (
        <div
          aria-live="polite"
          className={`flex h-8 flex-none items-center gap-2 border-b border-line px-3 text-xs ${invalid || search.isError ? 'text-accent-700' : 'text-neutral-700'}`}
        >
          {search.isFetching && !invalid && <Spinner />}
          {status}
        </div>
      )}
      <div ref={list} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto py-1">
        {matches.length === 0 ? (
          <div className="flex h-full items-center justify-center px-6 py-10 text-center text-sm text-neutral-700">
            {!target
              ? 'Open a Session in a Repo to search its files.'
              : typed.length < 2
                ? 'Type to search across the Repo.'
                : !search.isFetching && !search.isError && !invalid
                  ? 'No results found.'
                  : null}
          </div>
        ) : (
          [...files].map(([file, rows]) => {
            const cut = file.lastIndexOf('/');
            return (
              <section key={file} className="pb-1">
                <div className="sticky top-0 z-10 flex h-7 items-center gap-2 bg-popover/95 px-3 text-xs">
                  <span className="font-semibold text-text">{file.slice(cut + 1)}</span>
                  {cut > 0 && <span className="min-w-0 truncate text-neutral-700">{file.slice(0, cut)}</span>}
                  <span className="ml-auto rounded-full bg-surface px-1.5 text-[10px] text-neutral-700 tabular-nums">
                    {rows.length}
                  </span>
                </div>
                {rows.map(({ match, index }) => {
                  const range = lineRange(match, typed, options);
                  return (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox's keys pick the line
                    // biome-ignore lint/a11y/useFocusableInteractive: the combobox keeps focus and points at the line with aria-activedescendant
                    <div
                      key={`${match.line}:${match.column}`}
                      id={`${listId}-${index}`}
                      role="option"
                      aria-selected={index === selected}
                      data-index={index}
                      onMouseMove={() => index !== selected && setSelected(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => open(match)}
                      className={`mx-2 flex cursor-default items-baseline gap-3 rounded-md px-2 py-1 font-mono text-xs ${index === selected ? 'bg-accent-100 text-accent-900' : 'text-text'}`}
                    >
                      <span className="w-10 flex-none text-right text-neutral-700 tabular-nums">{match.line}</span>
                      <span className="min-w-0 truncate whitespace-pre">
                        <Highlighted text={match.text} ranges={range ? [range] : undefined} />
                      </span>
                    </div>
                  );
                })}
              </section>
            );
          })
        )}
      </div>
      <Footer action="Open file" escapeLabel="Back" />
    </>
  );
}
