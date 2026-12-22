import { GitHost, PrCapability, type PrFile, type PullRequestDetail } from '@ops-console/shared';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Checkbox } from '../components/ui/checkbox';
import {
  DiffLines,
  DiffStat,
  FullFileDiff,
  type LineComments,
  SplitDiff,
  withoutWhitespaceChanges,
} from '../components/ui/diff';
import { item } from '../components/ui/item';
import { useSetViewed } from '../lib/pr-host-queries';
import { usePostComment, usePrFile } from '../lib/queries';
import { useStored } from '../lib/remember';
import { DIFF_SETTINGS, useDiffSetting, useIgnoreWhitespace } from './diff-settings';
import { PendingCommentCard, usePendingReview } from './pr-pending';
import { CommentComposer, Thread } from './pr-thread';
import { newSideLines } from './pr-threads';

/**
 * The files of one pull request the operator ticked Viewed. They are kept on the host where it keeps them (GitHub
 * clears a tick when the file changes), else by the console, so every browser and the host's own page agree.
 */
export function useViewed(pr: PullRequestDetail) {
  const write = useSetViewed(pr.repo_id, pr.number);
  const ticked = new Set(pr.viewed_files);
  const isViewed = (file: PrFile) => ticked.has(file.name);
  const set = (file: PrFile, viewed: boolean) => write.mutate({ path: file.name, viewed });
  return {
    isViewed,
    set,
    count: pr.files.filter(isViewed).length,
    onHost: pr.capabilities.includes(PrCapability.ViewedOnHost),
    error: write.error,
  };
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** The file at the pull request's head commit on its Git host. */
function sourceUrl(pr: PullRequestDetail, path: string): string {
  const file = encodePath(path);
  if (pr.host === GitHost.Bitbucket) {
    return `${pr.url.replace(/\/pull-requests\/\d+.*$/, '')}/src/${pr.head_sha}/${file}`;
  }
  if (pr.host === GitHost.Gitlab) {
    return `${pr.url.replace(/\/-\/merge_requests\/\d+.*$/, '')}/-/blob/${pr.head_sha}/${file}`;
  }
  return `${pr.url.replace(/\/pull\/\d+.*$/, '')}/blob/${pr.head_sha}/${file}`;
}

/** The file's ⋯ menu: how the change reads, and the file on the host. */
function FileMenu(props: {
  name: string;
  split: boolean;
  full: boolean;
  source: string;
  onSplit: () => void;
  onFull: () => void;
}) {
  return (
    <MenuButton
      label={`More for ${props.name}`}
      title="Side by side, the whole file, or the file on the Git host"
      width="w-48"
      icon
      menuChildren={(close) => (
        <>
          <MenuItem
            onClick={() => {
              props.onSplit();
              close();
            }}
          >
            {props.split ? 'View unified' : 'View side-by-side'}
          </MenuItem>
          <MenuItem
            onClick={() => {
              props.onFull();
              close();
            }}
          >
            {props.full ? 'View changes only' : 'View entire file'}
          </MenuItem>
          <a
            role="menuitem"
            href={props.source}
            target="_blank"
            rel="noreferrer"
            className={`flex w-full items-center px-2.5 py-1.5 text-[13px] no-underline outline-none focus-visible:bg-neutral-200 ${item(false)}`}
            onClick={close}
          >
            Open in source ↗
          </a>
        </>
      )}
    >
      <span aria-hidden className="text-sm leading-none">
        ⋯
      </span>
    </MenuButton>
  );
}

/** A file this long draws its lines only once it nears the screen; a shorter one draws at once. */
const LAZY_LINES = 150;
/** How far past the screen a file starts drawing, so a scroll meets lines already there. */
const NEAR_PX = 800;

/**
 * True once `target` has come within `NEAR_PX` of the screen, and from then on: a file scrolled past keeps its lines,
 * so its comment box and scroll position stay. `soon` skips the wait for a short file.
 */
function useNearScreen(target: React.RefObject<HTMLElement | null>, soon: boolean): boolean {
  const [near, setNear] = useState(soon);
  useEffect(() => {
    const node = target.current;
    if (near || !node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: `${NEAR_PX}px 0px` },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near, target]);
  return near;
}

/**
 * One changed file: fold it, mark it viewed (which folds it), or read it side by side or whole. Props are compared
 * without `onViewed`, which the page makes anew at each render and which only reads the file and pull request given
 * here, so an event on the page redraws only the files that changed.
 */
export const PrFileView = memo(
  ChangedFile,
  (a, b) =>
    a.pr === b.pr &&
    a.file === b.file &&
    a.viewed === b.viewed &&
    a.bulk === b.bulk &&
    a.reveal === b.reveal &&
    a.picked === b.picked,
);

function ChangedFile({
  pr,
  file,
  viewed,
  onViewed,
  bulk,
  reveal,
  picked,
}: {
  pr: PullRequestDetail;
  file: PrFile;
  viewed: boolean;
  onViewed: (viewed: boolean) => void;
  /** The last Expand all or Collapse all; each press is a new object, so pressing one twice applies it twice. */
  bulk: { open: boolean } | null;
  /** The last jump to a thread of this file from the Comments menu; each jump is a new object. */
  reveal: { file: string; thread: string } | null;
  /** The last file picked in the file tree; each pick is a new object. */
  picked: { file: string } | null;
}) {
  const at = `${pr.repo_id}#${pr.number}.${file.name}`;
  const section = useRef<HTMLElement>(null);
  // A jump draws the lines at once, so the thread it names exists to scroll to.
  const [jump, setJump] = useState<string | null>(null);
  const near = useNearScreen(section, file.lines.length < LAZY_LINES) || jump !== null;
  // Settings › Diffs: stacked or side by side, and Hide whitespace changes. A pull request's files start open, as a
  // review reads them all; Viewed folds one.
  const [layout] = useDiffSetting(DIFF_SETTINGS.layout);
  const [ignoreWhitespace] = useIgnoreWhitespace();
  const [open, setOpen] = useStored(`workspace.pr-file-open.${at}`, z.boolean(), !viewed);
  useEffect(() => {
    if (bulk) setOpen(bulk.open);
  }, [bulk, setOpen]);
  useEffect(() => {
    if (reveal?.file !== file.name) return;
    setOpen(true);
    setJump(reveal.thread);
  }, [reveal, file.name, setOpen]);
  // Picking this file in the tree opens it, whatever Collapse all or its fold left, and brings it to the top.
  useEffect(() => {
    if (picked?.file !== file.name) return;
    setOpen(true);
    section.current?.scrollIntoView({ block: 'start' });
  }, [picked, file.name, setOpen]);
  useEffect(() => {
    if (jump === null || !open) return;
    section.current?.querySelector(`[data-thread="${CSS.escape(jump)}"]`)?.scrollIntoView({ block: 'center' });
    setJump(null);
  }, [jump, open]);
  const [split, setSplit] = useStored(`workspace.pr-file-split.${at}`, z.boolean(), layout === 'split');
  const lines = useMemo(
    () => (ignoreWhitespace ? withoutWhitespaceChanges(file.lines) : file.lines),
    [file.lines, ignoreWhitespace],
  );
  const [full, setFull] = useStored(`workspace.pr-file-full.${at}`, z.boolean(), false);
  const whole = usePrFile(pr.repo_id, pr.number, file.name, pr.head_sha, full);
  const post = usePostComment(pr.repo_id, pr.number);
  /** The new-side line with an open comment box, if any. */
  const [drafting, setDrafting] = useStored(`workspace.pr-drafting.${at}`, z.number().int().nullable(), null);
  const roots = pr.comments.filter((comment) => comment.parent_id === null && comment.file_path === file.name);
  const pending = usePendingReview(pr);
  const onLines = newSideLines(file);
  // A thread on a line the diff no longer holds, or on the whole file, sits under the diff.
  const loose = roots.filter((root) => root.line === null || !onLines.has(root.line));
  const lineComments: LineComments = {
    onAdd: (line) => {
      post.reset();
      setDrafting(line);
    },
    below: (line) => {
      const here = roots.filter((root) => root.line === line);
      const waiting = pending.comments
        .map((comment, index) => ({ comment, index }))
        .filter(({ comment }) => comment.file_path === file.name && comment.line === line);
      if (here.length === 0 && waiting.length === 0 && drafting !== line) return null;
      return (
        <>
          {here.map((root) => (
            <Thread key={root.id} pr={pr} root={root} showCode={false} />
          ))}
          {waiting.map(({ comment, index }) => (
            <PendingCommentCard key={index} comment={comment} onRemove={() => pending.remove(index)} />
          ))}
          {drafting === line && (
            <CommentComposer
              label={`Comment on ${file.name} line ${line}`}
              draft={`${at}.line.${line}`}
              placeholder={`Comment on line ${line}`}
              submitLabel="Add comment"
              pending={post.isPending}
              error={post.error}
              autoFocus
              onCancel={() => setDrafting(null)}
              // A host that takes no line comments with a review gets each comment posted alone.
              secondary={
                pr.capabilities.includes(PrCapability.BatchReview)
                  ? {
                      label: pending.comments.length > 0 ? 'Add to review' : 'Start a review',
                      title: 'Keep this comment with your review, and send them all together',
                      onSubmit: (body, done) => {
                        pending.add({ body: body.trim(), file_path: file.name, line });
                        done();
                        setDrafting(null);
                      },
                    }
                  : undefined
              }
              onSubmit={(body, done) =>
                post.mutate(
                  { body, file_path: file.name, line },
                  {
                    onSuccess: () => {
                      done();
                      setDrafting(null);
                    },
                  },
                )
              }
            />
          )}
        </>
      );
    },
  };
  const mark = (next: boolean) => {
    onViewed(next);
    setOpen(!next);
  };

  return (
    <section
      ref={section}
      aria-label={file.name}
      className="overflow-hidden rounded-md border border-divider bg-card [contain-intrinsic-size:auto_300px] [content-visibility:auto]"
    >
      <div
        className={`flex items-center gap-2 bg-surface px-2 py-1 font-mono text-xs ${open ? 'border-b border-divider' : ''}`}
      >
        <button
          type="button"
          aria-expanded={open}
          title={open ? 'Fold this file' : 'Show the change in this file'}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent px-1 py-1 text-left font-mono text-xs text-text"
        >
          <span aria-hidden className={`text-xs text-neutral-600 transition-transform ${open ? 'rotate-90' : ''}`}>
            ▶
          </span>
          <span className={`min-w-0 truncate font-semibold ${viewed ? 'text-neutral-700' : ''}`}>{file.name}</span>
        </button>
        {pr.conflicts?.files.includes(file.name) && (
          <span
            title={`This file conflicts with ${pr.base_branch}: both changed the same lines. Resolve it on the branch before it can merge.`}
            className="flex-none rounded-full bg-accent-100 px-1.75 py-px font-body text-xs font-semibold text-accent-700"
          >
            conflict
          </span>
        )}
        {roots.length > 0 && (
          <span
            title={`${roots.length} comment ${roots.length === 1 ? 'thread' : 'threads'} on this file. Open the file to read them.`}
            className="flex flex-none items-center gap-1 rounded-full bg-diff-hunk px-1.75 py-px font-body text-xs font-semibold text-diff-hunk-text"
          >
            <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden>
              <path
                d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            {roots.length}
          </span>
        )}
        <DiffStat additions={file.additions} deletions={file.deletions} />
        <label
          title="Tick when you have read this file. It folds, and the tick is kept with the pull request on the host, or by the console."
          className={`flex flex-none cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 font-body text-xs ${viewed ? 'border-ok/40 bg-ok/10 text-ok' : 'border-divider bg-card text-neutral-700 hover:text-text'}`}
        >
          <Checkbox tone="ok" checked={viewed} onChange={mark} />
          Viewed
        </label>
        <FileMenu
          name={file.name}
          split={split}
          full={full}
          source={sourceUrl(pr, file.name)}
          onSplit={() => {
            setSplit(!split);
            setFull(false);
            setOpen(true);
          }}
          onFull={() => {
            setFull(!full);
            setSplit(false);
            setOpen(true);
          }}
        />
      </div>
      {open && !near && <div aria-hidden style={{ height: Math.min(file.lines.length * 20, 600) }} />}
      {open &&
        near &&
        (file.lines.length === 0 ? (
          <div className="px-3 py-2 text-xs text-neutral-700">No text diff: binary, renamed or too large.</div>
        ) : full ? (
          whole.isPending ? (
            <div className="px-3 py-2 text-xs text-neutral-700">Reading the whole file…</div>
          ) : whole.isError ? (
            <div role="alert" className="px-3 py-2 text-xs text-accent-700">
              Could not read the file: {whole.error.message}
            </div>
          ) : whole.data.text === null ? (
            <div className="px-3 py-2 text-xs text-neutral-700">The file is deleted at this commit.</div>
          ) : (
            <FullFileDiff lines={lines} text={whole.data.text} />
          )
        ) : split ? (
          <SplitDiff lines={lines} path={file.name} />
        ) : (
          <DiffLines lines={lines} comments={lineComments} path={file.name} />
        ))}
      {open && loose.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-divider bg-surface px-3 py-2.5">
          {loose.map((root) => (
            <Thread key={root.id} pr={pr} root={root} />
          ))}
        </div>
      )}
    </section>
  );
}
