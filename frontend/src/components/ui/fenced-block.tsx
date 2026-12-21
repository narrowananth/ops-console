import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWrapCode } from '../../lib/chat-display';
import { COPY_FAILED, useCopy } from '../../lib/clipboard';
import { AttachmentViewer } from './attachment-viewer';
import { type TokenLine, useHighlighted } from './highlight';
import { draw } from './viewer/draw';
import { blockFile } from './viewer/kinds';

/** What a code block in a conversation may do beyond copy: run a shell block in the Session's terminals. */
export const CodeActions = createContext<{ runShell: ((command: string) => void) | null }>({ runShell: null });

/** The text around the blocks still streams: a Mermaid block shows its source and no block offers Run yet. */
export const StillStreaming = createContext(false);

const SHELLS = /^(?:sh|bash|zsh|fish|shell|powershell|pwsh)$/;

/**
 * A shell block that can run as written (t3code `MarkdownCodeBlock`): one or more lines, none ending in a continuation
 * `\`, and no control or invisible format character that would make the terminal get other text than the page shows.
 */
export function runnableCommand(lang: string, text: string): string | null {
  const command = text.trim();
  if (!SHELLS.test(lang.toLowerCase()) || command === '' || command.endsWith('\\')) return null;
  return /[\p{Cc}\p{Cf}]/u.test(command.replace(/\n/g, '')) ? null : command;
}

/** Highlighted lines, or the text as it is until the colours are ready. */
export function CodeLines({ text, lines }: { text: string; lines: TokenLine[] | null }) {
  if (lines === null) return text;
  return lines.map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines sit by position and never reorder
    <span key={index} className="block min-h-[1lh]">
      {line.map((token, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens sit by position in their line
          key={at}
          style={{
            color: token.color,
            fontStyle: (token.fontStyle ?? 0) & 1 ? 'italic' : undefined,
            fontWeight: (token.fontStyle ?? 0) & 2 ? 600 : undefined,
          }}
        >
          {token.content}
        </span>
      ))}
    </span>
  ));
}

const action =
  'flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-code-text/70 hover:bg-code-text/15 hover:text-code-text aria-pressed:bg-code-text/15';

/**
 * A fenced block of the agent's text, as t3code draws one: a header with its language, then Wrap lines, Run in
 * terminal for a shell block, Show diagram or code for Mermaid, Expand into the Viewer for a kind it draws, and Copy
 * code; the code below, coloured by Shiki. A Mermaid block shows its diagram once the text stops streaming.
 */
export function FencedBlock({
  lang,
  text,
  className = '',
  streaming: streamingProp,
}: {
  lang: string;
  text: string;
  /** Classes of the frame. */
  className?: string;
  /** The text still grows: Mermaid shows its source until it stops. */
  streaming?: boolean;
}) {
  const streamingAround = useContext(StillStreaming);
  const streaming = streamingProp ?? streamingAround;
  const [open, setOpen] = useState(false);
  const [copied, copy] = useCopy();
  const wrapDefault = useWrapCode();
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const { runShell } = useContext(CodeActions);
  const name = blockFile(lang);
  const mermaid = lang.toLowerCase() === 'mermaid';
  const [showCode, setShowCode] = useState(false);
  const diagram = mermaid && !streaming && text.trim() !== '' && !showCode;
  const wrapped = wrapOverride ?? wrapDefault;
  const lines = useHighlighted(text, diagram ? null : lang || null);
  const command = runShell && !streaming ? runnableCommand(lang, text) : null;
  const copyLabel = copied === 'copied' ? 'Copied' : copied === 'failed' ? COPY_FAILED : 'Copy code';
  return (
    <div
      data-code-block={lang || 'text'}
      data-wrap={wrapped && !diagram ? 'true' : 'false'}
      className={`min-w-0 overflow-hidden rounded-lg bg-code text-code-text ${className}`}
    >
      <div
        data-find-ignore=""
        className="flex items-center justify-between gap-2 py-1 pr-1 pl-3 font-mono text-[11px] text-code-text/70 select-none"
      >
        <span className="min-w-0 truncate">{lang || 'text'}</span>
        <span role="toolbar" aria-label="Code block actions" className="flex items-center gap-0.5">
          {!diagram && (
            <button
              type="button"
              aria-pressed={wrapped}
              aria-label={wrapped ? 'Disable line wrap' : 'Wrap lines'}
              title={wrapped ? 'Disable line wrap' : 'Wrap lines'}
              onClick={() => setWrapOverride(!wrapped)}
              className={action}
            >
              <Svg>
                <path d="M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H9m1.5-1.5L9 12l1.5 1.5M2.5 12h4" />
              </Svg>
            </button>
          )}
          {command !== null && (
            <button
              type="button"
              aria-label="Run in terminal"
              title="Run in terminal"
              onClick={() => runShell?.(command)}
              className={action}
            >
              <Svg>
                <path d="M5 3.5v9l7-4.5z" />
              </Svg>
            </button>
          )}
          {mermaid && !streaming && text.trim() !== '' && (
            <button
              type="button"
              aria-label={showCode ? 'Show diagram' : 'Show code'}
              title={showCode ? 'Show diagram' : 'Show code'}
              onClick={() => setShowCode((now) => !now)}
              className={action}
            >
              <Svg>
                {showCode ? (
                  <path d="M3 3h4v4H3zM9 9h4v4H9zM7 5h3a1 1 0 0 1 1 1v3" />
                ) : (
                  <path d="m6 4.5-3.5 3.5L6 11.5M10 4.5l3.5 3.5-3.5 3.5" />
                )}
              </Svg>
            </button>
          )}
          {name !== null && (
            <button
              type="button"
              aria-label="Expand"
              title="Open in the Viewer"
              onClick={() => setOpen(true)}
              className={action}
            >
              <Svg>
                <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
              </Svg>
            </button>
          )}
          <button type="button" aria-label={copyLabel} title={copyLabel} onClick={() => copy(text)} className={action}>
            <Svg>
              {copied === 'copied' ? (
                <path d="m3 8.5 3.2 3.2L13 4.5" />
              ) : (
                <>
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                  <path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3v5.5A1.5 1.5 0 0 0 3.5 10H4" />
                </>
              )}
            </Svg>
          </button>
        </span>
      </div>
      {diagram ? (
        <MermaidDiagram
          source={text}
          onExpand={() => setOpen(true)}
          fallback={<Code text={text} lines={null} wrapped={wrapped} />}
        />
      ) : (
        <Code text={text} lines={lines} wrapped={wrapped} />
      )}
      {open &&
        name !== null &&
        // A block inside a zoomed file would inherit its zoom, so the Viewer opens on the page, not under the block.
        createPortal(<AttachmentViewer viewed={{ name, text }} onClose={() => setOpen(false)} />, document.body)}
    </div>
  );
}

function Code({ text, lines, wrapped }: { text: string; lines: TokenLine[] | null; wrapped: boolean }) {
  return (
    <pre
      data-lang=""
      className={`m-0 overflow-x-auto px-3 pt-0.5 pb-2.5 font-mono text-xs leading-relaxed ${wrapped ? 'break-words whitespace-pre-wrap' : 'whitespace-pre'}`}
    >
      <code>
        <CodeLines text={text} lines={lines} />
      </code>
    </pre>
  );
}

/**
 * A Mermaid diagram drawn in place, as an image of its SVG, which runs nothing; a click opens it in the Viewer. While
 * it draws, and when the source does not read, the code shows.
 */
function MermaidDiagram({ source, onExpand, fallback }: { source: string; onExpand: () => void; fallback: ReactNode }) {
  const [svg, setSvg] = useState<string | null | 'failed'>(null);
  useEffect(() => {
    let live = true;
    setSvg(null);
    draw('mermaid', source).then(
      (drawn) => {
        if (live) setSvg(drawn);
      },
      () => {
        if (live) setSvg('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [source]);
  if (svg === null || svg === 'failed') return fallback;
  return (
    <button
      type="button"
      title="Open the diagram in the Viewer"
      onClick={onExpand}
      className="block w-full cursor-zoom-in border-0 bg-white p-3"
    >
      <img
        alt="Mermaid diagram"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
        className="mx-auto block h-auto max-h-[28rem] max-w-full"
      />
    </button>
  );
}

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}
