import { useEffect, useMemo, useRef } from 'react';
import { contextMenuHandlers } from '../components/ui/context-menu';
import { TokenText } from '../components/ui/diff-tokens';
import { languageOfPath, useDualHighlighted } from '../components/ui/highlight';
import { useCopy } from '../lib/clipboard';
import { EditorMark, type FileOpener, fileMenuEntries, useSessionFile } from '../lib/editors';

/**
 * A file of the Session's folder in the right panel (t3code's file tab): its lines numbered and highlighted, the line a
 * link named marked and scrolled to, with Open in the editor and Copy path.
 */
export function FileTab({
  sessionId,
  path,
  repoId,
  line,
  folder,
  opener,
  onClose,
}: {
  sessionId: string;
  path: string;
  repoId: string | null;
  line: number | null;
  /** The folder the file is in on the console's machine, for Copy path. */
  folder: string | null;
  opener: FileOpener;
  onClose: () => void;
}) {
  const file = useSessionFile(sessionId, { path, repoId });
  const text = file.data?.text ?? null;
  const lines = useMemo(() => (text === null ? [] : text.replace(/\n$/, '').split('\n')), [text]);
  const tokens = useDualHighlighted(text ?? '', text === null ? null : languageOfPath(path));
  const marked = useRef<HTMLTableRowElement>(null);
  const [copied, copy] = useCopy();
  const absolute = folder ? `${folder.replace(/\/+$/, '')}/${path}` : null;
  const target = { path, repoId, ...(line ? { line } : {}) };
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls once the lines are drawn, and again for a new line
  useEffect(() => {
    marked.current?.scrollIntoView({ block: 'center' });
  }, [line, lines.length]);
  const menu = contextMenuHandlers(`File ${path}`, () => fileMenuEntries(opener, target, { absolute }));
  return (
    <section aria-label={`File ${path}`} className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2" {...menu}>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
          {path}
          {line ? <span className="text-neutral-700">:{line}</span> : null}
        </span>
        <button
          type="button"
          title={`Open ${path} in the editor`}
          onClick={() => opener.openIn(target)}
          className={TOOL}
        >
          {opener.current && <EditorMark id={opener.current} />}
          Open
        </button>
        <button type="button" onClick={() => copy(absolute ?? path)} className={TOOL}>
          {copied === 'copied' ? 'Copied' : 'Copy path'}
        </button>
        <button type="button" aria-label="Close the file" title="Close" onClick={onClose} className={TOOL}>
          ×
        </button>
      </div>
      {opener.error && (
        <p role="alert" className="m-0 border-b border-line px-3 py-1.5 text-xs text-accent-700">
          {opener.error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {file.isPending ? (
          <Note>Reading the file…</Note>
        ) : file.isError ? (
          <p role="alert" className="m-0 px-3 py-2 text-xs text-accent-700">
            Could not read the file: {file.error.message}
          </p>
        ) : file.data.binary ? (
          <Note>Binary file, not shown.</Note>
        ) : text === null ? (
          <Note>The file is not in the Session’s folder.</Note>
        ) : lines.length === 1 && lines[0] === '' ? (
          <Note>Empty file.</Note>
        ) : (
          <table className="min-w-full border-collapse font-mono text-xs leading-5">
            <tbody>
              {lines.map((content, at) => {
                const number = at + 1;
                const here = number === line;
                const highlighted = tokens?.[at];
                return (
                  <tr
                    // biome-ignore lint/suspicious/noArrayIndexKey: lines sit by position
                    key={at}
                    ref={here ? marked : undefined}
                    data-line={number}
                    aria-current={here ? 'true' : undefined}
                    className={here ? 'bg-accent-100' : ''}
                  >
                    <td className="w-px px-2 text-right align-top whitespace-nowrap text-neutral-500 select-none">
                      {number}
                    </td>
                    <td className="pr-4 whitespace-pre">
                      {highlighted ? <TokenText tokens={highlighted} /> : content}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {file.data?.truncated && <Note>Cut here: the file is longer than the panel reads.</Note>}
      </div>
    </section>
  );
}

function Note({ children }: { children: string }) {
  return <p className="m-0 px-3 py-2 text-xs text-neutral-700">{children}</p>;
}

const TOOL =
  'flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text';
