import { type Part, type ToolCall, ToolCallKind, ToolCallStatus } from '@ops-console/shared';
import { type ReactNode, useContext, useId, useState } from 'react';
import { CodeLines } from '../components/ui/fenced-block';
import { languageOfPath, useHighlighted } from '../components/ui/highlight';
import { FileChange } from './file-change';
import { ToolImages } from './session-image';
import { MessagePagesContext, WorkFolder } from './timeline-context';
import { type Placed, readText, summarizeWork, toolLabel, type WorkPart } from './timeline-model';

type Step = Extract<Part, { kind: 'step' }>;

/** The words of a row: the verb, then what it acted on; an MCP or other tool says what the step says. */
function rowWords(step: Step, root: string | null): { verb: string; subject: string | null } {
  const tool = step.tool as ToolCall;
  if (tool.kind === ToolCallKind.Mcp || tool.kind === ToolCallKind.Other) {
    const running = tool.status === ToolCallStatus.Running;
    return {
      verb: tool.status === ToolCallStatus.Failed ? 'Failed' : running ? 'Running' : 'Used',
      subject: step.text,
    };
  }
  return toolLabel(tool, root);
}

const ICON_PATHS: Record<ToolCallKind, ReactNode> = {
  [ToolCallKind.Command]: <path d="m4 17 6-5-6-5M12 19h8" />,
  [ToolCallKind.Read]: <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4" />,
  [ToolCallKind.Search]: <path d="m21 21-4.3-4.3M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z" />,
  [ToolCallKind.FileSearch]: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  [ToolCallKind.Web]: (
    <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  ),
  [ToolCallKind.Mcp]: <path d="M12 2v6M8 8h8v4a4 4 0 0 1-8 0zM12 16v6" />,
  [ToolCallKind.Other]: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-2.4z" />,
};

function KindIcon({ kind }: { kind: ToolCallKind | 'edit' | 'group' }) {
  const path =
    kind === 'edit' ? (
      <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    ) : kind === 'group' ? (
      <path d="M4 6h16M4 12h16M4 18h10" />
    ) : (
      ICON_PATHS[kind]
    );
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="flex-none"
    >
      {path}
    </svg>
  );
}

function Chevron({ open, shown }: { open: boolean; shown: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      aria-hidden
      className={`flex-none text-neutral-600 transition-transform ${open ? 'rotate-90' : ''} ${shown || open ? '' : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'}`}
    >
      <path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

const ROW =
  'group/row flex w-full min-w-0 items-center gap-2 rounded-md border-0 bg-transparent px-1 py-0.5 text-left text-xs text-neutral-700 hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-accent';

const PANEL =
  'm-0 max-h-80 overflow-auto rounded-md bg-code px-3 py-2 font-mono text-[11px] leading-relaxed text-code-text';

/** The output of a call, with a note when it was cut, highlighted as the file's language for a read. */
function OutputPanel({ tool }: { tool: ToolCall }) {
  const read = tool.kind === ToolCallKind.Read;
  const text = read && tool.output !== undefined ? readText(tool.output) : (tool.output ?? '');
  const lang = read && tool.path ? languageOfPath(tool.path) : null;
  const lines = useHighlighted(text, lang);
  const pages = useContext(MessagePagesContext);
  const cut =
    tool.truncated === true
      ? tool.kind === ToolCallKind.Command
        ? 'Only the last 16,000 characters are kept.'
        : 'Only the first 16,000 characters are kept.'
      : null;
  return (
    <div data-output={tool.kind} className="flex flex-col gap-1 pt-1 pb-1.5 pl-6">
      {tool.kind === ToolCallKind.Command && tool.command && (
        <pre data-panel="command" className={`${PANEL} whitespace-pre-wrap break-words`}>
          <span className="select-none text-code-text/50">$ </span>
          {tool.command}
        </pre>
      )}
      {tool.description && <p className="m-0 text-xs text-neutral-700">{tool.description}</p>}
      {tool.output === undefined ? (
        <p className="m-0 text-xs text-neutral-600">
          {tool.status === ToolCallStatus.Running ? 'Waiting for the output…' : 'No output was kept.'}
        </p>
      ) : text.trim() === '' ? (
        <p className="m-0 text-xs text-neutral-600">No output.</p>
      ) : (
        <pre data-panel="output" className={`${PANEL} whitespace-pre`}>
          <code>
            <CodeLines text={text} lines={lines} />
          </code>
        </pre>
      )}
      {pages && tool.images && tool.images.length > 0 && <ToolImages sessionId={pages.sessionId} names={tool.images} />}
      {(cut || (tool.exit_code !== undefined && tool.exit_code !== null && tool.exit_code !== 0)) && (
        <p className="m-0 text-xs text-neutral-600">
          {tool.exit_code ? `Exit code ${tool.exit_code}. ` : ''}
          {cut}
        </p>
      )}
    </div>
  );
}

/** One tool step: its icon, what it did to what, and the call's output once opened. */
function ToolRow({ step, root }: { step: Step; root: string | null }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const tool = step.tool as ToolCall;
  const { verb, subject } = rowWords(step, root);
  const failed = tool.status === ToolCallStatus.Failed;
  const running = tool.status === ToolCallStatus.Running;
  const label = [verb, subject].filter(Boolean).join(' ');
  return (
    <li data-tool={tool.kind} data-status={tool.status} className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        aria-label={failed ? `${label}, tool call failed` : label}
        title={step.tip ?? label}
        onClick={() => setOpen((now) => !now)}
        className={ROW}
      >
        <span className={failed ? 'text-accent-700' : 'text-neutral-600'}>
          <KindIcon kind={tool.kind} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="flex-none">{verb}</span>
          {subject && (
            <span
              className={`min-w-0 truncate text-text/80 ${tool.kind === ToolCallKind.Command || tool.kind === ToolCallKind.Read ? 'font-mono text-[11px]' : ''}`}
            >
              {subject}
            </span>
          )}
        </span>
        {running && (
          <span
            aria-hidden
            className="size-3 flex-none animate-spin rounded-full border-2 border-accent border-t-transparent"
          />
        )}
        {failed && <span className="flex-none font-semibold text-accent-700">failed</span>}
        <Chevron open={open} shown={false} />
      </button>
      {open && (
        <div id={panel}>
          <OutputPanel tool={tool} />
        </div>
      )}
    </li>
  );
}

/** One row of the work log: a tool step, or a file the agent changed. */
function WorkRow({ part, root }: { part: WorkPart; root: string | null }) {
  if (part.kind === 'diff')
    return (
      <li className="list-none">
        <FileChange file={part.file} lines={part.lines} />
      </li>
    );
  return <ToolRow step={part} root={root} />;
}

/**
 * A run of the agent's work, as t3code's work log draws it. One row shows as itself. Several fold under a summary
 * such as "Read 3 files and ran 2 commands", red when the last call failed. While the run is live and a call is
 * still going, the row says what it does now; opened, the whole run lists.
 */
export function WorkGroup({
  rows,
  live,
  root: given,
}: {
  rows: Placed<WorkPart>[];
  /** The turn is streaming and this run is its last segment. */
  live: boolean;
  /** The Session's folder: paths inside it show from there. Left out, the timeline's `WorkFolder`. */
  root?: string | null;
}) {
  const folder = useContext(WorkFolder);
  const root = given === undefined ? folder : given;
  const [open, setOpen] = useState(false);
  const list = useId();
  const parts = rows.map((row) => row.part);
  const running = live
    ? parts.findLast((part) => part.kind === 'step' && part.tool?.status === ToolCallStatus.Running)
    : undefined;
  if (rows.length === 1 && !running) {
    const [only] = rows;
    return only ? (
      <ul data-tool-work="" aria-label="Work log" className="m-0 flex list-none flex-col p-0">
        <WorkRow part={only.part} root={root} />
      </ul>
    ) : null;
  }
  const { summary, failed: anyFailed } = summarizeWork(parts);
  const last = parts.findLast((part) => part.kind === 'step');
  const failed = anyFailed && last?.kind === 'step' && last.tool?.status === ToolCallStatus.Failed;
  const now = running?.kind === 'step' ? rowWords(running, root) : null;
  const label = now ? [now.verb, now.subject].filter(Boolean).join(' ') : summary;
  return (
    <div data-tool-work="" data-work-group={rows.length} className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        aria-label={failed ? `${label}, tool call failed` : label}
        onClick={() => setOpen((was) => !was)}
        className={ROW}
      >
        <span className={failed ? 'text-accent-700' : 'text-neutral-600'}>
          <KindIcon kind={running?.kind === 'step' && running.tool ? running.tool.kind : 'group'} />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {now && (
          <span
            aria-hidden
            className="size-3 flex-none animate-spin rounded-full border-2 border-accent border-t-transparent"
          />
        )}
        {failed && <span className="flex-none font-semibold text-accent-700">failed</span>}
        <Chevron open={open} shown />
      </button>
      {open && (
        <ul id={list} aria-label="Work log" className="m-0 flex list-none flex-col gap-0.5 p-0 pl-3">
          {rows.map((row) => (
            <WorkRow key={row.at} part={row.part} root={root} />
          ))}
        </ul>
      )}
    </div>
  );
}
