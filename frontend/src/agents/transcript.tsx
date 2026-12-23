import {
  fileToken,
  type Message,
  namesInText,
  type OutputFile,
  type Part,
  splitAttachments,
  splitElementPicks,
} from '@ops-console/shared';
import { memo, type ReactNode, useCallback, useContext, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AttachmentViewer, outputAddress, size, type Viewed } from '../components/ui/attachment-viewer';
import { Spinner } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { Elapsed } from '../components/ui/elapsed';
import { FencedBlock } from '../components/ui/fenced-block';
import { FileKindIcon, kindOf } from '../components/ui/file-kind';
import { CopyIcon, ForkIcon, LinkIcon, PencilIcon, TrashIcon, UndoIcon } from '../components/ui/icons';
import { Markdown } from '../components/ui/markdown';
import { ComparisonView, ResultView } from '../devtools/result-tables';
import { useRenderMath } from '../lib/chat-display';
import { COPY_FAILED, copyLabel, useCopy } from '../lib/clipboard';
import { ResponseStreaming, streamedText, useResponseStreaming, useToolCalls } from '../lib/composer-settings';
import { useConnections, useRepos } from '../lib/queries';
import { when } from '../monitor/scan-scope';
import { KindBadge } from '../skills/kind-badge';
import { rememberCopy } from '../workspace/copied-message';
import { messageLink, sessionPath } from '../workspace/links';
import { MentionChip } from '../workspace/mention-chip';
import { type KnownNames, mentionsIn } from '../workspace/mentions';
import { unpackMessage } from '../workspace/queued-message';
import { FileChange } from './file-change';
import { HtmlRenderFrame } from './html-render';
import { InlineText } from './inline-text';
import { McpAppFrame } from './mcp-app';
import { PlanCard } from './plan-card';
import { asReport, ReportDocument } from './report-document';
import { SpawnCard } from './spawn-card';
import { FindActive, MessagePagesContext, type Placement, placedProps, TimelinePagesContext } from './timeline-context';
import { messageSegments, type Segment } from './timeline-model';
import { WorkGroup } from './work-log';
import { BackgroundTask, TodoList, WorkflowProgress } from './work-parts';

/** One part of a Session's transcript: text, a tool step, a file change, a code block, a question, a plan or a Dev tools table. */
const PartView = memo(function PartView({
  part,
  sessionId,
  streaming = false,
}: {
  part: Part;
  sessionId: string | null;
  /** The part is the turn's last and still grows. */
  streaming?: boolean;
}) {
  const math = useRenderMath();
  if (part.kind === 'spawn') return sessionId === null ? null : <SpawnCard part={part} sessionId={sessionId} />;
  if (part.kind === 'plan') return <PlanCard text={part.text} sessionId={sessionId} />;
  if (part.kind === 'result') return <ExpandableResult part={part} />;
  if (part.kind === 'comparison') return <ComparisonView part={part} />;
  if (part.kind === 'text') {
    const report = asReport(part.text);
    return report ? (
      <ReportDocument report={report} />
    ) : (
      <Markdown source={part.text} math={math} streaming={streaming} />
    );
  }
  // A step with no tool call: a notice in the turn, such as a subagent that finished or a compaction.
  if (part.kind === 'step')
    return (
      <p title={part.tip} className="m-0 text-xs text-neutral-700">
        {part.text}
      </p>
    );
  if (part.kind === 'code') {
    const report = asReport(part.text);
    if (report) return <ReportDocument report={report} />;
    return <FencedBlock lang={part.lang} text={part.text} streaming={streaming} />;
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
  if (part.kind === 'html_render' || part.kind === 'mcp_app') return <AgentPage part={part} />;
  if (part.kind === 'todos') return <TodoList items={part.items} />;
  if (part.kind === 'background') return <BackgroundTask part={part} />;
  if (part.kind === 'workflow') return <WorkflowProgress part={part} />;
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

/**
 * A page the agent published with `html_render`, where its call sits in the reply, or an MCP App under its tool call.
 * Outside a message of a Session (no pages context) neither has a Session to read from, so neither draws.
 */
function AgentPage({ part }: { part: Extract<Part, { kind: 'html_render' | 'mcp_app' }> }) {
  const pages = useContext(MessagePagesContext);
  const { awaitingUser } = useContext(TimelinePagesContext);
  if (pages === null) return null;
  if (part.kind === 'html_render')
    return (
      <HtmlRenderFrame
        key={part.call_id}
        sessionId={pages.sessionId}
        callId={part.call_id}
        title={part.title}
        streaming={pages.streaming}
        onFullscreenChange={pages.onFullscreenChange}
      />
    );
  return (
    <McpAppFrame
      key={part.call_id}
      sessionId={pages.sessionId}
      callId={part.call_id}
      server={part.server}
      readOnly={pages.readOnly}
      awaitingUser={awaitingUser}
      onFullscreenChange={pages.onFullscreenChange}
    />
  );
}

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

/** What an agent's message says, for Copy response: its words, plans, code and questions, without its tool steps. */
function replyText(message: Message): string {
  return message.parts
    .flatMap((part) => {
      if (part.kind === 'code') return [`\`\`\`${part.lang}\n${part.text}\n\`\`\``];
      return part.kind === 'text' || part.kind === 'plan' || part.kind === 'question' ? [part.text] : [];
    })
    .join('\n\n');
}

const sameFiles = (a: OutputFile[], b: OutputFile[]) =>
  a === b || (a.length === b.length && a.every((file, at) => file === b[at]));

/**
 * One message. The operator's messages have Copy and their time below; the last one also has Edit and Delete, when
 * `editable`: `onEdit` opens its edit, `onDelete` asks to delete it. Props are plain values, so a stream that
 * changes the last message draws only that one.
 */
export const MessageView = memo(
  MessageItem,
  (a, b) =>
    a.message === b.message &&
    a.sessionId === b.sessionId &&
    a.editable === b.editable &&
    a.readOnly === b.readOnly &&
    a.newSince === b.newSince &&
    a.placement?.index === b.placement?.index &&
    a.placement?.start === b.placement?.start &&
    a.placement?.measure === b.placement?.measure &&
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
  readOnly = false,
  newSince = false,
  placement,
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
  /** Read only (t3code `ReadOnlyThreadTimeline`): no action that changes the Session. */
  readOnly?: boolean;
  /** The first message since the operator's last visit: "New since your last visit" goes above it. */
  newSince?: boolean;
  /** Where the timeline's virtual list puts the message. */
  placement?: Placement;
  onEdit: (message: Message) => void;
  onDelete: (messageId: string) => void;
  /** Opens a new Session from the end of this agent response; absent for a Session that cannot be forked. */
  onFork?: (messageId: string) => Promise<unknown>;
  /** Edit from here on the operator's message: absent while a run goes or when the agent cannot rewind. */
  onRewind?: (message: Message) => void;
}) {
  const agent = message.role === 'agent';
  const from = message.from_session ?? null;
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
  const { pin } = useContext(TimelinePagesContext);
  const onFullscreenChange = useCallback((on: boolean) => pin(message.id, on), [pin, message.id]);
  const streaming = message.status === 'streaming';
  const pages = useMemo(
    () => ({ sessionId, readOnly, streaming, onFullscreenChange }),
    [sessionId, readOnly, streaming, onFullscreenChange],
  );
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
      <li data-message-id={message.id} {...placedProps(placement)} className="mx-5 my-3">
        <PartView part={divider} sessionId={sessionId} />
      </li>
    );
  return (
    <li
      aria-label={agent ? undefined : from ? `Message from the Session ${from.title}` : 'Your message'}
      data-message-id={message.id}
      data-role={message.role}
      data-message-role={agent ? 'assistant' : 'user'}
      {...placedProps(placement)}
      className={`group mx-5 my-2 flex flex-col gap-1.5 rounded-xl px-5 py-3.5 ${agent ? '' : 'border border-line bg-surface'}`}
    >
      {newSince && (
        <div data-visit-marker="" className="-mt-1 mb-1 flex items-center gap-3 text-xs font-medium text-accent-700">
          <span aria-hidden="true" className="h-px flex-1 bg-accent-300" />
          New since your last visit
          <span aria-hidden="true" className="h-px flex-1 bg-accent-300" />
        </div>
      )}
      <div className="flex min-h-5 items-center gap-1">
        <span className="text-xs tracking-[0.08em] text-neutral-700 uppercase">
          {agent ? 'Agent' : from ? 'From Session ' : 'You'}
          {from && (
            <Link
              to={sessionPath(from.id)}
              title={`Its agent sent this. Open the Session "${from.title}"`}
              className="font-semibold text-accent-700 normal-case tracking-normal no-underline hover:underline"
            >
              {from.title}
            </Link>
          )}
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
          <MessagePagesContext.Provider value={pages}>
            <MessageParts message={message} sessionId={readOnly ? null : sessionId} />
          </MessagePagesContext.Provider>
          {message.status !== 'streaming' && <OutputChips sessionId={sessionId} files={files} />}
          {message.status === 'done' && (
            <div className="flex items-center gap-1 pt-1 text-xs text-neutral-600">
              {replyText(message) !== '' && (
                <button
                  type="button"
                  aria-label={copyLabel(copied, 'Copy response')}
                  title={copied === 'failed' ? COPY_FAILED : 'Copy this response'}
                  onClick={() => copy(replyText(message))}
                  className={responseAction}
                >
                  <CopyIcon />
                </button>
              )}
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
 * The parts in order, as t3code's timeline draws a turn: runs of tool steps and file changes as a work log, and once
 * the turn is done, its work folded under "Worked for …" (or "You stopped after …"), each later stretch after a Steer
 * under "Continued". The reply after the last work stays open.
 */
function MessageParts({ message, sessionId }: { message: Message; sessionId: string | null }) {
  const visibility = useToolCalls();
  const streamingMode = useResponseStreaming();
  const segments = messageSegments(streamedMessage(message, streamingMode), undefined, visibility);
  return <Segments segments={segments} message={message} sessionId={sessionId} />;
}

function Segments({
  segments,
  message,
  sessionId,
}: {
  segments: Segment[];
  message: Message;
  sessionId: string | null;
}) {
  const streaming = message.status === 'streaming';
  return segments.map((segment, index) => {
    if (segment.kind === 'work')
      return <WorkGroup key={`w${segment.at}`} rows={segment.rows} live={streaming && index === segments.length - 1} />;
    if (segment.kind === 'fold')
      return <WorkFold key={segment.key} segment={segment} message={message} sessionId={sessionId} />;
    // Parts stream in order and never reorder: a part's index is its identity.
    return (
      <PartView
        key={segment.at}
        part={segment.part}
        sessionId={sessionId}
        streaming={streaming && index === segments.length - 1}
      />
    );
  });
}

/** A finished turn's work folded under one row: how long it worked, or that the operator stopped it. */
function WorkFold({
  segment,
  message,
  sessionId,
}: {
  segment: Extract<Segment, { kind: 'fold' }>;
  message: Message;
  sessionId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const finding = useContext(FindActive);
  const panel = useId();
  return (
    <div data-work-fold={segment.label} className="flex flex-col gap-1.5">
      <button
        type="button"
        data-tool-work=""
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        aria-label={segment.failed ? `${segment.label}, a tool call failed` : segment.label}
        onClick={() => setOpen((now) => !now)}
        className="-ml-1 flex w-fit min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-1 py-0.5 text-left text-xs text-neutral-700 hover:bg-neutral-200"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden
          className={`flex-none text-neutral-600 transition-transform ${open ? 'rotate-90' : ''}`}
        >
          <path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span>{segment.label}</span>
        {segment.failed && <span className="font-semibold text-accent-700">failed</span>}
        <span aria-hidden className="h-px w-8 bg-line" />
      </button>
      {(open || finding) && (
        <div
          ref={hiddenUntilFound(open, () => setOpen(true))}
          id={panel}
          className="flex flex-col gap-1.5 border-l border-line pl-3"
        >
          <Segments segments={segment.segments} message={message} sessionId={sessionId} />
        </div>
      )}
    </div>
  );
}

/**
 * A ref that keeps a closed panel's text in the page as `hidden="until-found"` (React 18 writes `hidden` only as a
 * boolean), and opens it when a find reaches it.
 */
function hiddenUntilFound(open: boolean, reveal: () => void) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    if (open) element.removeAttribute('hidden');
    else element.setAttribute('hidden', 'until-found');
    element.onbeforematch = reveal;
  };
}

/** An icon button under a message; the queued message above the composer uses the same. */
export const responseAction =
  'flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-60';

/** An action that appears while the message is hovered or has focus inside it. */
const revealed =
  'opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100';

/**
 * A streaming message as Settings › Chat › Response streaming draws it: its last text part cut to its finished
 * paragraphs, or its words left out until the turn ends. A finished message draws whole.
 */
function streamedMessage(message: Message, mode: ResponseStreaming): Message {
  if (message.status !== 'streaming' || mode === ResponseStreaming.Live) return message;
  if (mode === ResponseStreaming.Turn)
    return { ...message, parts: message.parts.filter((part) => part.kind !== 'text') };
  const last = message.parts.at(-1);
  if (last?.kind !== 'text') return message;
  const shown = streamedText(last.text, mode);
  return {
    ...message,
    parts: shown === '' ? message.parts.slice(0, -1) : [...message.parts.slice(0, -1), { ...last, text: shown }],
  };
}
