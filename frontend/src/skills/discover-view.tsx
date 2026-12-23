import { BUILTIN_ID_PREFIX, type PackSkill, type SkillPack, TRIGGER_LABELS, type Trigger } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { item } from '../components/ui/item';
import { useInstallPack, useSkillPacks } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { UninstallPackDialog } from './uninstall-pack';

function PackState({ pack }: { pack: SkillPack }) {
  const text = pack.installed ? 'Installed' : 'Install';
  return (
    <span
      className={`flex-none rounded-full px-2 py-px text-[10px] ${pack.installed ? 'bg-ok/12 text-ok' : 'bg-neutral-200 text-neutral-700'}`}
    >
      {text}
    </span>
  );
}

/** Discover: the Skill packs the console ships, and the open pack with its skills, Install and Uninstall. */
export function DiscoverView({ tabs }: { tabs: ReactNode }) {
  const packs = useSkillPacks();
  const [address, setAddress] = useAddress('pack', 'skill');
  // A link to one skill of a pack names the skill; its pack opens.
  const linked = address.skill?.startsWith(BUILTIN_ID_PREFIX) ? address.skill.slice(BUILTIN_ID_PREFIX.length) : null;
  const linkedPack = linked?.split('/', 1)[0];

  const aside = (body: ReactNode) => (
    <aside aria-label="Skill packs" className="flex w-80 flex-none flex-col overflow-y-auto border-r border-line">
      {tabs}
      {body}
    </aside>
  );
  if (packs.isPending) return aside(<Empty>Reading Skill packs…</Empty>);
  if (packs.isError)
    return aside(
      <Empty>
        Could not read Skill packs: {packs.error.message}{' '}
        <Button className="ml-2 px-2.5 py-1 text-xs" onClick={() => void packs.refetch()}>
          Retry
        </Button>
      </Empty>,
    );
  const items = ascending(packs.data.items, (pack) => pack.name);
  const open = items.find((pack) => pack.id === (linkedPack ?? address.pack)) ?? items[0];
  if (!open) return aside(<Empty>No Skill packs ship with this version.</Empty>);

  return (
    <>
      {aside(
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 px-3 py-3">
          {items.map((pack) => (
            <li key={pack.id}>
              <button
                type="button"
                aria-current={pack.id === open.id ? 'true' : undefined}
                onClick={() => setAddress({ pack: pack.id, skill: null })}
                className={`flex w-full items-center gap-2 px-2.5 py-2 text-[13px] ${item(pack.id === open.id)}`}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">{pack.name}</span>
                  <span className="truncate text-xs text-neutral-700">
                    {pack.skills.length + pack.trigger_skills.length} skills
                  </span>
                </span>
                <PackState pack={pack} />
              </button>
            </li>
          ))}
        </ul>,
      )}
      <PackView
        key={open.id}
        pack={open}
        openSkill={address.skill}
        onOpenSkill={(id) => setAddress({ pack: open.id, skill: id })}
      />
    </>
  );
}

function PackView({
  pack,
  openSkill,
  onOpenSkill,
}: {
  pack: SkillPack;
  /** The id of the skill shown open, or null. */
  openSkill: string | null;
  onOpenSkill: (id: string | null) => void;
}) {
  const install = useInstallPack();
  const [asking, setAsking] = useState(false);
  const triggerSkills = pack.trigger_skills.length;
  const idOf = (name: string) => `${BUILTIN_ID_PREFIX}${pack.id}/${name}`;
  const row = (id: string) => ({ opened: openSkill === id, onToggle: () => onOpenSkill(openSkill === id ? null : id) });

  const skills = ascending<PackSkill & { trigger?: Trigger }>(
    [...pack.skills, ...pack.trigger_skills],
    (skill) => skill.name,
  );

  return (
    <section aria-label={pack.name} className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex w-full flex-col gap-5 px-8 py-6">
        <header className="flex flex-wrap items-start gap-x-6 gap-y-3 rounded-xl border border-line bg-card px-5 py-4">
          <div className="flex min-w-0 flex-1 basis-96 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <h2 className="m-0 min-w-0 truncate text-lg font-semibold">{pack.name}</h2>
              <PackState pack={pack} />
            </div>
            <p className="m-0 text-[13px] text-neutral-700">{pack.description}</p>
            <p className="m-0 text-xs text-neutral-600">
              {pack.skills.length} {pack.skills.length === 1 ? 'skill' : 'skills'} in the / menu
              {triggerSkills > 0 && ` · ${triggerSkills} run by a button, always on`}
            </p>
          </div>
          <div className="flex flex-none items-center gap-2">
            {pack.installed ? (
              <Button
                className="text-accent-700"
                title="Remove this pack's skills from the / menu. Asks first."
                onClick={() => setAsking(true)}
              >
                Uninstall
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={install.isPending}
                title={`Make all ${pack.skills.length} skills available in the / menu`}
                onClick={() => install.mutate(pack.id)}
              >
                {install.isPending && <Spinner />}
                Install
              </Button>
            )}
          </div>
          {install.error && (
            <p role="alert" className="m-0 w-full text-xs text-accent-700">
              {install.error.message}
            </p>
          )}
        </header>
        {asking && (
          <UninstallPackDialog
            packId={pack.id}
            name={pack.name}
            skillCount={pack.skills.length}
            triggerSkillCount={triggerSkills}
            onDone={() => setAsking(false)}
          />
        )}
        <ul
          aria-label={`${pack.name} skills`}
          className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-3 p-0"
        >
          {skills.map((skill) => (
            <SkillCard
              key={skill.name}
              skill={skill}
              tag={skill.trigger && <ButtonTag trigger={skill.trigger} />}
              {...row(idOf(skill.name))}
            />
          ))}
        </ul>
        <p className="m-0 text-xs text-neutral-700">
          {triggerSkills > 0
            ? pack.installed
              ? `Uninstall takes its ${pack.skills.length} skills out of the / menu. The ${triggerSkills} Trigger skills stay.`
              : `Install adds ${pack.skills.length} skills to the / menu. The ${triggerSkills} Trigger skills are always on.`
            : pack.installed
              ? `Uninstall removes all ${pack.skills.length}.`
              : `Install makes all ${pack.skills.length} available in the / menu.`}
        </p>
      </div>
    </section>
  );
}

/** The tag on a Trigger skill: the button that runs it. */
function ButtonTag({ trigger }: { trigger: Trigger }) {
  const label = TRIGGER_LABELS[trigger];
  return (
    <span
      title={`The ${label} button runs this skill. It ships with the console and stays when the pack is uninstalled.`}
      className="inline-flex flex-none items-center rounded-full bg-neutral-200 px-2 py-px text-[10px] whitespace-nowrap text-neutral-700"
    >
      {label} button
    </span>
  );
}

/**
 * One read-only skill of the pack as a card: its name, its button tag and its description. Opened, it takes the whole
 * row and shows its text.
 */
function SkillCard({
  skill,
  tag,
  opened,
  onToggle,
}: {
  skill: PackSkill;
  tag?: ReactNode;
  opened: boolean;
  onToggle: () => void;
}) {
  return (
    <li
      className={`flex flex-col overflow-hidden rounded-xl border bg-card transition-[border-color,box-shadow] ${
        opened ? 'col-span-full border-accent-300 shadow-sm' : 'border-line hover:border-divider hover:shadow-sm'
      }`}
    >
      <button
        type="button"
        aria-expanded={opened}
        title={opened ? 'Close this skill' : "Read this skill's text"}
        onClick={onToggle}
        className="flex w-full flex-1 cursor-pointer flex-col gap-1.5 border-0 bg-transparent px-4 py-3.5 text-left"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-mono text-[13px] font-semibold">{skill.name}</span>
          {tag}
        </span>
        <span className={`text-xs leading-relaxed text-neutral-700 ${opened ? '' : 'line-clamp-3'}`}>
          {skill.description}
        </span>
      </button>
      {opened && (
        <div className="flex flex-col gap-3 border-t border-line px-4 py-3.5">
          <pre className="m-0 max-h-[60vh] overflow-auto rounded-lg border border-line bg-surface px-3.5 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {skill.instructions}
          </pre>
          <p className="m-0 text-xs text-neutral-700">
            Read-only: the console keeps this text and updates it with the console.
          </p>
        </div>
      )}
    </li>
  );
}
