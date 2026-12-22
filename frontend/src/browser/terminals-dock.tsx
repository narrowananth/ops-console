import type { SessionProcess } from '@ops-console/shared';
import { Fragment, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { z } from 'zod';
import { consolePx, consoleWindow } from '../app/ui-store';
import { ActionIcon } from '../components/ui/action-icon';
import { askFirst } from '../components/ui/ask-first';
import { Button } from '../components/ui/button';
import { useNow } from '../components/ui/elapsed';
import {
  ChevronIcon,
  CloseIcon,
  GlobeIcon,
  MaximizeIcon,
  PlusIcon,
  RestartIcon,
  RestoreIcon,
  SplitIcon,
  TerminalIcon,
  TrashIcon,
} from '../components/ui/icons';
import { XtermView } from '../components/ui/xterm-view';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { useProcessAction, useProcesses, useScripts, useStartProcess } from '../lib/queries';
import { useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { readConfirmations } from '../settings/general-preferences';
import { useBrowserPanel } from './browser-links';
import { MenuButton, MenuHeading, MenuItem } from './menu-button';
import { bySource, isRunning, stateLabel, stateSentence, stateTone } from './processes';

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

/** The groups the operator split, each a row of process ids; every other process is a group of its own. */
function groupsOf(split: string[][], list: SessionProcess[]): string[][] {
  const alive = new Set(list.map((one) => one.id));
  const kept = split.map((group) => group.filter((id) => alive.has(id))).filter((group) => group.length > 0);
  const placed = new Set(kept.flat());
  return [...kept, ...list.filter((one) => !placed.has(one.id)).map((one) => [one.id])];
}

/**
 * The Session's processes under the conversation and the browser, laid out as an editor's terminal panel. One bar of
 * icons: the selected process's name and state, New terminal (+) with a menu for scripts and the folder, Split, Restart,
 * Delete (a running process is stopped first), Maximize and Hide. Split puts a new shell beside the selected one; a
 * list of the processes shows at the right from the second on. A process runs on when the dock is hidden.
 */
export function TerminalsDock({
  sessionId,
  folders,
  onClose,
}: {
  sessionId: string;
  folders: RunFolder[];
  onClose: () => void;
}) {
  const processes = useProcesses(sessionId, true);
  const scripts = useScripts(sessionId, true);
  const start = useStartProcess(sessionId);
  const act = useProcessAction(sessionId);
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
  const height = maximized ? widest : Math.round(Math.min(widest, Math.max(TERMINALS_DOCK.shortest, stored)));
  const [picked, setPicked] = useState<string | null>(null);
  const [split, setSplit] = useState<string[][]>([]);
  // The folder a new process runs in: null is the Session's own worktree.
  const [folder, setFolder] = useState<string | null>(null);

  const list = processes.data ?? [];
  const current = list.find((one) => one.id === picked) ?? list[0];
  const groups = groupsOf(split, list);
  const shown = groups.find((group) => current !== undefined && group.includes(current.id)) ?? [];
  const run = (body: { name: string; script?: string }, beside = false) =>
    start.mutate(
      { ...body, ...(folder === null ? {} : { folder }) },
      {
        onSuccess: (process) => {
          setPicked(process.id);
          if (beside && current !== undefined) {
            setSplit(groups.map((group) => (group.includes(current.id) ? [...group, process.id] : group)));
          }
        },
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
  const order = groups.flat();
  const step = (by: 1 | -1) => {
    if (current === undefined || order.length < 2) return;
    const at = order.indexOf(current.id);
    const next = order[(at + by + order.length) % order.length];
    if (next !== undefined) focusProcess(next);
  };
  useCommand('terminal.new', newTerminal);
  useCommand('terminal.split', current === undefined ? null : () => run({ name: 'shell' }, true));
  useCommand('terminal.close', current === undefined ? null : () => void closeProcess(current));
  useCommand('terminal.next', () => step(1));
  useCommand('terminal.previous', () => step(-1));
  const newKey = useShortcutLabel('terminal.new');
  const splitKey = useShortcutLabel('terminal.split');
  const closeKey = useShortcutLabel('terminal.close');
  const error = start.error?.message ?? act.error?.message ?? null;
  // The menu appears once the folder lists scripts, or when reading them failed and the menu says why, or with folders to pick.
  const hasScripts = scripts.isError || (scripts.data?.scripts.length ?? 0) > 0;
  const folderName =
    folder === null ? "This Session's folder" : (folders.find((one) => one.path === folder)?.name ?? folder);
  const running = current !== undefined && isRunning(current);
  const now = useNow(running);
  // An Action with a previewUrl opens it in the Session's Browser panel.
  const previewer = useBrowserPanel();

  return (
    <section
      data-focus-area="terminals"
      aria-label="Terminals"
      style={{ height }}
      className="@container flex flex-none flex-col bg-bg"
    >
      <HeightHandle
        height={height}
        onHeight={(next) => {
          setMaximized(false);
          setStored(Math.min(widest, Math.max(TERMINALS_DOCK.shortest, Math.round(next))));
        }}
      />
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
              {!running && <span className="flex-none text-[10px] text-neutral-600">{stateLabel(current)}</span>}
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
            opens="up"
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
              title={keyed('Split: a new shell beside this one', splitKey)}
              disabled={start.isPending}
              onClick={() => run({ name: 'shell' }, true)}
            >
              <SplitIcon />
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
        <IconButton
          label={maximized ? 'Restore terminals' : 'Maximize terminals'}
          onClick={() => setMaximized((was) => !was)}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </IconButton>
        <IconButton label="Hide terminals" title="Hide terminals. Processes keep running." onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </div>
      {error !== null && (
        <p role="alert" className="m-0 border-b border-line px-3 py-1.5 text-xs text-accent-700">
          {error}
        </p>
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
              the output again. The group on show lays its views side by side. A restart is a new run: its view attaches
              again and reads its output from the start. */}
          <div ref={box} className="relative min-w-0 flex-1">
            {list.map((one) => {
              const slot = shown.indexOf(one.id);
              const on = slot >= 0;
              return (
                <div
                  key={`${one.id}:${one.started_at}`}
                  data-process={one.id}
                  onMouseDownCapture={() => setPicked(one.id)}
                  style={
                    on
                      ? { left: `${(slot / shown.length) * 100}%`, width: `${100 / shown.length}%` }
                      : { left: 0, width: '100%' }
                  }
                  className={`absolute inset-y-0 ${on && slot > 0 ? 'border-l border-line' : ''} ${
                    on && shown.length > 1 && one.id === current.id ? 'border-t-2 border-t-accent' : ''
                  }`}
                >
                  <XtermView
                    path={`/processes/${one.id}`}
                    interactive
                    hidden={!on}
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
                group.map((id, index) => {
                  const one = list.find((process) => process.id === id);
                  return one === undefined ? null : (
                    <ProcessRow
                      key={id}
                      process={one}
                      selected={one.id === current.id}
                      glyph={group.length === 1 ? null : index === 0 ? '┌' : index === group.length - 1 ? '└' : '├'}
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
      </button>
      <button
        type="button"
        aria-label={`Delete ${process.name}`}
        title={
          isRunning(process)
            ? `Delete ${process.name}. It is still running: deleting stops it.`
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
