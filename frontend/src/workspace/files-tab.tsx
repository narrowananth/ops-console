import { pathInFolder } from '@ops-console/shared';
import { useState } from 'react';
import { contextMenuHandlers } from '../components/ui/context-menu';
import { desktopBridge } from '../lib/desktop';
import { type FileOpener, type FileTarget, fileMenuEntries } from '../lib/editors';
import { useFileMenu } from '../lib/queries';

/** A path from the filesystem's root: `/` on macOS and Linux, a drive letter or `\\` on Windows. */
const ABSOLUTE = /^(\/|[a-zA-Z]:[\\/]|\\\\)/;

/**
 * The Session folder's files in the right panel (t3code's files tab): type to narrow them by name, a click shows one in
 * a File tab, and a right click opens it in an editor, reveals it or copies its path.
 */
export function FilesTab({
  sessionId,
  folder,
  opener,
  onPreview,
  onClose,
}: {
  sessionId: string;
  folder: string | null;
  opener: FileOpener;
  onPreview: (target: FileTarget) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [dragOut] = useState(() => desktopBridge()?.dragOut);
  const files = useFileMenu(sessionId, query.trim(), true, true);
  const items = files.data?.items ?? [];
  return (
    <section aria-label="Files" className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <input
          aria-label="Find a file"
          placeholder="Find a file by name"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400"
        />
        <button
          type="button"
          aria-label="Close the files"
          title="Close"
          onClick={onClose}
          className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text"
        >
          ×
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {files.isPending ? (
          <p className="m-0 px-2 py-1.5 text-xs text-neutral-700">Listing the files…</p>
        ) : files.isError ? (
          <p role="alert" className="m-0 px-2 py-1.5 text-xs text-accent-700">
            Could not list the files: {files.error.message}
          </p>
        ) : items.length === 0 ? (
          <p className="m-0 px-2 py-1.5 text-xs text-neutral-700">
            {query.trim() ? 'No file has that in its name.' : 'No files in this Session’s folder yet.'}
          </p>
        ) : (
          <ul aria-label="Session files" className="m-0 flex list-none flex-col p-0">
            {items.map((item) => {
              const path = pathInFolder(item.path, folder) ?? item.path;
              const target: FileTarget = { path };
              const inside = pathInFolder(item.path, folder) !== null || !item.path.startsWith('/');
              const absolute = ABSOLUTE.test(item.path) ? item.path : folder ? `${folder}/${path}` : null;
              const menu = contextMenuHandlers(`File ${path}`, () =>
                fileMenuEntries(opener, target, {
                  absolute: folder ? `${folder}/${path}` : null,
                  preview: inside ? () => onPreview(target) : undefined,
                }),
              );
              return (
                <li key={item.path}>
                  <button
                    type="button"
                    title={item.repo ? `${item.repo}: ${item.path}` : item.path}
                    disabled={!inside}
                    onClick={() => onPreview(target)}
                    draggable={dragOut !== undefined && absolute !== null}
                    onDragStart={(event) => {
                      if (!dragOut || absolute === null) return;
                      // The app starts the OS drag with the file itself, into Finder, Explorer or another app.
                      event.preventDefault();
                      dragOut(absolute);
                    }}
                    {...menu}
                    className="flex w-full cursor-pointer items-baseline gap-2 rounded-md border-0 bg-transparent px-2 py-1 text-left text-xs text-text hover:bg-neutral-200 disabled:cursor-default disabled:opacity-60"
                  >
                    <span className="flex-none font-mono">{item.name}</span>
                    <span className="min-w-0 truncate text-neutral-600">{item.repo ?? item.dir}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
