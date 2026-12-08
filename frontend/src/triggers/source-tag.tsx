import { SkillSource } from '@ops-console/shared';

const LOOK: Record<SkillSource, { text: string; tip: string; style: string }> = {
  [SkillSource.Builtin]: {
    text: 'Ops Console',
    tip: 'Ships with the console. Read only: the console updates its text.',
    style: 'bg-neutral-200 text-neutral-700',
  },
  [SkillSource.Custom]: { text: 'Yours', tip: 'One of your Custom Skills.', style: 'bg-accent text-on-fill' },
};

/** Where the skill a job followed comes from: the console's own, or a Custom Skill an older job copied. */
export function SourceTag({ source }: { source: SkillSource }) {
  const look = LOOK[source];
  return (
    <span
      title={look.tip}
      className={`inline-flex flex-none items-center rounded-full px-2 py-px text-[10px] font-semibold whitespace-nowrap ${look.style}`}
    >
      {look.text}
    </span>
  );
}
