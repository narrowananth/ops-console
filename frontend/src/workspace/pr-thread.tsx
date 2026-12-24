import {
  GitHost,
  PR_REACTION_EMOJI,
  PrAction,
  PrCapability,
  type PrComment,
  PrReaction,
  type PullRequestDetail,
} from '@ops-console/shared';
import { createContext, useContext, useMemo, useState } from 'react';
import { z } from 'zod';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Markdown } from '../components/ui/markdown';
import { useEditComment, useReact } from '../lib/pr-host-queries';
import { useDeleteComment, usePostComment, useResolveComment } from '../lib/queries';
import { dropStored, useStored } from '../lib/remember';
import { ago } from '../monitor/scan-scope';
import { pullRequestRefs } from './links';
import { Avatar } from './pr-meta';
import { canCheck, hunkRows, isOutdated } from './pr-threads';

/**
 * A box to write a comment in. ⌘/Ctrl+Enter sends it. `onCancel` adds a Cancel button, for a box opened on a line.
 */
export function CommentComposer(props: {
  label: string;
  /** Where the typed text is kept until it is sent or cancelled, so a reload or a page switch keeps it. */
  draft: string;
  placeholder: string;
  submitLabel: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (body: string, done: () => void) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
  /** A second way to send, such as Add to review: given the text, and `done` to clear the box. */
  secondary?: { label: string; title: string; onSubmit: (body: string, done: () => void) => void };
}) {
  const [body, setBody] = useStored(`workspace.draft.${props.draft}`, z.string(), '', 'typing');
  const cancel = () => {
    setBody('');
    props.onCancel?.();
  };
  const submit = () => {
    if (body.trim() === '' || props.pending) return;
    props.onSubmit(body, () => setBody(''));
  };
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-card p-2.5 font-body shadow-sm transition-[border-color,box-shadow] focus-within:border-accent-300 focus-within:shadow-[0_0_0_3px_var(--color-accent-100)]">
      <textarea
        aria-label={props.label}
        value={body}
        rows={3}
        // biome-ignore lint/a11y/noAutofocus: the box opens because the operator asked to write here
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit();
          if (event.key === 'Escape' && props.onCancel) cancel();
        }}
        className="field-sizing-content max-h-[50vh] min-h-14 w-full resize-y overflow-y-auto rounded-md border-0 bg-transparent px-2 py-1.5 font-body text-[13px] leading-relaxed text-text outline-none focus:min-h-24 motion-safe:transition-[min-height] motion-safe:duration-300"
      />
      <div className="flex items-center gap-2">
        <span title="Write in Markdown. ⌘Enter or Ctrl+Enter sends." className="text-xs text-neutral-600">
          Markdown · ⌘↵ to send
        </span>
        {props.error && (
          <span role="alert" className="text-xs text-accent-700">
            {props.error.message}
          </span>
        )}
        <span className="ml-auto flex gap-1.5">
          {props.onCancel && (
            <Button className="px-2.5 py-1 text-xs" onClick={cancel}>
              Cancel
            </Button>
          )}
          {props.secondary && (
            <Button
              className="px-2.5 py-1 text-xs"
              title={props.secondary.title}
              disabled={props.pending || body.trim() === ''}
              // The box keeps focus, so it does not shrink under the pointer between press and release.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.secondary?.onSubmit(body, () => setBody(''))}
            >
              {props.secondary.label}
            </Button>
          )}
          <Button
            variant="primary"
            className="px-2.5 py-1 text-xs"
            title="Posts on the Git host under your name"
            disabled={props.pending || body.trim() === ''}
            onMouseDown={(event) => event.preventDefault()}
            onClick={submit}
          >
            {props.pending && <Spinner />}
            {props.submitLabel}
          </Button>
        </span>
      </div>
    </div>
  );
}

/** What a thread's own Check reply and Address comment buttons do; the pull request page provides it. */
export type ThreadActions = {
  /** The PR Session's turn is running: the buttons wait. */
  busy: boolean;
  /** The action whose start request is in flight. */
  starting: PrAction | null;
  start: (action: PrAction.CheckReplies | PrAction.AddressComments, commentId: string) => void;
};

export const ThreadActionsContext = createContext<ThreadActions | null>(null);

const SESSION_BUSY = 'The Session is working on this pull request';

/**
 * A comment of yours: the three-dot button with Edit, where the host allows it, and Delete, which asks first, since the
 * host keeps no copy.
 */
function CommentMenu({ onEdit, onDelete }: { onEdit?: () => void; onDelete: () => void }) {
  return (
    <MenuButton
      icon
      label="More for this comment"
      width="w-40"
      className="ml-auto"
      menuChildren={(close) => (
        <>
          {onEdit && (
            <MenuItem
              onClick={() => {
                close();
                onEdit();
              }}
            >
              Edit
            </MenuItem>
          )}
          <MenuItem
            onClick={() => {
              close();
              onDelete();
            }}
          >
            Delete
          </MenuItem>
        </>
      )}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="currentColor">
        <circle cx="3" cy="8" r="1.4" />
        <circle cx="8" cy="8" r="1.4" />
        <circle cx="13" cy="8" r="1.4" />
      </svg>
    </MenuButton>
  );
}

/** A comment's text in a box to change it; Save posts it to the host, Escape or Cancel leaves it as it was. */
function CommentEditor({
  draft,
  comment,
  pending,
  error,
  onSave,
  onCancel,
}: {
  /** The pull request the edit is kept under, as `<repo>#<n>`. */
  draft: string;
  comment: PrComment;
  pending: boolean;
  error: Error | null;
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const [body, setBody] = useStored(
    `workspace.draft.${draft}.edit-comment.${comment.id}`,
    z.string(),
    comment.body,
    'typing',
  );
  const cancel = () => {
    setBody(comment.body);
    onCancel();
  };
  const save = () => {
    if (body.trim() !== '' && !pending) onSave(body);
  };
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      <textarea
        aria-label="Edit comment"
        value={body}
        // biome-ignore lint/a11y/noAutofocus: the box opens because the operator chose Edit
        autoFocus
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save();
          if (event.key === 'Escape') cancel();
        }}
        className="field-sizing-content min-h-14 w-full resize-y rounded-md border border-divider bg-card px-2 py-1.5 font-body text-[13px] leading-relaxed text-text outline-none focus:border-accent-400"
      />
      <div className="flex items-center gap-1.5">
        {error && (
          <span role="alert" className="text-xs text-accent-700">
            {error.message}
          </span>
        )}
        <span className="ml-auto flex gap-1.5">
          <Button className="px-2.5 py-1 text-xs" onClick={cancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            className="px-2.5 py-1 text-xs"
            disabled={pending || body.trim() === '' || body === comment.body}
            onClick={save}
          >
            {pending && <Spinner />}
            Save
          </Button>
        </span>
      </div>
    </div>
  );
}

/** The reactions under a comment: each with its count, pressed when it is yours, and a menu to add one of your own. */
function Reactions({
  comment,
  pending,
  onReact,
}: {
  comment: PrComment;
  pending: boolean;
  onReact: (reaction: PrReaction, on: boolean) => void;
}) {
  const shown = comment.reactions.filter((one) => one.count > 0);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {shown.map((one) => (
        <button
          key={one.reaction}
          type="button"
          aria-pressed={one.mine}
          aria-label={`${one.reaction} reaction, ${one.count}`}
          disabled={pending}
          onClick={() => onReact(one.reaction, !one.mine)}
          className={`cursor-pointer rounded-full border px-2 py-px text-xs ${one.mine ? 'border-accent-300 bg-accent-100' : 'border-line bg-card hover:bg-neutral-200'}`}
        >
          {PR_REACTION_EMOJI[one.reaction]} {one.count}
        </button>
      ))}
      <MenuButton
        icon
        label="Add a reaction"
        width="w-auto"
        menuChildren={(close) => (
          <div className="flex gap-0.5 p-1">
            {Object.values(PrReaction).map((reaction) => {
              const mine = comment.reactions.some((one) => one.reaction === reaction && one.mine);
              return (
                <button
                  key={reaction}
                  type="button"
                  aria-label={`React ${reaction}`}
                  aria-pressed={mine}
                  onClick={() => {
                    close();
                    onReact(reaction, !mine);
                  }}
                  className={`cursor-pointer rounded-md border-0 px-1.5 py-1 text-base ${mine ? 'bg-accent-100' : 'bg-transparent hover:bg-neutral-200'}`}
                >
                  {PR_REACTION_EMOJI[reaction]}
                </button>
              );
            })}
          </div>
        )}
      >
        <span aria-hidden className="text-xs text-neutral-700">
          ☺+
        </span>
      </MenuButton>
    </div>
  );
}

const CHIP = 'flex-none rounded-full px-2 py-px font-body text-xs font-semibold';

/** The code the comment is on: the diff hunk's last lines, the commented one marked. */
function ThreadCode({ hunk }: { hunk: string }) {
  return (
    <div
      role="img"
      aria-label="The code this comment is on"
      className="overflow-x-auto border-b border-line font-mono text-xs leading-5"
    >
      {hunkRows(hunk).map((row, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: hunk lines have no id
          key={index}
          className={`flex w-max min-w-full whitespace-pre pr-3 ${
            row.header
              ? 'bg-diff-hunk text-diff-hunk-text'
              : row.sign === '+'
                ? 'bg-diff-add'
                : row.sign === '-'
                  ? 'bg-diff-del'
                  : ''
          } ${row.marked ? 'shadow-[inset_3px_0_0_var(--color-accent)]' : ''}`}
        >
          <span className="w-11 flex-none select-none pr-2.5 text-right text-neutral-600">{row.number ?? ''}</span>
          <span>{row.header ? row.text : `${row.sign === ' ' ? ' ' : row.sign} ${row.text}`}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * One comment thread as a card: its state and place, the code it is on, its comments, and Resolve, Reply, the agent's
 * Check reply and Address comment; each comment of yours has a three-dot menu to delete it. The header folds it; a resolved thread starts folded.
 */
export function Thread({
  pr,
  root,
  showCode = true,
}: {
  pr: PullRequestDetail;
  root: PrComment;
  /** Show the code the comment is on; off when the thread already sits under its line in the diff. */
  showCode?: boolean;
}) {
  const { repo_id: repoId, number } = pr;
  const post = usePostComment(repoId, number);
  const resolve = useResolveComment(repoId, number);
  const remove = useDeleteComment(repoId, number);
  const edit = useEditComment(repoId, number);
  const react = useReact(repoId, number);
  // The comment open to edit, kept with its words.
  const [editing, setEditing] = useStored(
    `workspace.editing.${repoId}#${number}.${root.id}`,
    z.string().nullable(),
    null,
  );
  const editable = pr.capabilities.includes(PrCapability.EditComment);
  const reactable = pr.capabilities.includes(PrCapability.Reactions);
  const actions = useContext(ThreadActionsContext);
  const refs = useMemo(() => pullRequestRefs(pr), [pr]);
  const [replying, setReplying] = useStored(`workspace.replying.${repoId}#${number}.${root.id}`, z.boolean(), false);
  const [open, setOpen] = useStored(
    `workspace.thread-open.${repoId}#${number}.${root.id}`,
    z.boolean(),
    !root.resolved,
  );
  const replies = pr.comments
    .filter((comment) => comment.parent_id === root.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const comments = [root, ...replies];
  const inline = root.file_path !== null;
  // Bitbucket resolves any top-level comment; GitHub only a review thread on a line, so its general comments have no Resolve.
  const resolvable = inline || pr.host === GitHost.Bitbucket;
  const outdated = isOutdated(pr.files, root);
  const [deleting, setDeleting] = useState<PrComment | null>(null);
  const place =
    root.file_path === null ? 'General comment' : `${root.file_path}${root.line ? ` · line ${root.line}` : ''}`;
  const check = canCheck({ root, replies });
  const waiting = actions?.busy ?? false;
  return (
    <div
      data-thread={root.id}
      className={`overflow-hidden rounded-xl border border-line bg-card font-body shadow-sm ${root.resolved ? 'opacity-80' : ''}`}
    >
      <button
        type="button"
        aria-expanded={open}
        title={open ? 'Fold this thread' : 'Open this thread'}
        onClick={() => setOpen(!open)}
        className={`flex w-full cursor-pointer items-center gap-2 border-0 bg-neutral-100 px-3.5 py-2 text-left text-xs text-text hover:bg-neutral-200 ${open ? 'border-b border-line' : ''}`}
      >
        <span aria-hidden className={`text-xs text-neutral-600 transition-transform ${open ? 'rotate-90' : ''}`}>
          ▶
        </span>
        <span className={`${CHIP} ${root.resolved ? 'bg-ok/15 text-ok' : 'bg-accent-100 text-accent-700'}`}>
          {root.resolved ? 'resolved' : 'open'}
        </span>
        <span className="min-w-0 truncate font-mono">{place}</span>
        {outdated && (
          <span title="A later commit moved or removed this line" className={`${CHIP} bg-warn/15 text-warn`}>
            Outdated
          </span>
        )}
        {!open && (
          <span className="ml-auto flex-none text-neutral-600">
            {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
          </span>
        )}
      </button>
      {open && (
        <>
          {showCode && root.hunk !== null && <ThreadCode hunk={root.hunk} />}
          {comments.map((comment) => (
            <div key={comment.id} className="flex gap-2.5 border-b border-line px-3 py-2.5 text-[13px]">
              <Avatar name={comment.author} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="-my-1 flex items-center gap-2 text-xs">
                  <strong>{comment.author}</strong>
                  {comment.by_agent && (
                    <span
                      title="The agent wrote this comment on your behalf"
                      className={`${CHIP} bg-accent-100 text-accent-700`}
                    >
                      agent
                    </span>
                  )}
                  <span title={new Date(comment.created_at).toLocaleString()} className="text-neutral-600">
                    {ago(comment.created_at)}
                  </span>
                  {comment.is_mine && (
                    <CommentMenu
                      onEdit={
                        editable
                          ? () => {
                              edit.reset();
                              setEditing(comment.id);
                            }
                          : undefined
                      }
                      onDelete={() => {
                        remove.reset();
                        setDeleting(comment);
                      }}
                    />
                  )}
                </div>
                {editing === comment.id ? (
                  <CommentEditor
                    draft={`${repoId}#${number}`}
                    comment={comment}
                    pending={edit.isPending}
                    error={edit.error}
                    onCancel={() => setEditing(null)}
                    onSave={(body) =>
                      void edit.mutateAsync({ comment_id: comment.id, body }).then(
                        () => {
                          dropStored(`workspace.draft.${repoId}#${number}.edit-comment.${comment.id}`);
                          setEditing(null);
                        },
                        () => {}, // The box shows the error.
                      )
                    }
                  />
                ) : (
                  <Markdown source={comment.body} refs={refs} className="mt-1" />
                )}
                {reactable && (
                  <Reactions
                    comment={comment}
                    pending={react.isPending}
                    onReact={(reaction, on) => react.mutate({ comment_id: comment.id, reaction, on })}
                  />
                )}
              </div>
            </div>
          ))}
          {replying && (
            <div className="border-b border-line bg-surface px-3 py-2">
              <CommentComposer
                label={`Reply to ${root.author}`}
                draft={`${repoId}#${number}.reply.${root.id}`}
                placeholder="Reply in this thread"
                submitLabel="Reply"
                pending={post.isPending}
                error={post.error}
                autoFocus
                onCancel={() => setReplying(false)}
                onSubmit={(body, done) =>
                  void post.mutateAsync({ body, parent_id: root.id }).then(
                    () => {
                      done();
                      setReplying(false);
                    },
                    () => {}, // The box shows the error.
                  )
                }
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            {resolvable && (
              <Button
                className="px-2.5 py-1 text-xs"
                disabled={resolve.isPending}
                title={
                  root.resolved
                    ? 'Open this thread again on the Git host'
                    : 'Mark this thread resolved on the Git host. Address comments skips resolved threads.'
                }
                onClick={() => resolve.mutate({ comment_id: root.id, resolved: !root.resolved })}
              >
                {root.resolved ? 'Unresolve' : 'Resolve'}
              </Button>
            )}
            <Button
              className="px-2.5 py-1 text-xs"
              disabled={replying}
              title="Reply in this thread on the Git host"
              onClick={() => setReplying(true)}
            >
              Reply
            </Button>
            {actions && !root.resolved && (
              <>
                <span aria-hidden className="mx-1 h-4.5 w-px bg-divider" />
                {check && (
                  <Button
                    className="border-accent-200 bg-accent-100 px-2.5 py-1 text-xs text-accent-900"
                    disabled={waiting || actions.starting !== null}
                    title={
                      waiting
                        ? SESSION_BUSY
                        : 'The agent reads the replies in this thread against the code and says whether each is fixed. The console posts its answer here and resolves the thread when it is fixed.'
                    }
                    onClick={() => actions.start(PrAction.CheckReplies, root.id)}
                  >
                    {actions.starting === PrAction.CheckReplies && <Spinner />}✓ Check reply
                  </Button>
                )}
                <Button
                  className="border-accent-200 bg-accent-100 px-2.5 py-1 text-xs text-accent-900"
                  disabled={waiting || actions.starting !== null}
                  title={
                    waiting
                      ? SESSION_BUSY
                      : 'The agent changes the code for this thread. The console pushes one commit to the branch, replies here and resolves the thread.'
                  }
                  onClick={() => actions.start(PrAction.AddressComments, root.id)}
                >
                  {actions.starting === PrAction.AddressComments && <Spinner />}✎ Address comment
                </Button>
              </>
            )}
          </div>
          {(resolve.error ?? react.error) && (
            <div role="alert" className="px-3 pb-2 text-xs text-accent-700">
              {(resolve.error ?? react.error)?.message}
            </div>
          )}
        </>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this comment?"
          action="Delete"
          pending={remove.isPending}
          error={remove.error?.message}
          onCancel={() => setDeleting(null)}
          onConfirm={() => remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        >
          It is removed from the pull request on the host and cannot be undone.
        </ConfirmDialog>
      )}
    </div>
  );
}
