import {
  type MergeMethod,
  PrAction,
  PrMergeState,
  PrReviewEvent,
  PrReviewState,
  PrState,
  type PullRequestDetail,
} from '@ops-console/shared';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { item, menu } from '../components/ui/item';
import { Markdown } from '../components/ui/markdown';
import { Segmented } from '../components/ui/segmented';
import { useMergePullRequest, usePullRequest, useReviewPullRequest, useStartPrAction } from '../lib/queries';
import { useStored } from '../lib/remember';
import { AddressCommentsDialog } from './address-comments';
import { AgentReviewDialog } from './agent-review-dialog';
import { pullRequestRefs, sessionPath } from './links';
import { MERGE_METHOD_OPTIONS, useStartingMergeMethod } from './merge-methods';
import { PrActivity } from './pr-activity';
import { useViewed } from './pr-file';
import { PrFiles } from './pr-files';
import { ConflictBanner, PrCommits } from './pr-history';
import {
  ADDRESS_TIP,
  AGENT_REVIEW_TIP,
  BUSY_TITLE,
  CHECK_REPLIES_TIP,
  openThreads,
  repliedThreads,
  roundWorking,
  sessionWorking,
} from './pr-jobs';
import { Avatar, PrMeta, ToneMark } from './pr-meta';
import { ReadinessStrip, type ReadinessTarget } from './pr-readiness';
import { PrSessions } from './pr-sessions';
import { ChecksCard, PeopleCard, SideCard } from './pr-sidebar';
import { CommitsIcon, FilesIcon, OverviewIcon, PrTabs } from './pr-tabs';
import { type ThreadActions, ThreadActionsContext } from './pr-thread';

export function PullRequestView({ repoId, number }: { repoId: string; number: number }) {
  const pull = usePullRequest(repoId, number);
  const review = useReviewPullRequest(repoId, number);
  const merge = useMergePullRequest(repoId, number);
  const start = useStartPrAction(repoId, number);

  if (pull.isPending) return <Empty>Reading the pull request…</Empty>;
  if (pull.isError) return <Empty>Could not read the pull request: {pull.error.message}</Empty>;
  return <Loaded pr={pull.data} review={review} merge={merge} start={start} />;
}

function Loaded(props: {
  pr: PullRequestDetail;
  review: ReturnType<typeof useReviewPullRequest>;
  merge: ReturnType<typeof useMergePullRequest>;
  start: ReturnType<typeof useStartPrAction>;
}) {
  const { pr, review, merge, start } = props;
  const navigate = useNavigate();
  // Starting opens the new Session, as New Session does.
  const startAction = (input: Parameters<typeof start.mutate>[0]) =>
    start.mutate(input, { onSuccess: (session) => navigate(sessionPath(session.id)) });
  const [changes, setChanges] = useStored(
    `workspace.draft.${pr.repo_id}#${pr.number}.changes`,
    z.string().nullable(),
    null,
  );
  const [confirmMerge, setConfirmMerge] = useState(false);
  const defaultMergeMethod = useStartingMergeMethod();
  const [pickedMergeMethod, setMergeMethod] = useState<MergeMethod | null>(null);
  const mergeMethod = pickedMergeMethod ?? defaultMergeMethod;
  const [picking, setPicking] = useState(false);
  const [noting, setNoting] = useState(false);
  const [more, setMore] = useState(false);
  const [tab, setTab] = useStored('workspace.pr-tab', z.enum(['overview', 'files', 'commits']), 'overview');
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  // The section a Ready to merge? card sent the operator to, ringed for a moment.
  const [flash, setFlash] = useState<ReadinessTarget | null>(null);
  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => setFlash(null), 1400);
    return () => clearTimeout(timer);
  }, [flash]);
  // Conflicts are told by the banner when the branch conflicts, else by the checks card.
  const jump = (target: ReadinessTarget) => {
    setTab('overview');
    const id =
      target === 'conflicts'
        ? pr.conflicts?.state === PrMergeState.Conflict
          ? 'pr-conflicts'
          : 'pr-checks'
        : `pr-${target}`;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })),
    );
    setFlash(target === 'conflicts' && pr.conflicts?.state !== PrMergeState.Conflict ? 'checks' : target);
  };
  const viewed = useViewed(pr);
  const refs = useMemo(() => pullRequestRefs(pr), [pr]);
  // One Session serves the three buttons: while its turn runs, all of them wait.
  const working = sessionWorking(pr);
  const reviewing = roundWorking(pr, PrAction.Review);
  const checking = roundWorking(pr, PrAction.CheckReplies);
  // Its findings are already on the host; the next review waits for a new commit.
  const reviewed = pr.latest_agent_review !== null && !pr.latest_agent_review.stale;
  const open = pr.state === PrState.Open;
  const canAddress = open && openThreads(pr).length > 0;
  const replied = open ? repliedThreads(pr).length : 0;
  const error = review.error ?? merge.error ?? start.error;

  // A thread's own buttons start a Round for that thread; they wait while the PR Session's turn runs.
  const threadActions: ThreadActions = {
    busy: working,
    starting: start.isPending ? (start.variables?.action ?? null) : null,
    start: (action, commentId) => startAction({ action, comment_ids: [commentId] }),
  };

  const BTN = 'px-3 py-1.5 text-xs';
  const approved = pr.review_state === PrReviewState.Approved;
  const conflicted = pr.conflicts?.state === PrMergeState.Conflict;
  // Files changed renders on the next paint; then the file scrolls into view.
  const openFile = (name: string) => {
    setTab('files');
    requestAnimationFrame(() =>
      document.querySelector(`section[aria-label="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'start' }),
    );
  };
  const actions = open && (
    <div className="flex flex-none flex-wrap items-center justify-end gap-1.5">
      <Button
        className={BTN}
        disabled={start.isPending || working || reviewed}
        title={
          working
            ? BUSY_TITLE
            : reviewed
              ? 'The agent already reviewed this commit. Push a change to review again.'
              : AGENT_REVIEW_TIP
        }
        onClick={() => setNoting(true)}
      >
        {reviewing && <Spinner />}
        {reviewing
          ? 'Agent reviewing…'
          : start.isPending && start.variables?.action === PrAction.Review
            ? 'Starting…'
            : reviewed
              ? 'Reviewed at this commit'
              : 'Review PR'}
      </Button>
      {!pr.is_mine && (
        <Button
          className={BTN}
          disabled={review.isPending}
          title={`Approve this pull request on the Git host as you. ${viewed.count} of ${pr.files.length} files viewed.`}
          onClick={() => review.mutate({ event: PrReviewEvent.Approve })}
        >
          <span aria-hidden className="text-ok">
            ✓
          </span>
          Approve
        </Button>
      )}
      <span className="group relative">
        <Button
          variant="primary"
          className={BTN}
          disabled={!approved || conflicted || confirmMerge}
          title={
            conflicted
              ? `Merge waits until the conflicts with ${pr.base_branch} are resolved on ${pr.branch}`
              : approved
                ? 'Merge this pull request on the Git host. You confirm first.'
                : 'Merge needs an approved review. Approve it here or on the Git host first.'
          }
          onClick={() => setConfirmMerge(true)}
        >
          Merge
        </Button>
        {(!approved || conflicted) && (
          <span
            aria-hidden
            className="pointer-events-none invisible absolute top-full right-0 z-40 mt-2 w-64 rounded-lg bg-neutral-900 px-3 py-2 text-xs text-neutral-100 opacity-0 shadow-lg group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100 motion-safe:transition-opacity"
          >
            <strong className="block">Merge waits on</strong>
            {!approved && <span className="block">an approved review, here or on the Git host</span>}
            {conflicted && (
              <span className="block">
                the conflicts with {pr.base_branch}, resolved on {pr.branch}
              </span>
            )}
          </span>
        )}
      </span>
      {!pr.is_mine && (
        <div className="relative">
          <Button
            icon
            className="size-7.5"
            aria-label="More actions"
            aria-expanded={more}
            title="More actions"
            onClick={() => setMore(!more)}
          >
            <span aria-hidden className="text-base leading-none">
              ⋯
            </span>
          </Button>
          {more && (
            <>
              <button
                type="button"
                aria-label="Close the menu"
                tabIndex={-1}
                className="fixed inset-0 z-40 cursor-default border-0 bg-transparent"
                onClick={() => setMore(false)}
              />
              <div className={`absolute top-full right-0 z-41 mt-1 flex w-52 flex-col ${menu}`}>
                <button
                  type="button"
                  title="Say what needs to change. It posts a review on the Git host that asks the author for changes."
                  className={`px-2.5 py-1.5 text-[13px] ${item(false)}`}
                  onClick={() => {
                    setMore(false);
                    setChanges(changes === null ? '' : null);
                  }}
                >
                  Request changes
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );

  const overview = (
    <>
      <ConflictBanner pr={pr} onOpenFile={openFile} />

      <section aria-label="Description" className="flex flex-col gap-2">
        <h3 className="m-0 px-0.5 text-[15px]">Description</h3>
        <div className="rounded-xl border border-line bg-card px-4.5 py-3.5 shadow-sm">
          {pr.body.trim() === '' ? (
            <p className="m-0 text-[13px] text-neutral-700">No description.</p>
          ) : (
            <div
              className={`relative overflow-hidden motion-safe:transition-[max-height] motion-safe:duration-500 ${
                descriptionOpen
                  ? 'max-h-[400rem]'
                  : 'max-h-40 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-14 after:bg-linear-to-b after:from-transparent after:to-card'
              }`}
            >
              <Markdown source={pr.body} refs={refs} />
            </div>
          )}
        </div>
        {pr.body.trim() !== '' && (
          <button
            type="button"
            aria-expanded={descriptionOpen}
            onClick={() => setDescriptionOpen(!descriptionOpen)}
            className="w-max cursor-pointer border-0 bg-transparent px-0.5 text-xs font-semibold text-accent-700 hover:underline"
          >
            {descriptionOpen ? 'Show less' : 'Show all'}
          </button>
        )}
      </section>

      <div
        id="pr-threads"
        className={`scroll-mt-3 rounded-xl motion-safe:transition-shadow motion-safe:duration-500 ${flash === 'threads' ? 'shadow-[0_0_0_3px_var(--color-accent-300)]' : ''}`}
      >
        <PrActivity pr={pr} />
      </div>
    </>
  );

  const openCount = openThreads(pr).length;
  const sidebar = (
    <aside aria-label="Decision" className="flex min-h-0 w-75 flex-none flex-col @max-[760px]:w-full">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-4 pr-6 pl-1 @max-[760px]:overflow-visible @max-[760px]:px-6 [&>*]:shrink-0">
        <SideCard
          id="pr-agent"
          label="Next steps"
          title={`${openCount} ${openCount === 1 ? 'thread' : 'threads'} open · ${pr.resolved_count} resolved`}
          mark={<ToneMark tone={openCount > 0 ? 'bad' : 'ok'} />}
          flash={flash === 'agent'}
        >
          <div className="flex flex-col gap-1.5">
            {!canAddress && replied === 0 && !checking && (
              <span className="text-xs text-neutral-700">Nothing for the agent to address.</span>
            )}
            {canAddress && (
              <Button
                variant="primary"
                className="justify-center px-3 py-1.5 text-xs"
                disabled={start.isPending || working}
                title={working ? BUSY_TITLE : ADDRESS_TIP}
                onClick={() => setPicking(true)}
              >
                {start.isPending && start.variables?.action === PrAction.AddressComments && <Spinner />}
                Address comments
              </Button>
            )}
            {(replied > 0 || checking) && (
              <Button
                className="justify-center px-3 py-1.5 text-xs"
                disabled={start.isPending || working}
                title={working ? BUSY_TITLE : CHECK_REPLIES_TIP}
                onClick={() => startAction({ action: PrAction.CheckReplies })}
              >
                {start.isPending && start.variables?.action === PrAction.CheckReplies && <Spinner />}
                Check replies
                {replied > 0 && ` · ${replied}`}
              </Button>
            )}
          </div>
        </SideCard>
        <ChecksCard pr={pr} flash={flash === 'checks'} />
        <PeopleCard pr={pr} flash={flash === 'people'} />
        <SideCard id="pr-sessions" label="Sessions" title="Sessions">
          <PrSessions pr={pr} />
        </SideCard>
      </div>
    </aside>
  );

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <header className="flex max-h-[65%] flex-none flex-col gap-3.5 overflow-y-auto border-b border-line px-6 pt-5">
        <div className="flex flex-wrap items-start gap-3">
          <Avatar name={pr.author} />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2 className="m-0 text-xl leading-snug font-bold tracking-[-0.01em]">
              <span className="font-medium text-neutral-600">#{pr.number}</span> {pr.title}
            </h2>
            <PrMeta pr={pr} />
          </div>
          {actions}
        </div>
        {confirmMerge && (
          <div className="flex flex-wrap items-center gap-2 self-end rounded-md border border-line bg-card px-3 py-2 text-xs shadow-sm">
            Merge #{pr.number} on the host?
            <Segmented
              label="Merge method"
              hideLabel
              value={mergeMethod}
              onChange={setMergeMethod}
              options={MERGE_METHOD_OPTIONS}
            />
            <Button
              variant="primary"
              className="px-2.5 py-1 text-xs"
              disabled={merge.isPending}
              title={`Merge ${pr.branch} into ${pr.base_branch} on the Git host now`}
              onClick={() => merge.mutate(mergeMethod, { onSettled: () => setConfirmMerge(false) })}
            >
              Merge
            </Button>
            <Button className="px-2.5 py-1 text-xs" onClick={() => setConfirmMerge(false)}>
              Keep open
            </Button>
          </div>
        )}
        {changes !== null && (
          <div className="flex flex-col gap-1.5 self-end sm:w-96">
            <textarea
              aria-label="What needs to change"
              value={changes}
              rows={3}
              onChange={(event) => setChanges(event.target.value)}
              placeholder="What needs to change"
              className="min-w-0 resize-y rounded-md border border-divider bg-card px-2 py-1 text-xs text-text"
            />
            <div className="flex justify-end gap-1.5">
              <Button className="px-2.5 py-1 text-xs" onClick={() => setChanges(null)}>
                Cancel
              </Button>
              <Button
                className="px-2.5 py-1 text-xs"
                title="Post this as a review that requests changes on the Git host"
                disabled={changes.trim() === '' || review.isPending}
                onClick={() =>
                  review.mutate(
                    { event: PrReviewEvent.RequestChanges, body: changes },
                    { onSuccess: () => setChanges(null) },
                  )
                }
              >
                Send
              </Button>
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="self-end text-xs text-accent-700">
            {error.message}
          </div>
        )}
        <div className="pb-3">
          <PrTabs
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'overview', label: 'Overview', icon: <OverviewIcon /> },
              { id: 'files', label: 'Files changed', icon: <FilesIcon />, count: pr.files.length },
              { id: 'commits', label: 'Commits', icon: <CommitsIcon />, count: pr.commits.length },
            ]}
          />
        </div>
      </header>
      <ThreadActionsContext.Provider value={threadActions}>
        {noting && (
          <AgentReviewDialog
            onCancel={() => setNoting(false)}
            onStart={(note) => {
              setNoting(false);
              startAction({ action: PrAction.Review, ...(note ? { note } : {}) });
            }}
          />
        )}
        {picking && (
          <AddressCommentsDialog
            pr={pr}
            onCancel={() => setPicking(false)}
            onStart={(commentIds) => {
              setPicking(false);
              startAction({ action: PrAction.AddressComments, comment_ids: commentIds });
            }}
          />
        )}
        {tab === 'files' ? (
          // The rail is tied to the tab: the diff takes its width, and Overview and Commits bring it back.
          <PrFiles pr={pr} viewed={viewed} />
        ) : (
          <div className="flex min-h-0 flex-1 gap-4 @max-[760px]:flex-col @max-[760px]:overflow-y-auto">
            <div
              role="tabpanel"
              className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4 [scrollbar-gutter:stable] @max-[760px]:flex-none @max-[760px]:overflow-visible [&>*]:shrink-0"
            >
              {open && <ReadinessStrip pr={pr} onJump={jump} />}
              {tab === 'overview' ? overview : <PrCommits pr={pr} />}
            </div>
            {sidebar}
          </div>
        )}
      </ThreadActionsContext.Provider>
    </div>
  );
}
