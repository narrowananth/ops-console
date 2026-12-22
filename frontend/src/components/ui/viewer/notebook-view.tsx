import { useMemo } from 'react';
import { CodeBlock } from '../code-block';
import { Markdown } from '../markdown';
import { readNotebook } from './notebook';
import { ZoomText } from './zoom-text';

const PRE = 'm-0 overflow-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap';

/** A Jupyter notebook as its cells: Markdown drawn, code with its run number, and what each cell printed and drew. */
export function NotebookView({ text }: { text: string }) {
  const notebook = useMemo(() => {
    try {
      return readNotebook(text);
    } catch (failure) {
      return failure instanceof Error ? failure.message : String(failure);
    }
  }, [text]);
  if (typeof notebook === 'string')
    return (
      <p role="alert" className="m-0 p-6 text-sm text-accent-700">
        Could not read the notebook: {notebook}
      </p>
    );
  return (
    <ZoomText label="Notebook">
      <ol aria-label="Cells" className="m-0 flex w-full max-w-4xl list-none flex-col gap-3 p-4">
        {notebook.cells.map((cell, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: cells sit by position
          <li key={at} data-cell={cell.type} className="flex gap-2">
            <span className="w-12 flex-none pt-3 text-right font-mono text-[11px] text-neutral-600 select-none">
              {cell.type === 'code' ? `[${cell.count ?? ' '}]` : ''}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {cell.type === 'markdown' ? (
                <div className="px-1">
                  <Markdown source={cell.source} />
                </div>
              ) : (
                <CodeBlock text={cell.source} tone="light" className={`${PRE} border border-line bg-card`} />
              )}
              {cell.type === 'code' &&
                cell.outputs.map((shown, index) =>
                  shown.type === 'image' ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: outputs sit by position
                    <img key={index} src={shown.src} alt={shown.alt} className="max-w-full self-start bg-white" />
                  ) : shown.type === 'markdown' ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: outputs sit by position
                    <div key={index} className="px-1">
                      <Markdown source={shown.text} />
                    </div>
                  ) : (
                    <pre
                      // biome-ignore lint/suspicious/noArrayIndexKey: outputs sit by position
                      key={index}
                      className={`${PRE} ${shown.error ? 'bg-accent-100 text-accent-700' : 'bg-transparent text-text'}`}
                    >
                      {shown.text}
                    </pre>
                  ),
                )}
            </div>
          </li>
        ))}
      </ol>
    </ZoomText>
  );
}
