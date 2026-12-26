import { useEffect, useMemo, useRef, useState } from 'react';
import { ResultView } from '../../devtools/result-tables';
import { apiBlob } from '../../lib/api';
import { copyLabel, useCopy } from '../../lib/clipboard';
import { imageAddress } from '../../lib/image-address';
import { useMediaUrl } from '../../lib/media-ticket';
import { Button } from './button';
import { CodeBlock } from './code-block';
import { DiagramView } from './viewer/diagram-view';
import { EpubView } from './viewer/epub-view';
import { FontView } from './viewer/font-view';
import { HtmlView } from './viewer/html-view';
import { asOpsResult, parseJson } from './viewer/json';
import { JsonTree } from './viewer/json-tree';
import {
  DRAWN,
  NOTEBOOK_LIMIT,
  PARSED,
  RENDER_LIMIT,
  streamedKind,
  TEXT_SHOWN,
  type ViewKind,
  viewKind,
} from './viewer/kinds';
import { MarkdownView } from './viewer/markdown-view';
import { NotebookView } from './viewer/notebook-view';
import { OfficeView } from './viewer/office-view';
import { PdfView } from './viewer/pdf-view';
import { TableView } from './viewer/table-view';
import { ZoomText } from './viewer/zoom-text';
import { ZoomableImage } from './viewer/zoomable-image';
import { type MediaHooks, ZoomableVideo } from './viewer/zoomable-video';

export const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The daemon's address for a saved file: its path ends `attachments/<session id>/<file>`. */
export function attachmentAddress(path: string): string {
  const [file = '', sessionId = ''] = path.split('/').reverse();
  return `/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(file)}`;
}

/** The daemon's address for a file the agent wrote for the operator. */
export const outputAddress = (sessionId: string, name: string) =>
  `/sessions/${encodeURIComponent(sessionId)}/outputs/${encodeURIComponent(name)}`;

/**
 * What the Viewer opens: a file on this page, an attachment saved by the daemon, a file at a daemon address, or text
 * already on the page, such as a code block.
 */
export type Viewed =
  | { name: string; file: File }
  | { name: string; path: string }
  | { name: string; address: string }
  | { name: string; text: string };

/** The daemon address a Viewed is fetched from; null for one the page holds. */
const daemonAddress = (viewed: Viewed) =>
  'file' in viewed || 'text' in viewed ? null : 'address' in viewed ? viewed.address : attachmentAddress(viewed.path);

/**
 * A streamed file's hooks: when the element stops partway (its Media ticket ran out), a fresh ticket, and the new
 * element picks up at the same time, playing if it was. A stop before the fresh ticket's URL loaded is the file's own
 * fault.
 */
function useResume(renew: () => void, fail: () => void): MediaHooks {
  const resume = useRef<{ at: number; playing: boolean } | null>(null);
  const renewing = useRef(false);
  return {
    onReady: (element) => {
      renewing.current = false;
      const held = resume.current;
      if (held === null) return;
      resume.current = null;
      element.currentTime = held.at;
      if (held.playing) void element.play().catch(() => {});
    },
    onFailed: (element) => {
      if (renewing.current) return fail();
      renewing.current = true;
      resume.current = { at: element.currentTime, playing: !element.paused };
      renew();
    },
  };
}

/** The kinds an element shows from an address. */
const ADDRESSED = new Set<ViewKind>(['image', 'svg', 'pdf', 'video', 'audio']);

/** What the daemon or the page holds for a Viewed, as bytes. */
const initialBlob = (viewed: Viewed) =>
  'file' in viewed ? viewed.file : 'text' in viewed ? new Blob([viewed.text], { type: 'text/plain' }) : null;

/** JSON that did not parse: the parser's message and line above the source. */
function ParseError({ message, line, source }: { message: string; line: number; source: string }) {
  return (
    <ZoomText label="JSON">
      <div className="flex w-full flex-col gap-2 p-4">
        <p role="alert" className="m-0 text-sm text-accent-700">
          Could not read the JSON, line {line}: {message}
        </p>
        <CodeBlock
          text={source}
          tone="light"
          className="m-0 overflow-auto rounded-lg bg-card p-3 font-mono text-xs whitespace-pre-wrap"
        />
      </div>
    </ZoomText>
  );
}

/** A `.json` or `.jsonl` as a tree, or as the Result table when it holds one `ops-result` object. */
function JsonView({ text, lines }: { text: string; lines: boolean }) {
  const parsed = useMemo(() => parseJson(text, lines), [text, lines]);
  if (!parsed.ok) return <ParseError message={parsed.message} line={parsed.line} source={text} />;
  const result = lines ? null : asOpsResult(parsed.value);
  if (result)
    return (
      <div className="w-full self-start p-4">
        <div className="rounded-lg border border-line p-3">
          <ResultView part={result} connections={[]} />
        </div>
      </div>
    );
  return <JsonTree value={parsed.value} lines={lines} />;
}

/**
 * A file, or a code block's text, opened over the page by its type: a Markdown, JSON, CSV, Mermaid, Graphviz or Jupyter
 * file drawn, with a Source toggle; a font in its face; an Office file or an EPUB book as its text; an image, PDF, HTML or SVG file as itself, in a frame that runs no script and reaches no
 * network; text as text; anything else to download. Escape, Close and a click on the dimmed page close it.
 */
export function AttachmentViewer({
  viewed,
  onClose,
  onAnnotate,
}: {
  viewed: Viewed;
  onClose: () => void;
  /** An image in a message being written: Annotate opens it to draw on. */
  onAnnotate?: (image: Blob) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [blob, setBlob] = useState<Blob | null>(() => initialBlob(viewed));
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [download, setDownload] = useState<string | null>(null);
  const [view, setView] = useState<'rendered' | 'source'>('rendered');
  const [copied, copy] = useCopy();
  // A daemon video or audio file streams from its address with a Media ticket, seeking as it plays, never loaded whole.
  const address = daemonAddress(viewed);
  const streamed = address === null ? null : streamedKind(viewed.name);
  const media = useMediaUrl(streamed ? address : null);
  const resume = useResume(media.renew, () => setError('The file could not be played.'));

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  useEffect(() => {
    const box = dialog.current;
    if (!box) return;
    // Anywhere in the Viewer a pinch is the Viewer's and never the browser's own page zoom. A view that zooms has handled
    // it already; this stops it over the header, a file with nothing to zoom and the dimmed page.
    const keep = (event: Event) => {
      if (!(event instanceof WheelEvent) || event.ctrlKey) event.preventDefault();
    };
    const names = ['wheel', 'gesturestart', 'gesturechange'];
    for (const name of names) box.addEventListener(name, keep, { passive: false });
    return () => {
      for (const name of names) box.removeEventListener(name, keep);
    };
  }, []);
  useEffect(() => {
    if (address === null || streamed) return;
    apiBlob(address).then(setBlob, (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : String(failure)),
    );
  }, [address, streamed]);
  const kind = streamed ?? (blob ? viewKind(blob.type, viewed.name) : null);
  const saveAs = streamed ? media.url : download;
  // An image, SVG, PDF, video or audio file shows from an address of its own type; the other kinds draw from the file.
  const shown = streamed || !kind || !ADDRESSED.has(kind) ? saveAs : url;
  const failed = error ?? media.error;
  // A drawn type is read whole up to 2 MB; a larger file, and any other text, shows only its first 256 KB as source.
  const limit = kind === 'notebook' ? NOTEBOOK_LIMIT : DRAWN.has(kind ?? 'other') ? RENDER_LIMIT : TEXT_SHOWN;
  const cut = blob !== null && blob.size > limit;
  const readable = kind === 'text' || (kind !== null && DRAWN.has(kind));
  useEffect(() => {
    if (!blob) return;
    // Download's address is typed as bytes, so opened by itself it saves the file and never shows it as a page.
    const made = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    setDownload(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  useEffect(() => {
    if (!blob || !kind || !ADDRESSED.has(kind)) return;
    let current = true;
    let made: string | null = null;
    // The daemon never serves SVG as a page (its type is bytes), so the Viewer types it for the `<img>`.
    void imageAddress(kind === 'svg' ? new Blob([blob], { type: 'image/svg+xml' }) : blob).then((address) => {
      made = address;
      if (current) setUrl(address);
      else URL.revokeObjectURL(address);
    });
    return () => {
      current = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [blob, kind]);
  useEffect(() => {
    if (!blob || !readable) return;
    (cut ? blob.slice(0, TEXT_SHOWN) : blob).text().then(setText, () => setError('The file could not be read.'));
  }, [blob, cut, readable]);

  // HTML and SVG draw from the file itself, whatever its size; only the types the page parses need it whole.
  const drawn = kind !== null && DRAWN.has(kind) && !(cut && PARSED.has(kind));
  const source = view === 'source' || !drawn;
  const note = cut ? '\n… the rest is cut here. Download shows all of it.' : undefined;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-label={viewed.name}
      onCancel={(event) => {
        // React bubbles `cancel` up the tree, so Escape in a Viewer opened inside this one must not close this one.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto flex max-h-[calc(100vh-48px)] w-[min(1100px,calc(100vw-48px))] flex-col overflow-hidden rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/55"
    >
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="m-0 min-w-0 flex-1 truncate font-mono text-sm font-semibold">{viewed.name}</h2>
        {blob && <span className="font-mono text-xs text-neutral-700">{size(blob.size)}</span>}
        {drawn && (
          <fieldset aria-label="View" className="m-0 flex rounded-md border border-line p-0.5">
            {(['rendered', 'source'] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={view === choice}
                onClick={() => setView(choice)}
                className={`cursor-pointer rounded border-0 px-2 py-0.5 text-xs capitalize ${view === choice ? 'bg-neutral-200 font-semibold text-text' : 'bg-transparent text-neutral-700 hover:text-text'}`}
              >
                {choice}
              </button>
            ))}
          </fieldset>
        )}
        {text !== null && text !== '' && (
          <button
            type="button"
            onClick={() => copy(text)}
            className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text"
          >
            {copyLabel(copied, 'Copy')}
          </button>
        )}
        {onAnnotate && blob && kind === 'image' && (
          <button
            type="button"
            onClick={() => onAnnotate(blob)}
            className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text"
          >
            Annotate
          </button>
        )}
        {saveAs && (
          <a
            href={saveAs}
            download={viewed.name}
            className="rounded-md px-2 py-1 text-xs text-neutral-700 no-underline hover:bg-neutral-200 hover:text-text"
          >
            Download
          </a>
        )}
        <Button className="px-2.5 py-1 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex min-h-40 flex-1 items-center justify-center overflow-auto bg-bg">
        {failed ? (
          <p role="alert" className="m-0 p-6 text-sm text-accent-700">
            Could not open the file: {failed}
          </p>
        ) : !shown || !kind || (readable && text === null) ? (
          <p className="m-0 p-6 text-sm text-neutral-700">Opening…</p>
        ) : kind === 'image' || (kind === 'svg' && !source) ? (
          <ZoomableImage key={shown} src={shown} alt={viewed.name} />
        ) : kind === 'pdf' ? (
          <PdfView src={shown} name={viewed.name} />
        ) : kind === 'html' && !source && blob ? (
          <HtmlView file={blob} name={viewed.name} />
        ) : kind === 'video' ? (
          <ZoomableVideo key={shown} src={shown} name={viewed.name} {...resume} />
        ) : kind === 'audio' ? (
          // biome-ignore lint/a11y/useMediaCaption: an operator's file has no caption track
          <audio
            key={shown}
            src={shown}
            controls
            className="m-6 w-full max-w-xl"
            onLoadedMetadata={(event) => resume.onReady?.(event.currentTarget)}
            onError={(event) => resume.onFailed?.(event.currentTarget)}
          />
        ) : !source && kind === 'markdown' ? (
          <MarkdownView source={text ?? ''} />
        ) : !source && (kind === 'json' || kind === 'jsonl') ? (
          <JsonView text={text ?? ''} lines={kind === 'jsonl'} />
        ) : !source && (kind === 'csv' || kind === 'tsv') ? (
          <TableView text={text ?? ''} delimiter={kind === 'csv' ? ',' : '\t'} />
        ) : !source && kind === 'notebook' ? (
          <NotebookView text={text ?? ''} />
        ) : kind === 'font' && blob ? (
          <FontView file={blob} name={viewed.name} />
        ) : kind === 'office' && blob ? (
          <OfficeView file={blob} name={viewed.name} />
        ) : kind === 'epub' && blob ? (
          <EpubView file={blob} />
        ) : !source && (kind === 'mermaid' || kind === 'dot') ? (
          <DiagramView kind={kind} source={text ?? ''} name={viewed.name} />
        ) : readable ? (
          <ZoomText label="Source">
            <CodeBlock
              text={text ?? ''}
              note={note}
              tone="light"
              wrapperClassName="w-full"
              className="m-0 w-full p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap"
            />
          </ZoomText>
        ) : (
          <p className="m-0 p-6 text-sm text-neutral-700">No preview for this kind of file. Download opens it.</p>
        )}
      </div>
    </dialog>
  );
}

export function PaperClip({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="flex-none">
      <path
        d="M13 7.5 8 12.5a3.2 3.2 0 0 1-4.5-4.5l5.3-5.3a2.1 2.1 0 0 1 3 3L6.6 10.9a1 1 0 0 1-1.5-1.5L10 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
