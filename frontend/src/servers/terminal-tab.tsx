import type { Server, ServerTerminal } from '@ops-console/shared';
import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MenuButton, MenuHeading, MenuItem } from '../browser/menu-button';
import { TerminalFindBar } from '../browser/terminal-find-bar';
import { groupsOf, type SplitDirection } from '../browser/terminal-layout';
import { askFirst } from '../components/ui/ask-first';
import { Button, Spinner } from '../components/ui/button';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';
import { Empty } from '../components/ui/empty';
import { IconButton } from '../components/ui/icon-button';
import {
  ChevronIcon,
  ClearIcon,
  FindIcon,
  MaximizeIcon,
  PlusIcon,
  ReconnectIcon,
  RestoreIcon,
  SplitIcon,
  TerminalIcon,
  TrashIcon,
} from '../components/ui/icons';
import type { FindResults, TerminalControl } from '../components/ui/xterm-view';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { copyText } from '../lib/clipboard';
import { ascending } from '../lib/sort';
import { readConfirmations } from '../settings/general-preferences';
import { addressOf, askPath, Failure, isOnline } from './server-parts';
import { ServerScreen } from './server-screen';
import { type ShellTarget, targetName, useShells } from './shells';

/** What `ssh` exits with when the connection, not the shell, ended. */
const SSH_FAILED = 255;

const NO_RESULTS: FindResults = { index: 0, count: 0 };

/** A button's tip with its shortcut, when it has one. */
const keyed = (text: string, key: string | null) => (key ? `${text} (${key})` : text);

const dotOf = ({ running, exit_code: code }: ServerTerminal) =>
  running ? 'bg-ok' : code === SSH_FAILED ? 'bg-accent' : 'bg-neutral-400';

const endOf = ({ running, exit_code: code }: ServerTerminal) =>
  running ? null : code === SSH_FAILED ? 'Connection lost' : 'Ended';

/**
 * Shells on the Server, laid out as a Session's terminals are: one bar of icons, splits, a list at the right from the
 * second on, Find, Clear and a right-click menu. They run on when the page is left, and show their output so far on
 * the way back. `wide` hides the page's header.
 */
export function TerminalTab({
  server,
  wide,
  onWide,
}: {
  server: Server;
  wide: boolean;
  onWide: (wide: boolean) => void;
}) {
  const navigate = useNavigate();
  const { terminals, list, layout, pick, open, close } = useShells(server.id);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [results, setResults] = useState(NO_RESULTS);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const controls = useRef(new Map<string, MutableRefObject<TerminalControl | null>>());

  const current = list.find((one) => one.id === layout.picked) ?? list.at(-1);
  const groups = groupsOf(layout.groups, list);
  const group = groups.find(({ ids }) => current !== undefined && ids.includes(current.id));
  const shown = group?.ids ?? [];
  const vertical = group?.direction === 'vertical';

  // The page goes back to normal when the last shell closes, or the operator leaves the tab.
  const empty = current === undefined;
  useEffect(() => {
    if (empty) onWide(false);
  }, [empty, onWide]);
  useEffect(() => () => onWide(false), [onWide]);

  const controlOf = (id: string) => {
    const ref = controls.current.get(id) ?? { current: null };
    controls.current.set(id, ref);
    return ref;
  };
  const screenOf = (id: string | undefined) => (id === undefined ? null : (controls.current.get(id)?.current ?? null));
  /** The program's own title, as a shell sets with its prompt; until then where it runs. */
  const nameOf = (one: ServerTerminal) =>
    titles[one.id] ?? targetName(one.target) ?? `Shell ${list.findIndex(({ id }) => id === one.id) + 1}`;

  const start = (target?: ShellTarget) => open.mutate({ target });
  const split = (direction: SplitDirection) => {
    if (current) open.mutate({ target: shellTargetOf(current), split: { beside: current.id, direction } });
  };
  const reconnect = (one: ServerTerminal) => open.mutate({ target: shellTargetOf(one), replaces: one.id });
  const end = async (one: ServerTerminal) => {
    if (one.running && readConfirmations().terminal_close) {
      const yes = await askFirst({
        title: `Close ${nameOf(one)}?`,
        body: `It is still open on ${server.name}: closing ends the shell and what runs in it.`,
        action: 'Close',
      });
      if (!yes) return;
    }
    close.mutate(one.id);
  };
  const order = groups.flatMap(({ ids }) => ids);
  const step = (by: 1 | -1) => {
    if (!current || order.length < 2) return;
    const next = order[(order.indexOf(current.id) + by + order.length) % order.length];
    if (next === undefined) return;
    pick(next);
    requestAnimationFrame(() => screenOf(next)?.focus());
  };
  const startFind = () => {
    setFinding(true);
    setFindRequest((now) => now + 1);
  };
  const endFind = () => {
    setFinding(false);
    setResults(NO_RESULTS);
    screenOf(current?.id)?.endFind();
    screenOf(current?.id)?.focus();
  };

  useCommand('terminal.new', () => start());
  useCommand('terminal.split', current ? () => split('horizontal') : null);
  useCommand('terminal.splitVertical', current ? () => split('vertical') : null);
  useCommand('terminal.close', current ? () => void end(current) : null);
  useCommand('terminal.next', () => step(1));
  useCommand('terminal.previous', () => step(-1));
  useCommand('terminal.find', current ? startFind : null);
  useCommand('terminal.clear', current ? () => screenOf(current.id)?.clear() : null);
  const newKey = useShortcutLabel('terminal.new');
  const splitKey = useShortcutLabel('terminal.split');
  const splitDownKey = useShortcutLabel('terminal.splitVertical');
  const closeKey = useShortcutLabel('terminal.close');
  const findKey = useShortcutLabel('terminal.find');
  const clearKey = useShortcutLabel('terminal.clear');

  const menuOf = (one: ServerTerminal) => (): ContextMenuEntry[] => {
    const screen = screenOf(one.id);
    const selected = screen?.selection() ?? null;
    return [
      { label: 'Copy', disabled: selected === null, onSelect: () => void (selected && copyText(selected.text)) },
      {
        label: 'Paste',
        disabled: !one.running,
        onSelect: () =>
          void navigator.clipboard.readText().then(
            (text) => screen?.paste(text),
            () => setPasteError('The browser would not paste here. Use the paste key in the terminal.'),
          ),
      },
      { label: 'Select all', onSelect: () => screen?.selectAll() },
      { separator: true },
      {
        label: 'Ask the agent about this',
        title: 'Opens a new Session with the selected lines filled in',
        disabled: selected === null,
        onSelect: () =>
          selected && navigate(askPath(`On the Server ${server.name}, a terminal shows this:\n\n${selected.text}\n\n`)),
      },
      { separator: true },
      {
        label: 'Find',
        hint: findKey ?? undefined,
        onSelect: () => {
          pick(one.id);
          startFind();
        },
      },
      { label: 'Clear', hint: clearKey ?? undefined, onSelect: () => screen?.clear() },
      { label: 'Jump to latest', onSelect: () => screen?.scrollToBottom() },
    ];
  };

  const error = open.error?.message ?? close.error?.message ?? terminals.error?.message ?? pasteError;
  const containers = ascending(
    (server.overview?.containers ?? []).filter((one) => one.state === 'running'),
    (one) => one.name,
  );

  if (terminals.isPending) return <Empty>Reading terminals…</Empty>;
  return (
    <section
      data-focus-area="terminals"
      data-slot="terminal"
      aria-label="Terminals"
      className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-bg"
    >
      <div className="flex flex-none items-center gap-0.5 border-b border-line bg-surface px-3 py-1">
        <span className="flex min-w-0 flex-1 items-center gap-2 pr-2 text-xs">
          {current ? (
            <>
              <span aria-hidden className={`size-2 flex-none rounded-full ${dotOf(current)}`} />
              <span className="min-w-0 truncate font-mono" title={nameOf(current)}>
                {nameOf(current)}
              </span>
              {!current.running && <span className="flex-none text-neutral-700">{endOf(current)}</span>}
            </>
          ) : (
            <span className="truncate text-neutral-700">{addressOf(server)}</span>
          )}
        </span>
        {open.isPending && (
          <span role="status" className="flex flex-none items-center gap-1.5 pr-1 text-xs text-neutral-700">
            <Spinner />
            Opening…
          </span>
        )}
        <IconButton
          label="New terminal"
          title={keyed(`New terminal: a shell on ${server.name}`, newKey)}
          disabled={open.isPending}
          onClick={() => start()}
        >
          <PlusIcon />
        </IconButton>
        {containers.length > 0 && (
          <MenuButton
            label="Open a shell in a container"
            title="Open a shell in a container"
            icon
            disabled={open.isPending}
            menuChildren={(closeMenu) => (
              <>
                <MenuHeading>Shell in a container</MenuHeading>
                {containers.map(({ name }) => (
                  <MenuItem
                    key={name}
                    onClick={() => {
                      closeMenu();
                      start({ kind: 'container', name });
                    }}
                  >
                    {name}
                  </MenuItem>
                ))}
              </>
            )}
          >
            <ChevronIcon />
          </MenuButton>
        )}
        {current && (
          <>
            <IconButton
              label="Split terminal"
              title={keyed('Split right: a new shell beside this one', splitKey)}
              disabled={open.isPending}
              onClick={() => split('horizontal')}
            >
              <SplitIcon />
            </IconButton>
            <IconButton
              label="Split terminal down"
              title={keyed('Split down: a new shell under this one', splitDownKey)}
              disabled={open.isPending}
              onClick={() => split('vertical')}
            >
              <span className="flex rotate-90">
                <SplitIcon />
              </span>
            </IconButton>
            <span aria-hidden className="mx-1 h-4 w-px flex-none bg-line" />
            <IconButton
              label="Find"
              title={keyed('Find in the terminal', findKey)}
              pressed={finding}
              onClick={() => (finding ? endFind() : startFind())}
            >
              <FindIcon />
            </IconButton>
            <IconButton
              label="Clear terminal"
              title={keyed('Clear the terminal', clearKey)}
              onClick={() => screenOf(current.id)?.clear()}
            >
              <ClearIcon />
            </IconButton>
            <IconButton
              label="Reconnect"
              title="Reconnect: a new shell in place of this one"
              disabled={open.isPending || current.running}
              onClick={() => reconnect(current)}
            >
              <ReconnectIcon />
            </IconButton>
            <IconButton
              label="Close terminal"
              title={keyed(
                current.running
                  ? 'Close this terminal. The shell ends, with what runs in it.'
                  : 'Close this terminal and drop its output',
                closeKey,
              )}
              tone="danger"
              disabled={close.isPending}
              onClick={() => void end(current)}
            >
              <TrashIcon />
            </IconButton>
            <span aria-hidden className="mx-1 h-4 w-px flex-none bg-line" />
            <IconButton
              label={wide ? 'Restore terminal' : 'Maximize terminal'}
              title={wide ? 'Show the page around the terminal again' : 'Give the terminal the whole page'}
              onClick={() => onWide(!wide)}
            >
              {wide ? <RestoreIcon /> : <MaximizeIcon />}
            </IconButton>
          </>
        )}
      </div>
      {error && (
        <div className="flex-none border-b border-line px-3 py-1.5">
          <Failure>{error}</Failure>
        </div>
      )}
      {finding && current && (
        <TerminalFindBar
          focusRequest={findRequest}
          results={results}
          onFind={(query, options) => screenOf(current.id)?.find(query, options)}
          onClose={endFind}
        />
      )}
      {current === undefined ? (
        <NoShells server={server} busy={open.isPending} onNew={() => start()} />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Every shell keeps its view, stacked in one box, so a switch shows the screen as it was. The group on show
              lays its views side by side, or one above the other. */}
          <div className="relative min-w-0 flex-1">
            {list.map((one) => {
              const slot = shown.indexOf(one.id);
              const on = slot >= 0;
              const share = `${100 / shown.length}%`;
              const offset = `${(slot / shown.length) * 100}%`;
              const splitUp = on && shown.length > 1;
              const menu = contextMenuHandlers(`Terminal ${nameOf(one)}`, menuOf(one));
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: the terminal inside takes the keys; this box only picks it and opens its menu
                <div
                  key={one.id}
                  data-terminal={one.id}
                  data-split={splitUp ? (vertical ? 'vertical' : 'horizontal') : undefined}
                  onMouseDownCapture={() => pick(one.id)}
                  onContextMenu={menu.onContextMenu}
                  style={
                    !on
                      ? { inset: 0 }
                      : vertical
                        ? { left: 0, right: 0, top: offset, height: share }
                        : { top: 0, bottom: 0, left: offset, width: share }
                  }
                  className={`absolute ${on ? '' : 'pointer-events-none invisible'} ${
                    slot > 0 ? (vertical ? 'border-t border-line' : 'border-l border-line') : ''
                  } ${splitUp && one.id === current.id ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''}`}
                >
                  <ServerScreen
                    id={one.id}
                    running={one.running}
                    waiting={`Connecting to ${targetName(one.target) ?? server.name}…`}
                    interactive
                    hidden={!on}
                    onExit={() => void terminals.refetch()}
                    onLost={() => void terminals.refetch()}
                    onTitle={(title) => setTitles((now) => ({ ...now, [one.id]: title }))}
                    onFindResults={one.id === current.id ? setResults : undefined}
                    controlRef={controlOf(one.id)}
                  />
                  {on && !one.running && (
                    <Ended terminal={one} pending={open.isPending} onReconnect={() => reconnect(one)} />
                  )}
                </div>
              );
            })}
          </div>
          {list.length > 1 && (
            <div
              role="tablist"
              aria-label="Open terminals"
              aria-orientation="vertical"
              className="flex w-48 flex-none flex-col gap-px overflow-y-auto border-l border-line bg-surface py-1"
            >
              {groups.flatMap(({ ids }) =>
                ids.map((id, index) => {
                  const one = list.find((shell) => shell.id === id);
                  return one === undefined ? null : (
                    <ShellRow
                      key={id}
                      shell={one}
                      name={nameOf(one)}
                      selected={id === current.id}
                      glyph={ids.length === 1 ? null : index === 0 ? '┌' : index === ids.length - 1 ? '└' : '├'}
                      onPick={() => pick(id)}
                      onClose={() => void end(one)}
                    />
                  );
                }),
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Where a shell runs, for one that opens beside it or in its place. */
const shellTargetOf = ({ target }: ServerTerminal): ShellTarget | undefined =>
  target === null || target.kind === 'service' ? undefined : target;

function ShellRow({
  shell,
  name,
  selected,
  glyph,
  onPick,
  onClose,
}: {
  shell: ServerTerminal;
  name: string;
  selected: boolean;
  glyph: string | null;
  onPick: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className={`group mx-1 flex items-center rounded-md ${selected ? 'bg-accent-100 text-accent-900' : 'text-neutral-800 hover:bg-neutral-200'}`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        title={[name, endOf(shell)].filter(Boolean).join('. ')}
        onClick={onPick}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent px-2 py-1.5 text-left text-xs text-inherit"
      >
        {glyph && (
          <span aria-hidden className="flex-none font-mono text-neutral-600">
            {glyph}
          </span>
        )}
        <span aria-hidden className={`size-2 flex-none rounded-full ${dotOf(shell)}`} />
        <span className="min-w-0 truncate font-mono">{name}</span>
      </button>
      <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton label={`Close ${name}`} tone="danger" onClick={onClose}>
          <TrashIcon />
        </IconButton>
      </span>
    </div>
  );
}

/** What a terminal here is, while none is open, with the one button that opens the first. */
function NoShells({ server, busy, onNew }: { server: Server; busy: boolean; onNew: () => void }) {
  const online = isOnline(server);
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <div className="m-auto flex max-w-md items-start gap-3">
        <span
          aria-hidden
          className="flex size-9 flex-none items-center justify-center rounded-xl border border-line bg-surface text-neutral-700"
        >
          <TerminalIcon />
        </span>
        <div className="flex min-w-0 flex-col items-start gap-2">
          <div>
            <h2 className="m-0 text-[13px] font-semibold">No terminal open on {server.name}</h2>
            <p className="m-0 mt-0.5 text-xs text-neutral-700">
              A terminal is a shell on the machine, as the user the console signs in with. It stays open when you leave
              this page.
              {!online && ' The Server did not answer its last check, so opening one may fail.'}
            </p>
          </div>
          <Button variant="primary" className="rounded-lg px-3 py-1.5 text-xs" disabled={busy} onClick={onNew}>
            {busy && <Spinner />}
            Open a terminal
          </Button>
        </div>
      </div>
    </div>
  );
}

function Ended({
  terminal,
  pending,
  onReconnect,
}: {
  terminal: ServerTerminal;
  pending: boolean;
  onReconnect: () => void;
}) {
  return (
    <div
      role="status"
      className="absolute inset-x-3 bottom-3 z-1 mx-auto flex max-w-md items-center gap-3 rounded-lg border border-line bg-popover px-3 py-2 text-xs text-text shadow-md"
    >
      <span className="flex-1">
        {terminal.exit_code === SSH_FAILED ? 'The connection to the Server was lost.' : 'The shell ended.'}
      </span>
      <Button className="px-2.5 py-1 text-xs" disabled={pending} onClick={onReconnect}>
        Open again
      </Button>
    </div>
  );
}
