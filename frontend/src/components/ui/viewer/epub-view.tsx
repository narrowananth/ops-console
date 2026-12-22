import { useEffect, useState } from 'react';
import { type Book, readEpub } from './epub';
import { readZip } from './zip';
import { ZoomText } from './zoom-text';

const NAV =
  'cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-40';

/** An EPUB book, one chapter at a time with Previous and Next. Its text only: pictures, styles and links are dropped. */
export function EpubView({ file }: { file: Blob }) {
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    file
      .arrayBuffer()
      .then((bytes) => readEpub(readZip(bytes)))
      .then(setBook, (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  }, [file]);
  if (error)
    return (
      <p role="alert" className="m-0 p-6 text-sm text-accent-700">
        Could not read the book: {error}
      </p>
    );
  if (book === null) return <p className="m-0 p-6 text-sm text-neutral-700">Reading the book…</p>;
  const chapter = book.chapters[at];
  if (!chapter) return <p className="m-0 p-6 text-sm text-neutral-700">The book has no chapters.</p>;
  return (
    <ZoomText
      label="Book"
      buttons={
        <>
          <button type="button" disabled={at === 0} onClick={() => setAt(at - 1)} className={NAV}>
            Previous
          </button>
          <span className="text-xs text-neutral-700">
            Chapter {at + 1} of {book.chapters.length}
          </span>
          <button
            type="button"
            disabled={at === book.chapters.length - 1}
            onClick={() => setAt(at + 1)}
            className={NAV}
          >
            Next
          </button>
        </>
      }
    >
      <article
        aria-label={chapter.title}
        className="w-full max-w-2xl p-6 text-sm leading-relaxed [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_p]:my-2 [&_ul]:list-disc"
      >
        {at === 0 && (
          <p className="m-0 mb-4 text-xs text-neutral-700">
            {book.title}
            {book.author ? ` · ${book.author}` : ''}
          </p>
        )}
        {/* Sanitised in readEpub: text tags only, no attribute, nothing that loads or runs. */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by DOMPurify with a tag allow-list */}
        <div dangerouslySetInnerHTML={{ __html: chapter.html }} />
      </article>
    </ZoomText>
  );
}
