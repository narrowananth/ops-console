import type { ReactNode } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';
import {
  CloseIcon,
  DiffIcon,
  FolderIcon,
  GlobeIcon,
  PanelIcon,
  PlusIcon,
  SplitIcon,
  TerminalIcon,
} from '../components/ui/icons';
import { type PanelKind, type PanelTab, tabKey } from './right-panel';

/** A surface the strip's + menu can open: one of each, and only those the Session has. */
export type Openable = { tab: PanelTab; label: string; hint?: string };

/** The file a File tab shows, by its last part. */
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

const ICON: Record<PanelKind, ReactNode> = {
  session: <PanelIcon />,
  diff: <DiffIcon />,
  browser: <GlobeIcon />,
  files: <FolderIcon />,
  file: <FolderIcon />,
  side: <SplitIcon />,
  terminal: <TerminalIcon />,
};

/** A tab's name in the strip: the surface, the file's name, or the side chat's title. */
export function tabLabel(tab: PanelTab, sideTitle: (id: string) => string | null): string {
  switch (tab.kind) {
    case 'session':
      return 'Session';
    case 'diff':
      return 'Diff';
    case 'browser':
      return 'Browser';
    case 'files':
      return 'Files';
    case 'terminal':
      return 'Terminals';
    case 'file':
      return baseName(tab.path);
    case 'side':
      return sideTitle(tab.id) ?? 'Side chat';
  }
}

/**
 * The right panel's tabs (t3code's right panel strip): one per surface, file and side chat, the one on show marked. A
 * click shows a tab, its × or a middle click closes it, a right click offers Close others and Close to the right, and
 * + opens a surface the strip does not hold yet.
 */
export function PanelTabs({
  tabs,
  active,
  label,
  openable,
  menu,
  onSelect,
  onClose,
  onCloseOthers,
  onOpen,
}: {
  tabs: PanelTab[];
  active: string | null;
  label: (tab: PanelTab) => string;
  openable: Openable[];
  /** Rows a tab adds to its right-click menu, as a file's Open in editor. */
  menu?: (tab: PanelTab) => ContextMenuEntry[];
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onCloseOthers: (key: string, which: 'others' | 'right') => void;
  onOpen: (tab: PanelTab) => void;
}) {
  const missing = openable.filter((one) => !tabs.some((tab) => tabKey(tab) === tabKey(one.tab)));
  return (
    <div className="flex flex-none items-end gap-0.5 border-b border-line bg-surface px-1.5 pt-1.5">
      <div role="tablist" aria-label="Panel tabs" className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto">
        {tabs.map((tab, at) => {
          const key = tabKey(tab);
          const selected = key === active;
          const name = label(tab);
          const handlers = contextMenuHandlers(`Tab ${name}`, () => [
            { label: 'Close', onSelect: () => onClose(key) },
            ...(tabs.length > 1 ? [{ label: 'Close others', onSelect: () => onCloseOthers(key, 'others') }] : []),
            ...(at < tabs.length - 1
              ? [{ label: 'Close to the right', onSelect: () => onCloseOthers(key, 'right') }]
              : []),
            ...(menu ? [{ separator: true as const }, ...menu(tab)] : []),
          ]);
          return (
            <div
              key={key}
              data-panel-tab={key}
              className={`group flex max-w-44 min-w-0 flex-none items-center gap-1 rounded-t-md border border-b-0 py-1 pr-1 pl-2 text-xs ${
                selected
                  ? 'border-line bg-bg font-semibold text-text'
                  : 'border-transparent text-neutral-700 hover:bg-neutral-200'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                title={tab.kind === 'file' ? `${tab.path}${tab.line ? `:${tab.line}` : ''}` : name}
                onClick={() => onSelect(key)}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  onClose(key);
                }}
                {...handlers}
                className="flex min-w-0 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-inherit"
              >
                <span aria-hidden className="flex flex-none text-neutral-600 [&_svg]:size-3.5">
                  {ICON[tab.kind]}
                </span>
                <span className="min-w-0 truncate">{name}</span>
              </button>
              <button
                type="button"
                aria-label={`Close the ${name} tab`}
                title="Close the tab"
                onClick={() => onClose(key)}
                className={`flex size-4 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-300 hover:text-text [&_svg]:size-3 ${
                  selected ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                }`}
              >
                <CloseIcon />
              </button>
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (
        <MenuButton
          label="Open in the panel"
          icon
          width="w-56"
          title="Open another surface in the panel"
          menuChildren={(close) =>
            missing.map((one) => (
              <MenuItem
                key={tabKey(one.tab)}
                hint={one.hint}
                onClick={() => {
                  close();
                  onOpen(one.tab);
                }}
              >
                {one.label}
              </MenuItem>
            ))
          }
        >
          <PlusIcon />
        </MenuButton>
      )}
    </div>
  );
}
