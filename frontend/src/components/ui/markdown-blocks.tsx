import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { copyImage, copyText, useCopyOf } from '../../lib/clipboard';
import { ChevronIcon, CopyIcon } from './icons';
import { item, menu } from './item';
import { tableForChat, tableToCsv, tableToHtml, tableToMarkdown, tableToPng } from './table-copy';

/** Puts text on the clipboard with an HTML flavour beside it, for a target that pastes rich text. */
async function copyRich(text: string, html: string): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') return copyText(text);
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    }),
  ]);
}

type Format = 'markdown' | 'csv' | 'html' | 'chat' | 'png';

const FORMATS: { format: Format; label: string }[] = [
  { format: 'markdown', label: 'Copy as Markdown' },
  { format: 'csv', label: 'Copy as CSV' },
  { format: 'html', label: 'Copy as HTML' },
  { format: 'chat', label: 'Copy for chat apps' },
  { format: 'png', label: 'Copy as PNG' },
];

/** A page served over plain http has no clipboard for images. */
const canCopyPng = () => typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';

/**
 * A table of the agent's reply with a copy menu under it (t3code `MarkdownTable`): Markdown, CSV, HTML, aligned
 * columns for chat apps, and a PNG. A formula copies as its TeX.
 */
export function MarkdownTable({ children }: { children: ReactNode }) {
  const holder = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [copied, copying] = useCopyOf();
  const list = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (!(event.target instanceof Node) || !holder.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const copy = (format: Format) => {
    setOpen(false);
    const table = holder.current?.querySelector('table');
    if (!table) return;
    if (format === 'png') return copying(copyImage(tableToPng(table)));
    if (format === 'html') {
      const html = tableToHtml(table);
      return copying(copyRich(html, `<meta charset="utf-8">${html}`));
    }
    if (format === 'chat') {
      const { text, html } = tableForChat(table);
      return copying(copyRich(text, html));
    }
    copying(copyText(format === 'csv' ? tableToCsv(table) : tableToMarkdown(table)));
  };
  const label = copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Not copied' : 'Copy table';
  return (
    <div ref={holder} data-markdown-table="" className="flex max-w-full flex-col">
      <div className="max-w-full overflow-x-auto">
        <table className="border-collapse text-xs wrap-normal">{children}</table>
      </div>
      <div data-find-ignore="" className="relative flex justify-end select-none">
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? list : undefined}
          onClick={() => setOpen((now) => !now)}
          className="flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text"
        >
          {copied === 'copied' ? (
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="m3 8.5 3.2 3.2L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <CopyIcon />
          )}
        </button>
        {open && (
          <div
            id={list}
            role="menu"
            data-slot="popover"
            aria-label="Copy table"
            className={`absolute top-7 right-0 z-30 flex w-48 flex-col ${menu}`}
          >
            {FORMATS.filter(({ format }) => format !== 'png' || canCopyPng()).map(({ format, label: name }) => (
              <button
                key={format}
                type="button"
                role="menuitem"
                onClick={() => copy(format)}
                className={`${item(false)} px-2 py-1.5 text-xs`}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A `<details>` of the agent's reply as a disclosure row (t3code `MarkdownDetails`): a chevron and the summary, the
 * body indented under it. Closed, the body stays in the page as `hidden="until-found"`, so the browser's find and the
 * Session's find bar open it on a match.
 */
export function MarkdownDetails({
  summary,
  open: openAtFirst,
  children,
}: {
  summary: ReactNode;
  open: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(openAtFirst);
  const body = useRef<HTMLDivElement>(null);
  const panel = useId();
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    // React 18 writes `hidden` as a boolean; `until-found` keeps the text findable.
    if (open) element.removeAttribute('hidden');
    else element.setAttribute('hidden', 'until-found');
    const reveal = () => setOpen(true);
    element.addEventListener('beforematch', reveal);
    return () => element.removeEventListener('beforematch', reveal);
  }, [open]);
  return (
    <div data-markdown-details={open ? 'open' : 'closed'} className="border-y border-line/60">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((now) => !now)}
        className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-0 py-2 text-left text-[13px] font-medium text-text"
      >
        <span className={`flex-none text-neutral-600 transition-transform ${open ? '' : '-rotate-90'}`}>
          <ChevronIcon />
        </span>
        <span className="min-w-0">{summary}</span>
      </button>
      <div ref={body} id={panel} className="flex flex-col gap-2 pb-3 pl-6">
        {children}
      </div>
    </div>
  );
}
