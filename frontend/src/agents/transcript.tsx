import {
  fileToken,
  type Message,
  namesInText,
  type OutputFile,
  type Part,
  splitAttachments,
  splitElementPicks,
} from '@ops-console/shared';
import { memo, type ReactNode, useState } from 'react';
import { AttachmentViewer, outputAddress, size, type Viewed } from '../components/ui/attachment-viewer';
import { Spinner } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { Elapsed } from '../components/ui/elapsed';
import { FencedBlock } from '../components/ui/fenced-block';
import { FileKindIcon, kindOf } from '../components/ui/file-kind';
import { CopyIcon, ForkIcon, LinkIcon, PencilIcon, TrashIcon, UndoIcon } from '../components/ui/icons';
import { Markdown } from '../components/ui/markdown';
import type { PathwayState } from '../components/ui/pathway';
import { ComparisonView, ResultView } from '../devtools/result-tables';
import { COPY_FAILED, copyLabel, useCopy } from '../lib/clipboard';
import { useConnections, useRepos } from '../lib/queries';
import { when } from '../monitor/scan-scope';
import { KindBadge } from '../skills/kind-badge';
import { rememberCopy } from '../workspace/copied-message';
import { messageLink } from '../workspace/links';
import { MentionChip } from '../workspace/mention-chip';
import { type KnownNames, mentionsIn } from '../workspace/mentions';
import { unpackMessage } from '../workspace/queued-message';
import { FileChange } from './file-change';
import { InlineText } from './inline-text';
import { PlanCard } from './plan-card';
import { asReport, ReportDocument } from './report-document';
import { SpawnCard } from './spawn-card';
import { StepRun } from './step-run';

/** One part of a Session's transcript: text, a tool step, a file change, a code block, a question, a plan or a Dev tools table. */
const PartView = memo(function PartView({ part, sessionId }: { part: Part; sessionId: string | null }) {
  if (part.kind === 'spawn') return sessionId === null ? null : <SpawnCard part={part} sessionId={sessionId} />;
  if (part.kind === 'plan') return <PlanCard text={part.text} sessionId={sessionId} />;
  if (part.kind === 'result') return <ExpandableResult part={part} />;
  if (part.kind === 'comparison') return <ComparisonView part={part} />;
  if (part.kind === 'text') {
    const report = asReport(part.text);
    return report ? <ReportDocument report={report} /> : <Markdown source={part.text} />;
  }
  if (part.kind === 'step') return null;
  if (part.kind === 'code') {
    const report = asReport(part.text);
    if (report) return <ReportDocument report={report} />;
    return (
      <FencedBlock
        lang={part.lang}
        text={part.text}
        className="m-0 overflow-x-auto rounded-md bg-surface p-2.5 font-mono text-xs"
      />
    );
  }
  if (part.kind === 'diff') return <FileChange file={part.file} lines={part.lines} />;
  if (part.kind === 'divider') {
    return (
      // biome-ignore lint/a11y/useSemanticElements: the line holds its label between two rules; <hr> cannot hold text
      <div role="separator" aria-label={part.text} className="flex items-center gap-3 py-1 text-xs text-neutral-600">
        <span className="h-px flex-1 bg-line" />
        <span className="font-semibold tracking-wide uppercase">{part.text}</span>
        <span className="h-px flex-1 bg-line" />
      </div>
    );
  }
  if (part.kind === 'steer') {
    return (
      <div className="rounded-lg border border-neutral-200 px-3.5 py-2 text-[13px] text-neutral-700">
        <span className="mr-1.5 text-xs font-semibold tracking-wide text-neutral-500 uppercase">Steered</span>
        {part.text}
      </div>
    );
  }
  // The page and app frames are not drawn here yet: the transcript names them.
  if (part.kind === 'html_render') return <p className="m-0 text-xs text-neutral-600">Page: {part.title}</p>;
  if (part.kind === 'mcp_app') {
    return (
      <p className="m-0 text-xs text-neutral-600">
        App: {part.server} · {part.tool}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-accent-100 px-3.5 py-2.5 text-[13px] text-accent-900">
      {part.header && <span className="text-xs font-semibold tracking-wide uppercase">{part.header}</span>}
      <strong>{part.text}</strong>
      {part.options.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs text-neutral-700">
          {part.options.map((option) => (
            <li key={option.label}>
              <span className="font-semibold">{option.label}</span>
              {option.description && ` — ${option.description}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

/** A Result table of the agent's `ops-result` block, with an Expand button that opens the block's JSON in the Viewer. */
function ExpandableResult({ part }: { part: Extract<Part, { kind: 'result' }> }) {
  const [open, setOpen] = useState(false);
  // The Connection's type comes from the saved Connections; a name that is not one shows plain.
  const connections = useConnections().data?.data ?? [];
  const { kind: _kind, ...json } = part;
  return (
    <>
      <ResultView part={part} connections={connections} onExpand={() => setOpen(true)} />
      {open && (
        <AttachmentViewer
          viewed={{ name: 'block.json', text: JSON.stringify(json, null, 2) }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** A message sent with a skill: its name and kind. */
function SkillChip({ skill }: { skill: NonNullable<Message['skill']> }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-700">
      <span className="font-mono font-semibold text-text">/{skill.name}</span>
      <KindBadge kind={skill.kind} name={skill.name} />
    </div>
  );
}

const sameFiles = (a: OutputFile[], b: OutputFile[]) =>
  a === b || (a.length === b.length && a.every((file, at) => file === b[at]));

/**
 * One message. The operator's messages have Copy and their time below; the last one also has Edit and Delete, when
 * `editable`: `onEdit` opens its edit, `onDelete` asks to delete it. A message the operator has scrolled far past
 * is `deferred`: the browser skips drawing it until it nears the screen. Props are plain values, so a stream that
 * changes the last message draws only that one.
 */
export const MessageView = memo(
  MessageItem,
  (a, b) =>
    a.message === b.message &&
    a.sessionId === b.sessionId &&
    a.editable === b.editable &&
    a.deferred === b.deferred &&
    a.onEdit === b.onEdit &&
    a.onDelete === b.onDelete &&
    a.onFork === b.onFork &&
    a.onRewind === b.onRewind &&
    sameFiles(a.files, b.files),
);

function MessageItem({
  message,
  sessionId,
  files,
  editable,
  deferred,
  onEdit,
  onDelete,
  onFork,
  onRewind,
}: {
  message: Message;
  sessionId: string;
  /** The files the agent wrote during this message's turn. */
  files: OutputFile[];
  editable: boolean;
  deferred: boolean;
  onEdit: (message: Message) => void;
  onDelete: (messageId: string) => void;
  /** Opens a new Session from the end of this agent response; absent for a Session that cannot be forked. */
  onFork?: (messageId: string) => Promise<unknown>;
  /** Edit from here on the operator's message: absent while a run goes or when the agent cannot rewind. */
  onRewind?: (message: Message) => void;
}) {
  const agent = message.role === 'agent';
  const text = message.parts.map((part) => ('text' in part ? part.text : '')).join('\n');
  const divider = message.parts.length === 1 && message.parts[0]?.kind === 'divider' ? message.parts[0] : null;
  const [copied, copy] = useCopy();
  const [linkCopied, copyLink] = useCopy();
  // The operator's message as they wrote it: their words with each file where it sat, and what goes with it (the files,
  // the skill, the elements) kept beside, so a paste into any Session's box brings it all back, not the list of paths.
  const copyMessage = () => {
    const { text: said, files, picks } = unpackMessage(text);
    const placed = new Set(namesInText(said));
    const loose = files.filter((file) => !placed.has(file.name)).map((file) => fileToken(file.name));
    const words = [said, loose.join(' ')].filter(Boolean).join('\n\n');
    rememberCopy({
      text: words,
      files: files.map(({ name, path, type }) => ({ name, path, type })),
      picks,
      skill: message.skill ?? null,
    });
    copy(words);
  };
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const fork = () => {
    if (!onFork || forking) return;
    setForking(true);
    setForkError(null);
    onFork(message.id)
      .catch((failure: unknown) => setForkError(failure instanceof Error ? failure.message : String(failure)))
      .finally(() => setForking(false));
  };

  // Where `/clear` started a new agent session: a line across the conversation, no message around it.
  if (divider !== null)
    return (
      <li data-message-id={message.id} className="mx-5 my-3">
        <PartView part={divider} sessionId={sessionId} />
      </li>
    );
  return (
    <li
      aria-label={agent ? undefined : 'Your message'}
      data-message-id={message.id}
      data-role={message.role}
      className={`group mx-5 my-2 flex flex-col gap-1.5 rounded-xl px-5 py-3.5 ${agent ? '' : 'border border-line bg-surface'} ${deferred ? '[contain-intrinsic-size:auto_160px] [content-visibility:auto]' : ''}`}
    >
      <div className="flex min-h-5 items-center gap-1">
        <span className="text-xs tracking-[0.08em] text-neutral-700 uppercase">
          {agent ? 'Agent' : 'You'}
          {message.status === 'streaming' && ' · working'}
          {message.status === 'failed' && ' · failed'}
        </span>
        {/* The run's in-flight message starts with the run, so its age is how long the agent has worked. */}
        {message.status === 'streaming' && <Elapsed from={message.created_at} to={null} running className="ml-1" />}
        {/* When the agent's turn began; a finished message shows its time in the footer. */}
        {/* An entry with no timestamp reads as the epoch: it shows none. */}
        {Date.parse(message.created_at) > 0 && agent && message.status !== 'done' && (
          <time
            dateTime={message.created_at}
            title={new Date(message.created_at).toLocaleString()}
            className="ml-2 text-xs text-neutral-600 normal-case tracking-normal"
          >
            {when(message.created_at)}
          </time>
        )}
      </div>
      {agent ? (
        <>
          <MessageParts message={message} sessionId={sessionId} />
          {message.status !== 'streaming' && <OutputChips sessionId={sessionId} files={files} />}
          {message.status === 'done' && (
            <div className="flex items-center gap-1 pt-1 text-xs text-neutral-600">
              <button
                type="button"
                aria-label={copyLabel(copied, 'Copy response')}
                title={copied === 'failed' ? COPY_FAILED : 'Copy this response'}
                onClick={() => copy(text)}
                className={responseAction}
              >
                <CopyIcon />
              </button>
              {copied !== 'idle' && <span className="text-neutral-700">{copyLabel(copied, '')}</span>}
              {onFork && (
                <button
                  type="button"
                  aria-label="Fork from this response"
                  title="Fork from this response: a new Session that starts with the conversation up to here"
                  disabled={forking}
                  onClick={fork}
                  className={responseAction}
                >
                  {forking ? <Spinner /> : <ForkIcon />}
                </button>
              )}
              {Date.parse(message.created_at) > 0 && (
                <time
                  dateTime={message.created_at}
                  title={new Date(message.created_at).toLocaleString()}
                  className="ml-1.5"
                >
                  {when(message.created_at)}
                </time>
              )}
              {forkError && (
                <span role="alert" className="ml-2 text-accent-700">
                  {forkError}
                </span>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          {message.skill && <SkillChip skill={message.skill} />}
          <SentText text={text} />
          <div className="flex items-center justify-end gap-1 pt-1 text-xs text-neutral-600">
            {Date.parse(message.created_at) > 0 && (
              <time
                dateTime={message.created_at}
                title={new Date(message.created_at).toLocaleString()}
                className="mr-1.5"
              >
                {when(message.created_at)}
              </time>
            )}
            {onRewind && (
              <button
                type="button"
                aria-label="Edit from here"
                title="Edit from here: rewind the conversation to just before this message and put it back in the box, with or without the files"
                onClick={() => onRewind(message)}
                className={`${responseAction} ${revealed}`}
              >
                <UndoIcon />
              </button>
            )}
            {editable && (
              <>
                <button
                  type="button"
                  aria-label="Edit"
                  title="Edit this message and run it again. Files the agent edited since are put back first, when a checkpoint holds them."
                  onClick={() => onEdit(message)}
                  className={`${responseAction} ${revealed}`}
                >
                  <PencilIcon />
                </button>
                <button
                  type="button"
                  aria-label="Delete prompt"
                  title="Delete this prompt and the agent's reply after it. Files the agent edited since are put back."
                  onClick={() => onDelete(message.id)}
                  className={`${responseAction} ${revealed}`}
                >
                  <TrashIcon />
                </button>
              </>
            )}
            <button
              type="button"
              aria-label={copyLabel(copied, 'Copy message')}
              title={copied === 'failed' ? COPY_FAILED : 'Copy message'}
              onClick={copyMessage}
              className={`${responseAction} ${revealed}`}
            >
              <CopyIcon />
            </button>
            <button
              type="button"
              aria-label={copyLabel(linkCopied, 'Copy prompt link')}
              title={linkCopied === 'failed' ? COPY_FAILED : 'Copy prompt link'}
              onClick={() => copyLink(`${window.location.origin}${messageLink(sessionId, message.id)}`)}
              className={`${responseAction} ${revealed}`}
            >
              <LinkIcon />
            </button>
            {(copied !== 'idle' || linkCopied !== 'idle') && (
              <span className="text-neutral-700">{copyLabel(copied !== 'idle' ? copied : linkCopied, '')}</span>
            )}
          </div>
        </>
      )}
    </li>
  );
}

/**
 * The operator's message: its text with a chip where each file sat in it, then a chip for any file not placed in the
 * text. A chip opens its file over the page.
 */
function SentText({ text }: { text: string }) {
  const files = splitAttachments(text);
  const { text: said, picks } = splitElementPicks(files.text);
  const sent = { text: said, attachments: files.attachments };
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const byName = new Map(sent.attachments.map((file) => [file.name, file]));
  const placed = new Set(namesInText(sent.text).filter((name) => byName.has(name)));
  const open = (file: { name: string; path: string }) => setViewed({ name: file.name, path: file.path });
  const rest = sent.attachments.filter((file) => !placed.has(file.name));
  const mentioned = mentionsIn(sent.text).length > 0 || /(^|[\s(["'])[#&][A-Za-z0-9_-]/.test(sent.text);
  return (
    <>
      {sent.text &&
        (placed.size === 0 && !mentioned ? (
          <Markdown source={sent.text} />
        ) : (
          <p className="m-0 text-sm leading-relaxed break-words whitespace-pre-wrap">
            {sent.text.split(FILE_TOKEN_SPLIT).map((piece, index) => {
              const file = index % 2 === 1 ? byName.get(piece) : undefined;
              if (index % 2 === 1 && !file) return fileToken(piece);
              return file ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: one file may sit twice; pieces never reorder
                <FileChip key={`${file.path}-${index}`} name={file.name} onOpen={() => open(file)} />
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: pieces sit by position and never reorder
                <MentionedText key={index} text={piece} />
              );
            })}
          </p>
        ))}
      {picks.length > 0 && (
        <ul aria-label="Elements in this message" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {picks.map((pick, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: one element may be picked twice; picks never reorder
            <li key={index}>
              <details className="rounded-md border border-line bg-bg px-2 py-1 text-xs">
                <summary className="cursor-pointer font-mono" title={pick.page}>
                  {pick.selector}
                </summary>
                <CodeBlock text={pick.block} className="m-0 mt-1 overflow-x-auto font-mono text-[11px]" />
              </details>
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <ul aria-label="Attached files" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {rest.map((file) => (
            <li key={file.path}>
              <FileChip name={file.name} size={file.sizeLabel} onOpen={() => open(file)} />
            </li>
          ))}
        </ul>
      )}
      {viewed && <AttachmentViewer viewed={viewed} onClose={() => setViewed(null)} />}
    </>
  );
}

/** Splits text around file tokens: odd pieces are the names. */
const FILE_TOKEN_SPLIT = /\[📎 ([^\]\n]+)\]/;

/** The files the agent wrote for the operator in a turn, each a chip that opens it over the page. */
function OutputChips({ sessionId, files }: { sessionId: string; files: OutputFile[] }) {
  const [viewed, setViewed] = useState<Viewed | null>(null);
  if (files.length === 0) return null;
  return (
    <>
      <ul aria-label="Output files" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {files.map((file) => (
          <li key={file.name} className="flex items-center gap-1">
            <FileChip
              name={file.name}
              onOpen={() => setViewed({ name: file.name, address: outputAddress(sessionId, file.name) })}
            />
            <span className="font-mono text-xs text-neutral-700">{size(file.size)}</span>
          </li>
        ))}
      </ul>
      {viewed && <AttachmentViewer viewed={viewed} onClose={() => setViewed(null)} />}
    </>
  );
}

/**
 * Gives each output file to the agent message of the turn that wrote it: the last agent message that started at or
 * before the file's last change.
 */
export function outputsByMessage(messages: Message[], files: OutputFile[]): Map<string, OutputFile[]> {
  const turns = messages.filter((message) => message.role === 'agent');
  const byMessage = new Map<string, OutputFile[]>();
  for (const file of files) {
    const owner = turns.findLast((message) => message.created_at <= file.modified_at) ?? turns[0];
    if (owner) byMessage.set(owner.id, [...(byMessage.get(owner.id) ?? []), file]);
  }
  return byMessage;
}

/** Text with a chip for each `$skill` and `@file` mention in it. */
function MentionedText({ text }: { text: string }) {
  const repos = useRepos();
  const names: KnownNames = { repos: new Set((repos.data?.data ?? []).map((one) => one.name)) };
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const { raw, start, end } of mentionsIn(text, names)) {
    if (start > at) nodes.push(<InlineText key={`t${at}`} text={text.slice(at, start)} />);
    nodes.push(<MentionChip key={`m${start}`} raw={raw} />);
    at = end;
  }
  if (at < text.length) nodes.push(<InlineText key={`t${at}`} text={text.slice(at)} />);
  return nodes;
}

function FileChip({ name, size: sizeLabel, onOpen }: { name: string; size?: string; onOpen: () => void }) {
  const kind = kindOf(name);
  return (
    <button
      type="button"
      data-file={name}
      data-kind={kind}
      title={`Open ${name}`}
      onClick={onOpen}
      className="mx-0.5 inline-flex max-w-72 cursor-pointer items-center gap-1.5 rounded-md border border-line bg-bg px-1.5 py-0.5 align-middle font-mono text-xs text-neutral-800 hover:border-accent-300 hover:text-text"
    >
      <FileKindIcon kind={kind} size={14} />
      <span className="min-w-0 truncate">{name}</span>
      {sizeLabel && <span className="flex-none text-[11px] text-neutral-700">{sizeLabel}</span>}
    </button>
  );
}

/**
 * The parts in order, each run of tool steps drawn as one compact path. While the message streams, its last step
 * turns; on a failed message, it is crossed.
 */
function MessageParts({ message, sessionId }: { message: Message; sessionId: string | null }) {
  const groups: { at: number; parts: Part[] }[] = [];
  message.parts.forEach((part, at) => {
    const open = groups.at(-1);
    if (part.kind === 'step' && open?.parts[0]?.kind === 'step') open.parts.push(part);
    else groups.push({ at, parts: [part] });
  });
  return groups.map((group, index) => {
    const [first] = group.parts;
    if (first?.kind !== 'step') {
      // Parts stream in order and never reorder: a group's first index is its identity.
      return first ? <PartView key={group.at} part={first} sessionId={sessionId} /> : null;
    }
    const tail = index === groups.length - 1;
    const end: PathwayState =
      tail && message.status === 'streaming' ? 'running' : tail && message.status === 'failed' ? 'failed' : 'done';
    return (
      <StepRun
        key={group.at}
        end={end}
        steps={group.parts.map((part) =>
          part.kind === 'step' ? { text: part.text, tip: part.tip } : { text: 'text' in part ? part.text : '' },
        )}
      />
    );
  });
}

/** An icon button under a message; the queued message above the composer uses the same. */
export const responseAction =
  'flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-60';

/** An action that appears while the message is hovered or has focus inside it. */
const revealed =
  'opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100';
