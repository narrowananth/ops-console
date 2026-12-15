import type { PullRequestDetail } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Avatar, checksItem, ToneMark } from './pr-meta';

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

export function ChecksCard({ pr, flash }: { pr: PullRequestDetail; flash: boolean }) {
  const item = checksItem(pr);
  return (
    <SideCard id="pr-checks" label="Checks" title={item.title} mark={<ToneMark tone={item.tone} />} flash={flash}>
      <p className="m-0 text-xs text-neutral-700">
        {item.tip}.{' '}
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-accent-700 no-underline hover:underline"
        >
          See them on {pr.host} ↗
        </a>
      </p>
    </SideCard>
  );
}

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
        {approvals === 0 && <li className="text-xs text-neutral-700">Merge unlocks once a reviewer approves.</li>}
      </ul>
    </SideCard>
  );
}
