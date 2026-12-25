import {
  PrCapability,
  type PrCheck,
  PrCheckState,
  PrFixKind,
  PrState,
  type PullRequestDetail,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isWebUrl } from '../browser/loopback';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import {
  useApproveRuns,
  usePrArtifacts,
  usePrChecks,
  usePrOptions,
  useSetLabels,
  useSetReviewers,
  useStartPrFix,
} from '../lib/pr-host-queries';
import { pullRequestPath, sessionPath } from './links';
import { Avatar, checksItem, type Tone, ToneMark } from './pr-meta';

/**
 * A card of the Decision column: its title and any mark on top, its content under. `flash` rings it for a moment when a
 * Ready to merge? card sent the operator here.
 */
export function SideCard({
  id,
  label,
  title,
  mark,
  flash = false,
  children,
}: {
  /** The anchor a Ready to merge? card scrolls to. */
  id: string;
  /** The region's name. */
  label: string;
  title: ReactNode;
  mark?: ReactNode;
  flash?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={label}
      className={`scroll-mt-3 rounded-xl border border-line bg-card px-4 py-3.5 shadow-sm motion-safe:transition-shadow motion-safe:duration-500 ${
        flash ? 'shadow-[0_0_0_3px_var(--color-accent-300)]' : ''
      }`}
    >
      <h3 className="m-0 mb-2 flex items-center gap-2 text-[13px] font-semibold">
        {mark}
        <span className="min-w-0 flex-1">{title}</span>
      </h3>
      {children}
    </section>
  );
}

const CHECK_TONE: Record<PrCheckState, Tone> = {
  [PrCheckState.Queued]: 'wait',
  [PrCheckState.Running]: 'run',
  [PrCheckState.Passed]: 'ok',
  [PrCheckState.Failed]: 'bad',
  [PrCheckState.Skipped]: 'wait',
  [PrCheckState.Cancelled]: 'bad',
  [PrCheckState.WaitingApproval]: 'wait',
};

const CHECK_STATE: Record<PrCheckState, string> = {
  [PrCheckState.Queued]: 'queued',
  [PrCheckState.Running]: 'running',
  [PrCheckState.Passed]: 'passed',
  [PrCheckState.Failed]: 'failed',
  [PrCheckState.Skipped]: 'skipped',
  [PrCheckState.Cancelled]: 'cancelled',
  [PrCheckState.WaitingApproval]: 'waiting for approval',
};

const failing = (check: PrCheck) => check.state === PrCheckState.Failed || check.state === PrCheckState.Cancelled;

/**
 * The checks on the head commit: each with its state, its page and whether the base requires it, failing ones first.
 * Fix in a Session opens a Repo Session on the branch told which checks to fix; a run from a fork waits for Approve.
 */
export function ChecksCard({ pr, flash }: { pr: PullRequestDetail; flash: boolean }) {
  const item = checksItem(pr);
  const listed = pr.capabilities.includes(PrCapability.Checks);
  const checks = usePrChecks(pr.repo_id, pr.number, pr.head_sha, listed);
  const fix = useStartPrFix(pr.repo_id, pr.number);
  const approve = useApproveRuns(pr.repo_id, pr.number);
  const navigate = useNavigate();
  const all = checks.data ?? [];
  const order = (check: PrCheck) => (failing(check) ? 0 : check.state === PrCheckState.Passed ? 2 : 1);
  const sorted = [...all].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  const broken = sorted.filter(failing);
  const waiting = [
    ...new Set(
      all.filter((one) => one.state === PrCheckState.WaitingApproval && one.run_id !== null).map((one) => one.run_id),
    ),
  ] as string[];
  const open = pr.state === PrState.Open;
  const startFix = (names: string[]) =>
    fix.mutate(
      { kind: PrFixKind.FailingChecks, checks: names },
      { onSuccess: (session) => navigate(sessionPath(session.id)) },
    );
  const title =
    listed && all.length > 0
      ? `${all.filter((one) => one.state === PrCheckState.Passed).length} of ${all.length} checks passed`
      : item.title;
  return (
    <SideCard id="pr-checks" label="Checks" title={title} mark={<ToneMark tone={item.tone} />} flash={flash}>
      {listed && checks.isError && (
        <p role="alert" className="m-0 mb-1.5 text-xs text-warn">
          Could not read the checks: {checks.error.message}
        </p>
      )}
      {listed && sorted.length > 0 ? (
        <ul aria-label="Each check" className="m-0 mb-2 flex list-none flex-col gap-1 p-0 text-xs">
          {sorted.map((check) => (
            <li key={check.name} className="flex items-center gap-1.5" title={check.description ?? undefined}>
              <ToneMark tone={CHECK_TONE[check.state]} />
              {check.url && isWebUrl(check.url) ? (
                <a
                  href={check.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-text no-underline hover:underline"
                >
                  {check.name}
                </a>
              ) : (
                <span className="min-w-0 flex-1 truncate">{check.name}</span>
              )}
              {check.required && (
                <span
                  title={`${pr.base_branch} requires it to pass before a merge`}
                  className="flex-none rounded-full bg-neutral-200 px-1.5 text-[10px] font-semibold text-neutral-800"
                >
                  Required
                </span>
              )}
              <span className="sr-only">{CHECK_STATE[check.state]}</span>
              {open && failing(check) && (
                <button
                  type="button"
                  aria-label={`Fix ${check.name} in a Session`}
                  title={`Open a Session on ${pr.branch} that fixes ${check.name}`}
                  disabled={fix.isPending}
                  onClick={() => startFix([check.name])}
                  className="flex-none cursor-pointer border-0 bg-transparent p-0 text-[11px] font-semibold text-accent-700 hover:underline disabled:opacity-60"
                >
                  Fix
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 mb-1.5 text-xs text-neutral-700">
          {listed && checks.isPending ? 'Reading the checks…' : `${item.tip}.`}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        {open && broken.length > 0 && (
          <Button
            variant="primary"
            className="justify-center px-3 py-1.5 text-xs"
            disabled={fix.isPending}
            title={`Open a Session on ${pr.branch} told which checks failed, with their links. It commits; you push.`}
            onClick={() => startFix(broken.map((one) => one.name))}
          >
            {fix.isPending && <Spinner />}
            Fix in a Session
          </Button>
        )}
        {open && waiting.length > 0 && pr.capabilities.includes(PrCapability.ApproveWorkflows) && (
          <Button
            className="justify-center px-3 py-1.5 text-xs"
            disabled={approve.isPending}
            title="These runs come from a fork. Let them run on the host."
            onClick={() => approve.mutate(waiting)}
          >
            Approve and run
          </Button>
        )}
        {(fix.error ?? approve.error) && (
          <p role="alert" className="m-0 text-xs text-warn">
            {(fix.error ?? approve.error)?.message}
          </p>
        )}
        {pr.capabilities.includes(PrCapability.Artifacts) && <Artifacts pr={pr} />}
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className="text-xs font-semibold text-accent-700 no-underline hover:underline"
        >
          See them on {pr.host} ↗
        </a>
      </div>
    </SideCard>
  );
}

/** Files the pull request's CI runs kept, read when the operator opens the list. */
function Artifacts({ pr }: { pr: PullRequestDetail }) {
  const [open, setOpen] = useState(false);
  const artifacts = usePrArtifacts(pr.repo_id, pr.number, open);
  return (
    <details className="text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-neutral-800">Artifacts</summary>
      {artifacts.isPending ? (
        <p className="m-0 mt-1 text-neutral-700">{open ? 'Reading…' : ''}</p>
      ) : artifacts.isError ? (
        <p role="alert" className="m-0 mt-1 text-warn">
          Could not read them: {artifacts.error.message}
        </p>
      ) : artifacts.data.length === 0 ? (
        <p className="m-0 mt-1 text-neutral-700">The CI kept no files.</p>
      ) : (
        <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
          {artifacts.data.map((one) => (
            <li key={one.id} className="flex items-center gap-1.5">
              {one.expired ? (
                <span className="min-w-0 flex-1 truncate text-neutral-600">{one.name} (expired)</span>
              ) : (
                <a
                  href={one.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-text no-underline hover:underline"
                >
                  {one.name}
                </a>
              )}
              {one.size_bytes !== null && (
                <span className="flex-none text-neutral-600 tabular-nums">{sizeOf(one.size_bytes)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

const sizeOf = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(0)} KB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export function PeopleCard({ pr, flash }: { pr: PullRequestDetail; flash: boolean }) {
  const approvals = pr.approved_by.length;
  return (
    <SideCard
      id="pr-people"
      label="People"
      title={approvals === 0 ? 'No approval yet' : `${approvals} ${approvals === 1 ? 'approval' : 'approvals'}`}
      flash={flash}
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px]">
        <li className="flex items-center gap-2">
          <Avatar name={pr.author} size="sm" />
          <span className="min-w-0 truncate">{pr.author}</span>
          <span className="ml-auto text-xs text-neutral-700">author</span>
        </li>
        {pr.approved_by.map((name) => (
          <li key={name} className="flex items-center gap-2">
            <Avatar name={name} size="sm" />
            <span className="min-w-0 truncate">{name}</span>
            <span className="ml-auto rounded-full bg-ok/15 px-2 py-px text-xs font-semibold text-ok">approved</span>
          </li>
        ))}
        {pr.reviewers.map((name) => (
          <li key={name} className="flex items-center gap-2">
            <Avatar name={name} size="sm" />
            <span className="min-w-0 truncate">{name}</span>
            <span className="ml-auto text-xs text-neutral-700">asked</span>
          </li>
        ))}
        {approvals === 0 && <li className="text-xs text-neutral-700">Merge unlocks once a reviewer approves.</li>}
      </ul>
      {pr.capabilities.includes(PrCapability.Reviewers) && pr.state === PrState.Open && <ReviewersEditor pr={pr} />}
    </SideCard>
  );
}

/**
 * Names on a pull request the operator adds and removes, reviewers or labels: each with its remove button, then a
 * searchable list of what the Repo offers, read when it opens. A name the host does not list can be typed in.
 */
function NamesEditor({
  what,
  names,
  offered,
  onOpen,
  pending,
  error,
  onChange,
}: {
  what: string;
  names: string[];
  offered: string[];
  onOpen: () => void;
  pending: boolean;
  error: Error | null;
  onChange: (names: string[]) => void;
}) {
  const options = offered.filter((one) => !names.includes(one)).map((one) => ({ value: one, label: one }));
  return (
    <div className="mt-2 flex flex-col gap-1.5" onPointerDownCapture={onOpen} onFocusCapture={onOpen}>
      {names.length > 0 && (
        <ul aria-label={`${what}s`} className="m-0 flex list-none flex-wrap gap-1 p-0">
          {names.map((name) => (
            <li key={name} className="flex items-center gap-1 rounded-full bg-neutral-200 py-px pr-1 pl-2 text-xs">
              {name}
              <button
                type="button"
                aria-label={`Remove ${what.toLowerCase()} ${name}`}
                disabled={pending}
                onClick={() => onChange(names.filter((one) => one !== name))}
                className="cursor-pointer rounded-full border-0 bg-transparent px-1 text-neutral-700 hover:bg-neutral-300"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <Dropdown
        label={`Add ${what.toLowerCase()}`}
        compact
        searchable
        disabled={pending}
        value=""
        placeholder={`Add ${what.toLowerCase()}`}
        options={options}
        onChange={(name) => onChange([...names, name])}
        create={{ label: (name) => `Add “${name}”`, onCreate: (name) => onChange([...names, name]) }}
      />
      {error && (
        <p role="alert" className="m-0 text-xs text-warn">
          {error.message}
        </p>
      )}
    </div>
  );
}

function ReviewersEditor({ pr }: { pr: PullRequestDetail }) {
  const [asked, setAsked] = useState(false);
  const options = usePrOptions(pr.repo_id, asked);
  const set = useSetReviewers(pr.repo_id, pr.number);
  return (
    <NamesEditor
      what="Reviewer"
      names={pr.reviewers}
      offered={(options.data?.people ?? []).filter((one) => one !== pr.author)}
      onOpen={() => setAsked(true)}
      pending={set.isPending}
      error={set.error}
      onChange={(names) => set.mutate(names)}
    />
  );
}

/** The pull request's labels, added and removed where the host allows it. */
export function LabelsCard({ pr }: { pr: PullRequestDetail }) {
  const editable = pr.capabilities.includes(PrCapability.Labels);
  const [asked, setAsked] = useState(false);
  const options = usePrOptions(pr.repo_id, asked);
  const set = useSetLabels(pr.repo_id, pr.number);
  if (!editable && pr.labels.length === 0) return null;
  return (
    <SideCard id="pr-labels" label="Labels" title={pr.labels.length === 0 ? 'No labels' : 'Labels'}>
      {editable ? (
        <NamesEditor
          what="Label"
          names={pr.labels}
          offered={(options.data?.labels ?? []).map((one) => one.name)}
          onOpen={() => setAsked(true)}
          pending={set.isPending}
          error={set.error}
          onChange={(names) => set.mutate(names)}
        />
      ) : (
        <ul aria-label="Labels" className="m-0 flex list-none flex-wrap gap-1 p-0">
          {pr.labels.map((name) => (
            <li key={name} className="rounded-full bg-neutral-200 px-2 py-px text-xs">
              {name}
            </li>
          ))}
        </ul>
      )}
    </SideCard>
  );
}

/**
 * The stack the pull request sits in, top first: each one's base is the branch of the one under it, and the bottom one
 * goes into the Repo's base. Each opens here; this one is marked.
 */
export function StackCard({ pr }: { pr: PullRequestDetail }) {
  if (pr.stack.length < 2) return null;
  const at = pr.stack.findIndex((one) => one.number === pr.number);
  const bottom = pr.stack[0];
  const top = [...pr.stack].reverse();
  return (
    <SideCard id="pr-stack" label="Stack" title={`Stack · ${at + 1} of ${pr.stack.length}`}>
      <ol aria-label="Pull requests in the stack" className="m-0 flex list-none flex-col p-0 text-xs">
        {top.map((one) => {
          const here = one.number === pr.number;
          return (
            <li key={one.number} className="relative flex items-center gap-2 py-1 pl-4">
              <span
                aria-hidden
                className={`absolute left-1 size-2 rounded-full border-[1.5px] ${here ? 'border-accent bg-accent' : 'border-neutral-500 bg-card'}`}
              />
              {here ? (
                <span aria-current="page" className="min-w-0 flex-1 truncate font-semibold">
                  #{one.number} {one.title}
                </span>
              ) : (
                <Link
                  to={pullRequestPath(pr.repo_id, one.number)}
                  title={`${one.branch} → ${one.base_branch}`}
                  className="min-w-0 flex-1 truncate text-text no-underline hover:underline"
                >
                  #{one.number} {one.title}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      {bottom && (
        <p className="m-0 mt-1 pl-4 text-[11px] text-neutral-700">
          into <span className="font-mono">{bottom.base_branch}</span>. Merge from the bottom up.
        </p>
      )}
    </SideCard>
  );
}
