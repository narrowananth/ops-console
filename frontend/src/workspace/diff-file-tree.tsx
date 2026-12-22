import type { SessionDiffFile } from '@ops-console/shared';
import { useState } from 'react';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';

type Folder = { name: string; path: string; folders: Folder[]; files: SessionDiffFile[] };

/** The changed files as folders, a folder with one folder and no file in it joined to it (`src/app`), folders first. */
export function treeOf(files: SessionDiffFile[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], files: [] };
  for (const file of files) {
    const parts = file.name.split('/');
    parts.pop();
    let at = root;
    for (const part of parts) {
      const path = at.path ? `${at.path}/${part}` : part;
      let next = at.folders.find((folder) => folder.path === path);
      if (!next) {
        next = { name: part, path, folders: [], files: [] };
        at.folders.push(next);
      }
      at = next;
    }
    at.files.push(file);
  }
  const compact = (folder: Folder): Folder => {
    let current = { ...folder, folders: folder.folders.map(compact) };
    while (current.files.length === 0 && current.folders.length === 1 && current.name !== '') {
      const only = current.folders[0] as Folder;
      current = { ...only, name: `${current.name}/${only.name}` };
    }
    current.folders.sort((a, b) => a.name.localeCompare(b.name));
    current.files.sort((a, b) => a.name.localeCompare(b.name));
    return current;
  };
  return compact(root);
}

const base = (name: string) => name.slice(name.lastIndexOf('/') + 1);

/** The Diff panel's file tree: a click shows that file, opened, in the diff beside it. */
export function DiffFileTree({
  files,
  selected,
  label,
  onSelect,
  menu,
}: {
  files: SessionDiffFile[];
  selected: string | null;
  label: string;
  onSelect: (path: string) => void;
  /** A file row's right-click menu. */
  menu?: (path: string) => ContextMenuEntry[];
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (path: string) =>
    setClosed((now) => {
      const next = new Set(now);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const draw = (folder: Folder, depth: number) => (
    <>
      {folder.folders.map((child) => (
        <li key={`d:${child.path}`}>
          <button
            type="button"
            aria-expanded={!closed.has(child.path)}
            onClick={() => toggle(child.path)}
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
            className={ROW}
          >
            <span aria-hidden className="w-3 flex-none text-neutral-600">
              {closed.has(child.path) ? '▸' : '▾'}
            </span>
            <span className="truncate text-neutral-700">{child.name}</span>
          </button>
          {!closed.has(child.path) && <ul className="m-0 list-none p-0">{draw(child, depth + 1)}</ul>}
        </li>
      ))}
      {folder.files.map((file) => (
        <li key={`f:${file.name}`}>
          <button
            type="button"
            aria-current={selected === file.name ? 'true' : undefined}
            title={file.name}
            onClick={() => onSelect(file.name)}
            {...(menu ? contextMenuHandlers(`File ${file.name}`, () => menu(file.name)) : {})}
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
            className={`${ROW} ${selected === file.name ? 'bg-neutral-200 font-semibold' : ''}`}
          >
            <span aria-hidden className="w-3 flex-none" />
            <span className="min-w-0 flex-1 truncate">{base(file.name)}</span>
            <span className="flex-none font-mono text-[11px]">
              <span className="text-diff-add-text">+{file.additions}</span>{' '}
              <span className="text-diff-del-text">−{file.deletions}</span>
            </span>
          </button>
        </li>
      ))}
    </>
  );
  return (
    <nav aria-label={label} className="min-h-0 overflow-y-auto border-l border-line py-2">
      <ul className="m-0 list-none p-0">{draw(treeOf(files), 0)}</ul>
    </nav>
  );
}

const ROW =
  'flex w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent py-1 pr-2 text-left text-xs text-text hover:bg-neutral-200';
