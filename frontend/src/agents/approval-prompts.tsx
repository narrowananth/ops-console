import { APPROVAL_REMEMBERS, type Approval, ApprovalKind, ApprovalRemember, ApprovalStatus } from '@ops-console/shared';
import { Button } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { Empty } from '../components/ui/empty';
import { useDecideApproval, usePendingApprovals } from '../lib/queries';
import { useHeldApprovals } from '../workspace/typing-guard';

const EDIT_ICON = 'M10.5 2.5l3 3L6 13l-3.5.5L3 10l7.5-7.5Z';
const COMMAND_ICON = 'M3 4.5l3.5 3.5L3 11.5M8 12h5';

function KindIcon({ path }: { path: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The operator's answer to one Approval: yes or no, how long a yes lasts, and whether a no stops the turn. */
type Answer = {
  decision: ApprovalStatus.Approved | ApprovalStatus.Denied;
  remember?: ApprovalRemember;
  cancel?: boolean;
};

/**
 * Claude Code's own prompt: a file edit, or a command. A stored row of any other kind reads as a command. Besides
 * Approve and Deny: Allow for this Session and Always allow, where the kind may be remembered, and Stop turn.
 */
function ApprovalCard({
  approval,
  busy: deciding,
  held,
  onDecide,
}: {
  approval: Approval;
  busy: boolean;
  /** Came in while the operator typed: its buttons wait for a pause (the typing guard). */
  held: boolean;
  onDecide: (a: Answer) => void;
}) {
  const busy = deciding || held;
  const edit = approval.kind === ApprovalKind.Edit;
  const remembers = APPROVAL_REMEMBERS[approval.kind];
  const what = edit ? 'file edits' : 'this command';
  return (
    <li
      aria-label={`Approval needed: ${approval.summary}`}
      data-approval-id={approval.id}
      data-held={held ? '' : undefined}
      tabIndex={-1}
      className="overflow-hidden rounded-xl border border-divider bg-card shadow-sm"
    >
      <div className="flex gap-3 px-4 pt-3.5 pb-3">
        <span
          aria-hidden
          className="mt-0.5 flex size-8 flex-none items-center justify-center rounded-lg bg-neutral-200 text-neutral-800"
        >
          <KindIcon path={edit ? EDIT_ICON : COMMAND_ICON} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-neutral-700 uppercase">
            <span>Approval needed</span>
            <span aria-hidden className="text-neutral-500">
              ·
            </span>
            <span className="font-normal normal-case tracking-normal">{edit ? 'File edit' : 'Action'}</span>
          </div>
          <p className="m-0 max-h-48 overflow-y-auto text-sm leading-relaxed font-medium break-words whitespace-pre-line text-text">
            {approval.summary}
          </p>
          {approval.command && (
            <CodeBlock
              text={approval.command}
              tone="light"
              className="m-0 max-h-40 overflow-auto rounded-lg border border-line bg-neutral-200 py-2 pl-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-neutral-900"
            />
          )}
        </div>
      </div>
      {held && (
        <p role="status" className="m-0 border-t border-line px-4 py-2 text-xs text-neutral-700">
          Held while you type, so a key meant for your message does not answer it. It unlocks when you pause.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-surface/60 px-4 py-2.5">
        <Button
          variant="primary"
          className="px-3.5 py-1.5 text-[13px]"
          disabled={busy}
          title="Let the agent run this once"
          onClick={() => onDecide({ decision: ApprovalStatus.Approved })}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
            <path
              d="m3 8.5 3.2 3L13 4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Approve
        </Button>
        <Button
          className="px-3.5 py-1.5 text-[13px]"
          disabled={busy}
          title="Refuse it. The agent is told no."
          onClick={() => onDecide({ decision: ApprovalStatus.Denied })}
        >
          Deny
        </Button>
        {remembers.includes(ApprovalRemember.Session) && (
          <Button
            variant="plain"
            className="px-2.5 py-1.5 text-[13px]"
            disabled={busy}
            title={`Approve, and stop asking about ${what} in this Session`}
            onClick={() => onDecide({ decision: ApprovalStatus.Approved, remember: ApprovalRemember.Session })}
          >
            Allow for this Session
          </Button>
        )}
        {remembers.includes(ApprovalRemember.Always) && (
          <Button
            variant="plain"
            className="px-2.5 py-1.5 text-[13px]"
            disabled={busy}
            title={`Approve, and stop asking about ${what} in every Session. Settings › Sessions lists what you allowed.`}
            onClick={() => onDecide({ decision: ApprovalStatus.Approved, remember: ApprovalRemember.Always })}
          >
            Always allow
          </Button>
        )}
        <Button
          variant="plain"
          className="ml-auto px-2.5 py-1.5 text-[13px]"
          disabled={busy}
          title="Refuse it and stop the agent's turn"
          onClick={() => onDecide({ decision: ApprovalStatus.Denied, cancel: true })}
        >
          Stop turn
        </Button>
      </div>
    </li>
  );
}

/** Pending Approvals, each with its command; `sessionId` narrows them to one Session. */
export function ApprovalPrompts({ sessionId }: { sessionId?: string }) {
  const approvals = usePendingApprovals();
  const decide = useDecideApproval();
  const ids = (approvals.data ?? [])
    .filter((approval) => sessionId === undefined || approval.session_id === sessionId)
    .map((approval) => approval.id);
  const held = useHeldApprovals(sessionId, ids);
  if (approvals.isPending) return <Empty>Loading approvals…</Empty>;
  if (approvals.isError) return <Empty>Could not load approvals.</Empty>;
  const pending = approvals.data.filter((approval) => sessionId === undefined || approval.session_id === sessionId);
  if (pending.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {pending.map((approval) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          busy={decide.isPending}
          held={held.has(approval.id)}
          onDecide={(answer) => decide.mutate({ id: approval.id, ...answer })}
        />
      ))}
    </ul>
  );
}
