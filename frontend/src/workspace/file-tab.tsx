import { ErrorCode } from '@ops-console/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { AttachmentViewer } from '../components/ui/attachment-viewer';
import { contextMenuHandlers } from '../components/ui/context-menu';
import { TokenText } from '../components/ui/diff-tokens';
import { languageOfPath, useDualHighlighted } from '../components/ui/highlight';
import { previewable } from '../components/ui/viewer/kinds';
import { ApiError } from '../lib/api';
import { useCopy } from '../lib/clipboard';
import { EditorMark, type FileOpener, fileMenuEntries, useSaveSessionFile, useSessionFile } from '../lib/editors';
import { useStored } from '../lib/remember';

const EDIT = z.object({ text: z.string(), base: z.string().nullable() }).nullable();
type Edit = z.infer<typeof EDIT>;

/**
 * A file of the Session's folder in the right panel (t3code's file tab): its lines numbered and highlighted, the line a
 * link named marked and scrolled to, with Open in the editor and Copy path. Edit turns it into a text box; Save writes
 * it back, and a file that changed on disk since it opened is said so, with Overwrite and Reload to choose from.
 * Preview opens the Viewer on the file's bytes, for what the Viewer draws: a notebook, a font, an Office file, a book,
 * Markdown, an image.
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
  const save = useSaveSessionFile(sessionId);
  // The edit while the box is open, and the version of the file it started from: kept until Save or Cancel.
  const [draft, setDraft] = useStored<Edit>(
    `workspace.file-edit.${sessionId}.${repoId ?? ''}:${path}`,
    EDIT,
    null,
    'typing',
  );
  const editable = file.data !== undefined && !file.data.binary && !file.data.truncated;
  const changedOnDisk =
    draft !== null &&
    ((save.error instanceof ApiError && save.error.code === ErrorCode.FileChanged) ||
      (file.data !== undefined && file.data.version !== draft.base));
  const write = (force: boolean) => {
    if (draft === null) return;
    const { text: sent, base } = draft;
    void save.mutateAsync({ path, ...(repoId ? { repo_id: repoId } : {}), text: sent, base_version: base, force }).then(
      // Words typed while it saved stay open, as an edit of the version saved.
      (saved) =>
        setDraft((now) => (now === null || now.text === sent ? null : { text: now.text, base: saved.version })),
      () => {}, // The tab shows the error.
    );
  };
  const [previewing, setPreviewing] = useState(false);
  const name = path.split('/').at(-1) ?? path;
  // One object while the Viewer is open: a new one would have it read the file again.
  const viewed = useMemo(
    () => ({
      name,
      address: `/sessions/${encodeURIComponent(sessionId)}/file/raw?${new URLSearchParams({
        path,
        ...(repoId ? { repo_id: repoId } : {}),
      })}`,
    }),
    [name, sessionId, path, repoId],
  );
  // Reads the disk again: the kept read may predate the change Save was refused for.
  const reload = async () => {
    save.reset();
    const fresh = (await file.refetch()).data;
    setDraft(fresh ? { text: fresh.text ?? '', base: fresh.version } : null);
  };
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
        {draft === null && previewable(path) && (
          <button
            type="button"
            aria-label={`Preview ${name}`}
            title={`Preview ${name}`}
            onClick={() => setPreviewing(true)}
            className={TOOL}
          >
            Preview
          </button>
        )}
        {draft === null ? (
          editable && (
            <button
              type="button"
              title="Edit the file here"
              onClick={() => setDraft({ text: file.data?.text ?? '', base: file.data?.version ?? null })}
              className={TOOL}
            >
              Edit
            </button>
          )
        ) : (
          <>
            <button
              type="button"
              disabled={save.isPending || draft.text === (file.data?.text ?? '')}
              onClick={() => write(false)}
              className={`${TOOL} font-semibold text-text disabled:cursor-default disabled:opacity-50`}
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => {
                save.reset();
                setDraft(null);
              }}
              className={TOOL}
            >
              Cancel
            </button>
          </>
        )}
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
      {changedOnDisk && (
        <div role="alert" className="flex items-center gap-2 border-b border-line bg-warn/10 px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">
            {file.data?.version === null
              ? 'The file was deleted on disk since you opened it.'
              : 'The file changed on disk since you opened it. Saving now overwrites that change.'}
          </span>
          <button type="button" onClick={() => write(true)} className={TOOL}>
            Overwrite
          </button>
          <button type="button" onClick={() => void reload()} className={TOOL}>
            Reload
          </button>
        </div>
      )}
      {save.isError && !changedOnDisk && (
        <p role="alert" className="m-0 border-b border-line px-3 py-1.5 text-xs text-accent-700">
          Could not save the file: {save.error.message}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {draft !== null ? (
          <textarea
            aria-label={`Edit ${path}`}
            value={draft.text}
            spellCheck={false}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                event.stopPropagation();
                write(false);
              }
            }}
            className="block h-full min-h-full w-full resize-none border-0 bg-bg p-3 font-mono text-xs leading-5 text-text outline-none"
          />
        ) : file.isPending ? (
          <Note>Reading the file…</Note>
        ) : file.isError ? (
          <p role="alert" className="m-0 px-3 py-2 text-xs text-accent-700">
            Could not read the file: {file.error.message}
          </p>
        ) : file.data.binary ? (
          <Note>{previewable(path) ? 'Binary file: Preview draws it.' : 'Binary file, not shown.'}</Note>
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
      {previewing && <AttachmentViewer viewed={viewed} onClose={() => setPreviewing(false)} />}
    </section>
  );
}

function Note({ children }: { children: string }) {
  return <p className="m-0 px-3 py-2 text-xs text-neutral-700">{children}</p>;
}

const TOOL =
  'flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text';
