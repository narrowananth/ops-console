import { useEffect, useState } from 'react';
import { type OfficeBlock, type OfficeSection, readOffice } from './office';
import { readZip } from './zip';
import { ZoomText } from './zoom-text';

const HEADING = ['text-xl font-semibold', 'text-lg font-semibold', 'text-base font-semibold', 'text-sm font-semibold'];

function Block({ block }: { block: OfficeBlock }) {
  if (block.type === 'table')
    return (
      <table className="border-collapse text-xs">
        <tbody>
          {block.rows.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows sit by position
            <tr key={at}>
              {row.map((cell, column) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: cells sit by position
                <td key={column} className="border border-line px-2 py-1 align-top whitespace-pre-wrap">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  if (block.type === 'comment')
    return (
      <aside aria-label="Comment" className="rounded-md border-l-2 border-warn bg-warn/10 px-3 py-1.5 text-xs">
        <span className="font-semibold">{block.author || 'Comment'}:</span>{' '}
        <span className="whitespace-pre-wrap">{block.text}</span>
      </aside>
    );
  return block.level ? (
    <h4 className={`m-0 ${HEADING[Math.min(block.level, 4) - 1]}`}>{block.text}</h4>
  ) : (
    <p className="m-0 text-sm leading-relaxed whitespace-pre-wrap">{block.text}</p>
  );
}

/**
 * A Word, Excel or PowerPoint file, or its OpenDocument kin, as its text: paragraphs and headings, every sheet as a
 * table, every slide's text, and reviewers' comments. Pictures, charts and layout are left to the app that made it.
 */
export function OfficeView({ file, name }: { file: Blob; name: string }) {
  const [sections, setSections] = useState<OfficeSection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    file
      .arrayBuffer()
      .then((bytes) => readOffice(readZip(bytes), name))
      .then(setSections, (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  }, [file, name]);
  if (error)
    return (
      <p role="alert" className="m-0 p-6 text-sm text-accent-700">
        Could not read the file: {error}
      </p>
    );
  if (sections === null) return <p className="m-0 p-6 text-sm text-neutral-700">Reading the file…</p>;
  if (sections.every((section) => section.blocks.length === 0))
    return <p className="m-0 p-6 text-sm text-neutral-700">The file has no text.</p>;
  return (
    <ZoomText label="Document">
      <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
        {sections.map((section, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: sections sit by position
          <section key={at} aria-label={section.title ?? 'Document'} className="flex flex-col gap-2">
            {section.title && (
              <h3 className="m-0 border-b border-line pb-1 text-xs font-semibold tracking-wide text-neutral-700 uppercase">
                {section.title}
              </h3>
            )}
            {section.blocks.map((block, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks sit by position
              <Block key={index} block={block} />
            ))}
          </section>
        ))}
      </div>
    </ZoomText>
  );
}
