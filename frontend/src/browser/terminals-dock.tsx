import type { SessionProcess } from '@ops-console/shared';
import { Fragment, type MutableRefObject, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { z } from 'zod';
import { consolePx, consoleWindow } from '../app/ui-store';
import { ActionIcon } from '../components/ui/action-icon';
import { askFirst } from '../components/ui/ask-first';
import { Button } from '../components/ui/button';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';
import { useNow } from '../components/ui/elapsed';
import {
  ChevronIcon,
  CloseIcon,
  DockBottomIcon,
  DockRightIcon,
  GlobeIcon,
  MaximizeIcon,
  PlusIcon,
  RestartIcon,
  RestoreIcon,
  SplitIcon,
  TerminalIcon,
  TrashIcon,
} from '../components/ui/icons';
import type { TerminalLink } from '../components/ui/terminal-links';
import { type FindResults, type TerminalControl, XtermView } from '../components/ui/xterm-view';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { copyText } from '../lib/clipboard';
import { useOpenTerminalFile, useProcessAction, useProcesses, useScripts, useStartProcess } from '../lib/queries';
import { useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { readConfirmations } from '../settings/general-preferences';
import { addCite } from '../workspace/cites';
import { useBrowserPanel } from './browser-links';
import { MenuButton, MenuHeading, MenuItem } from './menu-button';
import { bySource, isRunning, stateLabel, stateSentence, stateTone } from './processes';
import { BusyLabel, TerminalFindBar } from './terminal-find-bar';
import { groupsOf, type SplitDirection, splitInto, useTerminalLayout } from './terminal-layout';

/** The dock's height until the operator drags it, and its limits. */
const TERMINALS_DOCK = { key: 'workspace.session-terminals-height', initial: 260, shortest: 160 };

/** A folder the Session may run in besides its own worktree: an Opened Repo's. */
export type RunFolder = { name: string; path: string };

const TONE = { ok: 'bg-ok', failed: 'bg-accent', idle: 'bg-neutral-400' } as const;

/**
 * The bar above the dock: drag it up for a taller dock, down for a shorter one. The arrow keys do the same.
 */
function HeightHandle({ height, onHeight }: { height: number; onHeight: (height: number) => void }) {
  const start = useRef<{ y: number; height: number } | null>(null);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (start.current) onHeight(start.current.height + consolePx(start.current.y - event.clientY));
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a horizontal bar that resizes is a separator; <hr> cannot take focus or drags
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the terminals"
      aria-valuenow={height}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { y: event.clientY, height };
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        start.current = null;
      }}
      onDoubleClick={() => onHeight(TERMINALS_DOCK.initial)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') onHeight(height + 32);
        else if (event.key === 'ArrowDown') onHeight(height - 32);
        else return;
        event.preventDefault();
      }}
      className="h-1.5 flex-none cursor-row-resize touch-none border-t border-divider outline-none hover:bg-accent-200 focus-visible:bg-accent-300"
    />
  );
}

/** A bare icon button of the toolbar: a tooltip and an accessible name, no text. */
function IconButton({
  label,
  title,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 transition-colors hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

/**
 * The Session's processes under the conversation, or as a tab of the right panel, laid out as an editor's terminal
 * panel. One bar of icons: the selected process's name, state and the program it runs, New terminal (+) with a menu
 * for scripts and the folder, Split right and Split down, Restart, Delete (a running process is stopped first), the
 * move between the dock and the panel, Maximize and Hide. A list of the processes shows at the right from the second
 * on. The split groups and the process in focus are kept per Session. A process runs on when the dock is hidden. A
 * right click on a terminal offers Add to chat, Copy, Paste, Select all, Find, Clear and Jump to latest; Cmd-click
 * (Ctrl-click off a Mac) on an address opens it in the Browser panel, and on a file opens it in the editor.
 */
export function TerminalsDock({
  sessionId,
  folders,
  placement = 'dock',
  onClose,
  onMove,
}: {
  sessionId: string;
  folders: RunFolder[];
  /** Under the conversation, with its own height; or filling a tab of the right panel. */
  placement?: 'dock' | 'panel';
  onClose: () => void;
  /** Moves the terminals to the other place: the dock into the panel, the panel's tab back to the dock. */
  onMove?: () => void;
}) {
  const processes = useProcesses(sessionId, true);
  const scripts = useScripts(sessionId, true);
  const start = useStartProcess(sessionId);
  const act = useProcessAction(sessionId);
  const openFile = useOpenTerminalFile();
  // A running terminal asks before it goes, while Settings › General says to.
  const closeProcess = async (process: SessionProcess) => {
    if (isRunning(process) && readConfirmations().terminal_close) {
      const yes = await askFirst({
        title: `Delete ${process.name}?`,
        body: 'It is still running: deleting stops it and removes it with its output.',
        action: 'Delete',
      });
      if (!yes) return;
    }
    act.mutate({ id: process.id, action: 'close' });
  };
  const [stored, setStored] = useStored(TERMINALS_DOCK.key, z.number(), TERMINALS_DOCK.initial);
  const widest = Math.max(TERMINALS_DOCK.shortest, Math.floor(consoleWindow().height * 0.7));
  const [maximized, setMaximized] = useState(false);
  const docked = placement === 'dock';
  const height = maximized ? widest : Math.round(Math.min(widest, Math.max(TERMINALS_DOCK.shortest, stored)));
  const [layout, setLayout] = useTerminalLayout(sessionId);
  const setPicked = (id: string) => setLayout((now) => (now.picked === id ? now : { ...now, picked: id }));
  // The folder a new process runs in: null is the Session's own worktree.
  const [folder, setFolder] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Find over the terminal in focus: whether it is open, a count that moves the focus back to its field, and the
  // matches the terminal reports.
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [results, setResults] = useState<FindResults>({ index: 0, count: 0 });

  const list = processes.data ?? [];
  const current = list.find((one) => one.id === layout.picked) ?? list[0];
  const groups = groupsOf(layout.groups, list);
  const shownGroup = groups.find((group) => current !== undefined && group.ids.includes(current.id));
  const shown = shownGroup?.ids ?? [];
  const vertical = shownGroup?.direction === 'vertical';
  // Each process's screen, for its menu, Find and the keys.
  const controls = useRef(new Map<string, MutableRefObject<TerminalControl | null>>());
  const controlOf = (id: string) => {
    let ref = controls.current.get(id);
    if (ref === undefined) {
      ref = { current: null };
      controls.current.set(id, ref);
    }
    return ref;
  };
  const screenOf = (id: string | undefined) => (id === undefined ? null : (controls.current.get(id)?.current ?? null));
  const run = (body: { name: string; script?: string }, split: SplitDirection | null = null) =>
    start.mutate(
      { ...body, ...(folder === null ? {} : { folder }) },
      {
        onSuccess: (process) =>
          setLayout((now) => ({
            ...now,
            picked: process.id,
            groups:
              split !== null && current !== undefined
                ? splitInto(groupsOf(now.groups, list), current.id, process.id, split)
                : now.groups,
          })),
      },
    );
  const newTerminal = () => run({ name: 'shell' });
  // The selected process is the one in focus: these keys move between processes and act on it (t3code terminal.*).
  const box = useRef<HTMLDivElement>(null);
  const focusProcess = (id: string) => {
    setPicked(id);
    requestAnimationFrame(() =>
      box.current?.querySelector<HTMLElement>(`[data-process="${CSS.escape(id)}"] .xterm-helper-textarea`)?.focus(),
    );
  };
  const order = groups.flatMap((group) => group.ids);
  const step = (by: 1 | -1) => {
    if (current === undefined || order.length < 2) return;
    const at = order.indexOf(current.id);
    const next = order[(at + by + order.length) % order.length];
    if (next !== undefined) focusProcess(next);
  };
  const startFind = () => {
    setFinding(true);
    setFindRequest((now) => now + 1);
  };
  const endFind = () => {
    setFinding(false);
    setResults({ index: 0, count: 0 });
    screenOf(current?.id)?.endFind();
    screenOf(current?.id)?.focus();
  };
  useCommand('terminal.new', newTerminal);
  useCommand('terminal.split', current === undefined ? null : () => run({ name: 'shell' }, 'horizontal'));
  useCommand('terminal.splitVertical', current === undefined ? null : () => run({ name: 'shell' }, 'vertical'));
  useCommand('terminal.close', current === undefined ? null : () => void closeProcess(current));
  useCommand('terminal.next', () => step(1));
  useCommand('terminal.previous', () => step(-1));
  useCommand('terminal.find', current === undefined ? null : startFind);
  useCommand('terminal.clear', current === undefined ? null : () => screenOf(current.id)?.clear());
  const newKey = useShortcutLabel('terminal.new');
  const splitKey = useShortcutLabel('terminal.split');
  const splitDownKey = useShortcutLabel('terminal.splitVertical');
  const closeKey = useShortcutLabel('terminal.close');
  const findKey = useShortcutLabel('terminal.find');
  const clearKey = useShortcutLabel('terminal.clear');
  const error = start.error?.message ?? act.error?.message ?? linkError;
  // The menu appears once the folder lists scripts, or when reading them failed and the menu says why, or with folders to pick.
  const hasScripts = scripts.isError || (scripts.data?.scripts.length ?? 0) > 0;
  const folderName =
    folder === null ? "This Session's folder" : (folders.find((one) => one.path === folder)?.name ?? folder);
  const running = current !== undefined && isRunning(current);
  const now = useNow(running);
  // An Action with a previewUrl, and an address Cmd-clicked in a terminal, open in the Session's Browser panel.
  const previewer = useBrowserPanel();
  const follow = (process: SessionProcess, link: TerminalLink) => {
    setLinkError(null);
    if (link.kind === 'url') {
      if (previewer) previewer.open(link.url);
      else window.open(link.url, '_blank', 'noopener,noreferrer');
      return;
    }
    openFile.mutate(
      { processId: process.id, candidates: link.targets },
      { onError: (failure) => setLinkError(failure.message) },
    );
  };
  const menuOf = (process: SessionProcess) => (): ContextMenuEntry[] => {
    const screen = screenOf(process.id);
    const selected = screen?.selection() ?? null;
    return [
      {
        label: 'Add to chat',
        title: 'Add the selected lines to the message as a terminal chip',
        disabled: selected === null,
        onSelect: () => {
          if (selected === null) return;
          addCite(sessionId, {
            text: selected.text,
            terminal: { name: process.name, from: selected.from, to: selected.to },
          });
        },
      },
      { separator: true },
      { label: 'Copy', disabled: selected === null, onSelect: () => void (selected && copyText(selected.text)) },
      {
        label: 'Paste',
        disabled: !isRunning(process),
        onSelect: () =>
          void navigator.clipboard.readText().then(
            (text) => screen?.paste(text),
            () => setLinkError('The browser would not paste here. Use the paste key in the terminal.'),
          ),
      },
      { label: 'Select all', onSelect: () => screen?.selectAll() },
      { separator: true },
      {
        label: 'Find',
        hint: findKey ?? undefined,
        onSelect: () => {
          setPicked(process.id);
          startFind();
        },
      },
      { label: 'Clear', hint: clearKey ?? undefined, onSelect: () => screen?.clear() },
      { label: 'Jump to latest', onSelect: () => screen?.scrollToBottom() },
    ];
  };

  return (
    <section
      data-focus-area="terminals"
      data-slot="terminal"
      aria-label="Terminals"
      style={docked ? { height } : undefined}
      className={`@container flex flex-col bg-bg ${docked ? 'flex-none' : 'min-h-0 min-w-0 flex-1'}`}
    >
      {docked && (
        <HeightHandle
          height={height}
          onHeight={(next) => {
            setMaximized(false);
            setStored(Math.min(widest, Math.max(TERMINALS_DOCK.shortest, Math.round(next))));
          }}
        />
      )}
      <div className="flex flex-none items-center gap-0.5 border-b border-line bg-surface px-2 py-1">
        <h3 className="m-0 mr-2 flex flex-none items-center gap-1.5 text-xs font-semibold text-text">
          <TerminalIcon />
          <span className="hidden @sm:inline">Terminals</span>
        </h3>
        <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 pr-1.5 text-xs text-neutral-700">
          {current !== undefined && (
            <span
              className="flex min-w-0 items-center gap-1.5"
              title={`${stateSentence(current, now)}. ${current.command || 'shell'} in ${current.folder}`}
            >
              <span aria-hidden className={`size-2 flex-none rounded-full ${TONE[stateTone(current)]}`} />
              <span className="min-w-0 truncate font-mono">{current.name}</span>
              {current.busy_with !== null && <BusyLabel program={current.busy_with} />}
              {!running && <span className="flex-none text-[10px] text-neutral-600">{stateLabel(current)}</span>}
              {running && current.busy_with && (
                <span className="flex-none rounded bg-neutral-200 px-1 font-mono text-[10px] text-neutral-700">
                  {current.busy_with}
                </span>
              )}
            </span>
          )}
        </span>
        <IconButton
          label="New terminal"
          title={keyed('New terminal: a shell you type commands in', newKey)}
          disabled={start.isPending}
          onClick={newTerminal}
        >
          <PlusIcon />
        </IconButton>
        {(hasScripts || folders.length > 0) && (
          <MenuButton
            label="Scripts and folder"
            icon
            opens={docked ? 'up' : 'down'}
            width="w-72"
            title={`Run a script, or pick the folder new terminals run in: ${folderName}`}
            menuChildren={(close) => (
              <>
                {folders.length > 0 && (
                  <>
                    <MenuHeading>Run in</MenuHeading>
                    <MenuItem selected={folder === null} onClick={() => setFolder(null)}>
                      This Session's folder
                    </MenuItem>
                    {ascending(folders, (one) => one.name).map((one) => (
                      <MenuItem
                        key={one.path}
                        selected={folder === one.path}
                        title={one.path}
                        onClick={() => setFolder(one.path)}
                      >
                        {one.name}
                      </MenuItem>
                    ))}
                  </>
                )}
                {folder !== null ? (
                  <p className="m-0 px-2.5 py-1.5 text-xs text-neutral-700">
                    Scripts are listed for this Session's folder only. Pick it to run one.
                  </p>
                ) : scripts.isError ? (
                  <p role="alert" className="m-0 px-2.5 py-1.5 text-xs text-accent-700">
                    Could not read the scripts: {scripts.error.message}
                  </p>
                ) : (
                  <>
                    {scripts.data?.action_error && (
                      <p role="alert" className="m-0 px-2.5 py-1.5 text-xs text-warn">
                        ops-console.json is invalid: {scripts.data.action_error}
                      </p>
                    )}
                    {bySource(scripts.data?.scripts ?? []).map(([source, group]) => (
                      <Fragment key={source}>
                        <MenuHeading>{source}</MenuHeading>
                        {group.map((script) => (
                          <MenuItem
                            key={script.id}
                            title={script.command || script.run}
                            hint={script.run}
                            onClick={() => {
                              close();
                              run({ name: script.name, script: script.id });
                            }}
                          >
                            {script.icon !== undefined && <ActionIcon icon={script.icon} />}
                            {script.name}
                          </MenuItem>
                        ))}
                      </Fragment>
                    ))}
                  </>
                )}
              </>
            )}
          >
            <ChevronIcon />
          </MenuButton>
        )}
        {current?.preview_url && previewer && (
          <IconButton
            label="Open preview"
            title={`Open ${current.preview_url} in the Browser panel`}
            onClick={() => previewer.open(current.preview_url as string)}
          >
            <GlobeIcon />
          </IconButton>
        )}
        {current !== undefined && (
          <>
            <IconButton
              label="Split terminal"
              title={keyed('Split right: a new shell beside this one', splitKey)}
              disabled={start.isPending}
              onClick={() => run({ name: 'shell' }, 'horizontal')}
            >
              <SplitIcon />
            </IconButton>
            <IconButton
              label="Split terminal down"
              title={keyed('Split down: a new shell under this one', splitDownKey)}
              disabled={start.isPending}
              onClick={() => run({ name: 'shell' }, 'vertical')}
            >
              <span className="flex rotate-90">
                <SplitIcon />
              </span>
            </IconButton>
            <IconButton
              label="Restart"
              title="Run the same command again"
              disabled={act.isPending}
              onClick={() => act.mutate({ id: current.id, action: 'restart' })}
            >
              <RestartIcon />
            </IconButton>
            <IconButton
              label="Delete terminal"
              title={keyed(
                running
                  ? 'Delete this terminal. It is still running: deleting stops it and removes it with its output.'
                  : 'Delete this terminal and its output',
                closeKey,
              )}
              disabled={act.isPending}
              onClick={() => void closeProcess(current)}
            >
              <TrashIcon />
            </IconButton>
          </>
        )}
        <span aria-hidden className="mx-1 h-4 w-px flex-none bg-line" />
        {onMove && (
          <IconButton
            label={docked ? 'Move terminals to the panel' : 'Move terminals to the dock'}
            title={
              docked ? 'Show the terminals as a tab of the right panel' : 'Show the terminals under the conversation'
            }
            onClick={onMove}
          >
            {docked ? <DockRightIcon /> : <DockBottomIcon />}
          </IconButton>
        )}
        {docked && (
          <IconButton
            label={maximized ? 'Restore terminals' : 'Maximize terminals'}
            onClick={() => setMaximized((was) => !was)}
          >
            {maximized ? <RestoreIcon /> : <MaximizeIcon />}
          </IconButton>
        )}
        <IconButton label="Hide terminals" title="Hide terminals. Processes keep running." onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </div>
      {error !== null && (
        <p role="alert" className="m-0 border-b border-line px-3 py-1.5 text-xs text-accent-700">
          {error}
        </p>
      )}
      {finding && current !== undefined && (
        <TerminalFindBar
          focusRequest={findRequest}
          results={results}
          onFind={(query, options) => screenOf(current.id)?.find(query, options)}
          onClose={endFind}
        />
      )}
      {processes.isPending ? (
        <p className="m-0 px-4 py-3 text-xs text-neutral-700">Reading the processes…</p>
      ) : processes.isError ? (
        <p role="alert" className="m-0 px-4 py-3 text-xs text-accent-700">
          Could not read the processes: {processes.error.message}
        </p>
      ) : current === undefined ? (
        <NoTerminals busy={start.isPending} onNew={newTerminal} />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Every process keeps its view, stacked in one box, so a switch shows the screen as it was instead of reading
              the output again. The group on show lays its views side by side, or one above the other. A restart is a
              new run: its view attaches again and reads its output from the start. */}
          <div ref={box} className="relative min-w-0 flex-1">
            {list.map((one) => {
              const slot = shown.indexOf(one.id);
              const on = slot >= 0;
              const share = `${100 / shown.length}%`;
              const offset = `${(slot / shown.length) * 100}%`;
              const menu = contextMenuHandlers(`Terminal ${one.name}`, menuOf(one));
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: the terminal inside takes the keys; this box only picks it and opens its menu
                <div
                  key={`${one.id}:${one.started_at}`}
                  data-process={one.id}
                  data-split={on && shown.length > 1 ? (vertical ? 'vertical' : 'horizontal') : undefined}
                  onMouseDownCapture={() => setPicked(one.id)}
                  onContextMenu={menu.onContextMenu}
                  style={
                    !on
                      ? { inset: 0 }
                      : vertical
                        ? { left: 0, right: 0, top: offset, height: share }
                        : { top: 0, bottom: 0, left: offset, width: share }
                  }
                  // A process not on show stays in the box, under the ones on show: it takes no pointer, so a click, the
                  // wheel and a selection reach the terminal under it.
                  className={`absolute ${on ? '' : 'pointer-events-none invisible'} ${on && slot > 0 ? (vertical ? 'border-t border-line' : 'border-l border-line') : ''} ${
                    on && shown.length > 1 && one.id === current.id ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''
                  }`}
                >
                  <XtermView
                    path={`/processes/${one.id}`}
                    interactive
                    hidden={!on}
                    onLink={(link) => follow(one, link)}
                    onFindResults={one.id === current.id ? setResults : undefined}
                    controlRef={controlOf(one.id)}
                    className="absolute inset-0 p-2.5"
                  />
                </div>
              );
            })}
          </div>
          {list.length > 1 && (
            <div
              role="tablist"
              aria-label="Processes"
              aria-orientation="vertical"
              className="flex w-40 flex-none flex-col gap-px overflow-y-auto border-l border-line bg-surface py-1"
            >
              {groups.map((group) =>
                group.ids.map((id, index) => {
                  const one = list.find((process) => process.id === id);
                  return one === undefined ? null : (
                    <ProcessRow
                      key={id}
                      process={one}
                      selected={one.id === current.id}
                      glyph={
                        group.ids.length === 1 ? null : index === 0 ? '┌' : index === group.ids.length - 1 ? '└' : '├'
                      }
                      onPick={() => setPicked(one.id)}
                      onDelete={() => void closeProcess(one)}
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

/** A button's tip with its shortcut, when it has one. */
const keyed = (text: string, key: string | null) => (key ? `${text} (${key})` : text);

/** What a terminal is for, shown while the Session has none, with the one button that makes the first. */
function NoTerminals({ busy, onNew }: { busy: boolean; onNew: () => void }) {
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
            <h4 className="m-0 text-[13px] font-semibold">No terminals yet</h4>
            <p className="m-0 mt-0.5 text-xs text-neutral-700">
              A terminal runs a command for this Session: a dev server, a test watch or a shell. It keeps running when
              you hide this panel.
            </p>
          </div>
          <Button variant="primary" className="rounded-lg px-3 py-1.5 text-xs" disabled={busy} onClick={onNew}>
            <PlusIcon />
            New terminal
          </Button>
          <p className="m-0 text-xs text-neutral-600">e.g. run your dev server. Its page opens in the Browser panel.</p>
        </div>
      </div>
    </div>
  );
}

/**
 * A process in the list at the right: its state dot, its name and, in a split group, the tree line that joins it, with
 * a Delete at the end of the row.
 */
function ProcessRow({
  process,
  selected,
  glyph,
  onPick,
  onDelete,
}: {
  process: SessionProcess;
  selected: boolean;
  glyph: string | null;
  onPick: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`group flex w-full items-center pr-1 ${
        selected ? 'bg-accent-100 text-accent-900' : 'bg-transparent text-neutral-700 hover:bg-neutral-200'
      }`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        aria-label={`${process.name}, ${stateLabel(process)}`}
        title={`${process.command || 'shell'} in ${process.folder}`}
        onClick={onPick}
        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent py-1 pr-1 pl-2.5 text-left text-xs text-inherit ${selected ? 'font-semibold' : ''}`}
      >
        <span aria-hidden className="w-2.5 flex-none font-mono text-neutral-500">
          {glyph}
        </span>
        <span aria-hidden className={`size-2 flex-none rounded-full ${TONE[stateTone(process)]}`} />
        <span className="min-w-0 truncate">{process.name}</span>
        {process.busy_with !== null && <BusyLabel program={process.busy_with} />}
      </button>
      <button
        type="button"
        aria-label={`Delete ${process.name}`}
        title={
          isRunning(process)
            ? `Delete ${process.name}. It is still running${process.busy_with ? ` ${process.busy_with}` : ''}: deleting stops it.`
            : `Delete ${process.name} and its output`
        }
        onClick={onDelete}
        className="flex size-6 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 hover:bg-neutral-300 hover:text-text"
      >
        <TrashIcon />
      </button>
    </div>
  );
}
