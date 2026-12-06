import {
  BUILTIN_ID_PREFIX,
  type HelperSkill,
  type MigrationNotice,
  SKILL_LIMITS,
  SKILL_TRIGGERS,
  SkillKind,
  type SkillPack,
  SkillSource,
  TRIGGER_LABELS,
  TRIGGER_LIMITS,
  TRIGGERS,
  Trigger,
  type TriggerPatch,
  type TriggerSkill,
  type TriggerView,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { item } from '../components/ui/item';
import { Toggle } from '../components/ui/toggle';
import { useDismissTriggerNotice, usePatchTrigger, useSkillPacks, useSkills, useTriggers } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { returnState } from '../lib/return-to';
import { ascending } from '../lib/sort';
import { KindBadge } from '../skills/kind-badge';
import { inWords, NO_SKILL_LINES, TRIGGER_GROUPS, TRIGGER_TIPS, type TriggerKind, triggerKind } from './labels';
import { SourceTag } from './source-tag';

/** The Dropdown value for a Trigger running its built-in Trigger skill. */
const BUILT_IN = '';

const caption = 'text-xs font-semibold tracking-[0.08em] text-neutral-600 uppercase';
const card = 'flex flex-col gap-3 rounded-xl border border-line bg-card px-4 py-3.5 shadow-sm';
const note = 'm-0 text-xs text-neutral-700';

/** When a change takes hold: at the next job, Round or message. */
const NEXT: Record<TriggerKind, string> = {
  job: 'from the next job; a job already going keeps what it copied',
  round: 'from the next Round; a Round already going keeps what it copied',
  chat: 'from the next reply',
};

/** The Triggers page: each Trigger on the left, and the selected one's Trigger skill, Helper skills and settings. */
export function TriggersView() {
  const list = useTriggers();
  const [address, setAddress] = useAddress('trigger');

  if (list.isPending) return <Empty>Reading Triggers…</Empty>;
  if (list.isError) {
    return (
      <Empty>
        <span role="alert">Could not read Triggers: {list.error.message}</span>
        <Button className="mt-3" onClick={() => void list.refetch()}>
          Retry
        </Button>
      </Empty>
    );
  }
  const selected = TRIGGERS.find((trigger) => trigger === address.trigger) ?? Trigger.Verify;
  const views = list.data.data;
  const view = views.find((row) => row.trigger === selected);
  const label = TRIGGER_LABELS[selected].label;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {list.data.notice && <UpgradeNotice notice={list.data.notice} />}
      <div className="flex min-h-0 min-w-0 flex-1">
        <aside
          aria-label="Triggers"
          className="flex w-80 flex-none flex-col gap-1 overflow-y-auto border-r border-line px-3 py-4"
        >
          {TRIGGER_GROUPS.map((group) => (
            <section key={group.tab} aria-label={group.tab} className="flex flex-col gap-0.5">
              <div className={`mt-2 mb-1 px-2 first:mt-0 ${caption}`}>{group.tab}</div>
              {group.triggers.map((trigger) => {
                const skill = views.find((row) => row.trigger === trigger)?.skill ?? null;
                const yours = skill?.source === SkillSource.Custom;
                return (
                  <button
                    key={trigger}
                    type="button"
                    aria-current={trigger === selected ? 'true' : undefined}
                    title={TRIGGER_TIPS[trigger]}
                    onClick={() => setAddress({ trigger }, { replace: true })}
                    className={`flex items-center gap-2.5 px-3 py-2.5 text-[13px] ${item(trigger === selected)}`}
                  >
                    <span className={`size-2 flex-none rounded-full ${yours ? 'bg-accent' : 'bg-neutral-400'}`} />
                    <b className="min-w-0 flex-1 truncate">{TRIGGER_LABELS[trigger].label}</b>
                    <span
                      className={`max-w-32 truncate text-xs ${yours ? 'font-semibold text-accent-700' : 'text-neutral-700'}`}
                    >
                      {skill === null ? 'No Trigger skill' : yours ? skill.name : 'Built-in'}
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
        </aside>
        <section aria-label={label} className="min-w-0 flex-1 overflow-y-auto">
          {view ? (
            <TriggerPanel key={selected} view={view} />
          ) : (
            <Empty>Could not read {label}: the daemon sent no settings for it.</Empty>
          )}
        </section>
      </div>
    </div>
  );
}

/** The selected Trigger: what the agent does, its Trigger skill, its Helper skills and its settings. */
function TriggerPanel({ view }: { view: TriggerView }) {
  const patch = usePatchTrigger();
  const { trigger } = view;
  const label = TRIGGER_LABELS[trigger].label;
  const kind = triggerKind(trigger);
  const save = (body: TriggerPatch) => patch.mutate({ trigger, patch: body });

  return (
    <div className="flex w-full max-w-215 flex-col gap-5 px-10 py-7">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 font-heading text-xl">{label}</h2>
          <p className="m-0 mt-1 text-[13px] text-neutral-700">{TRIGGER_TIPS[trigger]}</p>
        </div>
        {patch.isPending && <Spinner />}
        <span className="rounded-full bg-neutral-200 px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.04em]">
          {kind.toUpperCase()}
        </span>
      </div>
      {patch.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Not saved: {patch.error.message}
        </p>
      )}
      {view.skill ? (
        <SkillCard
          trigger={trigger}
          skill={view.skill}
          pending={patch.isPending}
          onPick={(id) => save({ skill_id: id })}
        />
      ) : (
        <section aria-label="Trigger skill" className={card}>
          <div className={caption}>Trigger skill</div>
          <b className="text-[15px]">Runs no Trigger skill</b>
          <p className={note}>{NO_SKILL_LINES[trigger]}</p>
        </section>
      )}
      {trigger !== Trigger.SessionMessage && (
        <HelpersCard
          helpers={view.helpers}
          pending={patch.isPending}
          onSave={(ids) => save({ helper_ids: ids })}
        />
      )}
      {(trigger === Trigger.Verify || trigger === Trigger.Fix) && (
        <SettingsCard view={view} pending={patch.isPending} onSave={save} />
      )}
      {trigger !== Trigger.SessionMessage && (
        <p className={note}>Each change saves at once and applies {NEXT[kind]}.</p>
      )}
    </div>
  );
}

/** The Ops Console pack, which Discover shows the Trigger skills under, and the built-in Trigger skill it shows. */
function builtinOf(packs: SkillPack[] | undefined, trigger: Trigger) {
  for (const pack of packs ?? []) {
    const skill = pack.trigger_skills.find((candidate) => candidate.trigger === trigger);
    if (skill) return { packId: pack.id, name: skill.name, description: skill.description };
  }
  return undefined;
}

/** Where a skill reads on the Skills page: Yours for a Custom Skill, its pack in Discover for a Built-in one. */
const skillPage = (id: string) => `/skills?skill=${encodeURIComponent(id)}`;

function SkillCard({
  trigger,
  skill,
  pending,
  onPick,
}: {
  trigger: Trigger;
  skill: TriggerSkill;
  pending: boolean;
  onPick: (id: string | null) => void;
}) {
  const skills = useSkills();
  const packs = useSkillPacks();
  const here = useLocation();
  const label = TRIGGER_LABELS[trigger].label;
  const customs = ascending(
    (skills.data?.items ?? []).filter((candidate) => candidate.kind === SkillKind.Custom),
    (candidate) => candidate.name,
  );
  const builtin = builtinOf(packs.data?.items, trigger);
  const current = skill.id ?? BUILT_IN;
  const options: DropdownOption<string>[] = [
    {
      value: BUILT_IN,
      label: builtin?.name ?? 'Built-in Trigger skill',
      description: 'Ops Console · read only, kept up to date by the console',
    },
    ...customs.map((custom) => ({ value: custom.id, label: custom.name, description: custom.description })),
  ];
  const link =
    skill.id !== null
      ? skillPage(skill.id)
      : builtin
        ? skillPage(`${BUILTIN_ID_PREFIX}${builtin.packId}/${skill.name}`)
        : '/skills';
  const tooLong = customs.find(
    (custom) => custom.id === skill.id && custom.instructions.length > SKILL_LIMITS.instructions,
  );

  return (
    <section aria-label="Trigger skill" className={card}>
      <div className={caption}>Trigger skill</div>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs text-neutral-700">{label} runs</span>
          <span className="flex items-center gap-2">
            <b className="truncate font-mono text-[15px]">{skill.name}</b>
            <SourceTag source={skill.source} />
          </span>
          <span className="line-clamp-2 text-xs text-neutral-700">{skill.description}</span>
        </div>
        <Dropdown
          label={`Trigger skill for ${label}`}
          value={current}
          options={options}
          disabled={pending}
          searchable={options.length > 8}
          onChange={(id) => id !== current && onPick(id === BUILT_IN ? null : id)}
          className="w-56 flex-none"
          listClassName="w-80"
          heading={`${label} runs`}
        />
      </div>
      <Link
        to={link}
        state={returnState(`${here.pathname}${here.search}`, 'Triggers')}
        className="self-start text-[13px] font-semibold"
      >
        Open {skill.name} on the Skills page →
      </Link>
      {tooLong && (
        <p role="note" className="m-0 rounded-lg border border-warn/50 px-3 py-2 text-xs text-neutral-800">
          {tooLong.name} is {tooLong.instructions.length.toLocaleString()} characters, over the{' '}
          {SKILL_LIMITS.instructions.toLocaleString()} a Custom Skill holds. It runs whole as it is; shorten it on its
          page before you next save it.
        </p>
      )}
      {skills.data && customs.length === 0 && (
        <p className={note}>
          To run your own method here, write a Custom Skill on the Skills page, then pick it in the list above.
        </p>
      )}
      {skills.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Could not read your Custom Skills: {skills.error.message}
        </p>
      )}
    </section>
  );
}

/** The pack of a Built-in skill's id, `builtin:<pack id>/<skill name>`; null for a Custom Skill. */
const packOfId = (id: string) => (id.startsWith(BUILTIN_ID_PREFIX) ? (id.slice(BUILTIN_ID_PREFIX.length).split('/')[0] ?? null) : null);

const kindOf = (helper: HelperSkill) => (helper.source === SkillSource.Builtin ? SkillKind.Builtin : SkillKind.Custom);

function HelpersCard({
  helpers,
  pending,
  onSave,
}: {
  helpers: HelperSkill[];
  pending: boolean;
  onSave: (ids: string[]) => void;
}) {
  const skills = useSkills();
  const here = useLocation();
  const [listing, setListing] = useState(false);
  const ids = helpers.map((helper) => helper.id);
  const free = ascending(
    (skills.data?.items ?? []).filter((skill) => !ids.includes(skill.id)),
    (skill) => skill.name,
  );
  const full = ids.length >= TRIGGER_LIMITS.helpers;

  return (
    <section aria-label="Helper skills" className={card}>
      <div className="flex items-center gap-2">
        <span className={caption}>Helper skills</span>
        <span className="ml-auto font-mono text-xs text-neutral-700">
          {ids.length} / {TRIGGER_LIMITS.helpers}
        </span>
      </div>
      <p className={note}>
        Skills the agent may load besides its Trigger skill. It sees each one's name and description, and loads the text
        when the work needs it.
      </p>
      {helpers.length === 0 ? (
        <p className={note}>None.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {helpers.map((helper) => (
            <li
              key={helper.id}
              aria-label={helper.name}
              className="flex items-center gap-2 rounded-lg border border-line bg-card px-3 py-2"
            >
              <Link
                to={skillPage(helper.id)}
                state={returnState(`${here.pathname}${here.search}`, 'Triggers')}
                title="Open this skill on the Skills page"
                className="font-mono text-[13px] font-semibold"
              >
                {helper.name}
              </Link>
              <KindBadge kind={kindOf(helper)} name={helper.name} pack={packOfId(helper.id)} />
              <Button
                icon
                aria-label={`Remove ${helper.name}`}
                title="Take this Helper skill off the Trigger. The skill itself stays."
                disabled={pending}
                className="ml-auto size-7.5! text-base"
                onClick={() => onSave(ids.filter((id) => id !== helper.id))}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      )}
      {skills.data && skills.data.items.length === 0 ? (
        <p className={note}>No skills to add yet. Write a Custom Skill on the Skills page, or install a Skill pack.</p>
      ) : free.length > 0 ? (
        <>
          <Button
            className="self-start px-2.5 py-1 text-xs"
            disabled={full || pending}
            title={full ? `A Trigger holds ${TRIGGER_LIMITS.helpers} Helper skills at most. Remove one first.` : undefined}
            aria-expanded={listing}
            onClick={() => setListing(!listing)}
          >
            {listing ? 'Hide list' : '+ Add a Helper skill'}
          </Button>
          {listing && !full && (
            <ul aria-label="Skills to add" className="m-0 flex list-none flex-col gap-1.5 p-0">
              {free.map((skill) => (
                <li key={skill.id}>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      onSave([...ids, skill.id]);
                      setListing(false);
                    }}
                    className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border border-line bg-card px-3 py-2 text-left hover:border-accent-300 disabled:cursor-not-allowed"
                  >
                    <span className="flex items-center gap-1.5">
                      <b className="font-mono text-[13px]">{skill.name}</b>
                      <KindBadge kind={skill.kind} name={skill.name} pack={skill.pack} />
                    </span>
                    <span className="text-xs text-neutral-700">{skill.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      {skills.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Could not read Skills: {skills.error.message}
        </p>
      )}
    </section>
  );
}

function SettingsCard({
  view,
  pending,
  onSave,
}: {
  view: TriggerView;
  pending: boolean;
  onSave: (patch: TriggerPatch) => void;
}) {
  const [branches, setBranches] = useState(view.branches);
  const label = TRIGGER_LABELS[view.trigger].label;
  const commit = () => {
    if (branches.trim() !== view.branches) onSave({ branches });
  };
  return (
    <section aria-label="Settings" className={card}>
      <div className={caption}>Settings</div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="trigger-branch" className="text-xs font-semibold text-neutral-700">
          Branch
        </label>
        <input
          id="trigger-branch"
          value={branches}
          maxLength={TRIGGER_LIMITS.branches}
          placeholder="production, master, main"
          onChange={(event) => setBranches(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          className="w-full rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-[13px] text-text outline-none focus:border-accent-400"
        />
        <p className={note}>
          Where {label} reads the code: the first of these origin has, fetched first. Blank: the Repo's default branch.
          Saves when you leave the field.
        </p>
      </div>
      {view.trigger === Trigger.Fix && (
        <div className="flex items-start gap-3">
          <Toggle
            label="Jira ticket"
            checked={view.jira_ticket}
            disabled={pending}
            onChange={(checked) => onSave({ jira_ticket: checked })}
          />
          <div className="flex flex-col gap-0.5">
            <b className="text-[13px]">Jira ticket</b>
            <p className={note}>
              Fix makes a Jira ticket first, when Jira is connected, and names the branch after it. Off: the branch is
              fix/&lt;name&gt;.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

/** What became of each Playbook at the upgrade, until the operator dismisses it. */
function UpgradeNotice({ notice }: { notice: MigrationNotice }) {
  const dismiss = useDismissTriggerNotice();
  const skills = useSkills();
  const idOf = (name: string) =>
    skills.data?.items.find((skill) => skill.kind === SkillKind.Custom && skill.name === name)?.id;
  return (
    <section
      aria-label="Playbooks became Custom Skills"
      className="mx-6 mt-4 flex flex-none flex-col gap-2 rounded-xl border border-accent-200 bg-accent-100/50 px-4 py-3 text-[13px]"
    >
      <div className="flex items-center gap-2">
        <b className="min-w-0 flex-1">Your Playbooks are now Custom Skills</b>
        <Button
          className="px-2.5 py-1 text-xs"
          disabled={dismiss.isPending}
          title="Hide this notice for good"
          onClick={() => dismiss.mutate()}
        >
          Dismiss
        </Button>
      </div>
      <p className={note}>
        Each Trigger now runs one skill. Each Playbook you made became a Custom Skill holding its rules and steps, and
        a Trigger that ran it runs that Skill now.
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {notice.map((row) => {
          const id = idOf(row.skill);
          const name: ReactNode = <span className="font-mono font-semibold">{row.skill}</span>;
          return (
            <li key={row.skill}>
              {row.playbook} became {id ? <Link to={skillPage(id)}>{name}</Link> : name}. {becameWords(row)}
            </li>
          );
        })}
      </ul>
      {dismiss.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {dismiss.error.message}
        </p>
      )}
    </section>
  );
}

/** Which Triggers run the Skill now, and how to call one that ran on a chat. */
function becameWords(row: MigrationNotice[number]): string {
  const runs = row.triggers.filter((trigger) => SKILL_TRIGGERS.includes(trigger));
  const chats = row.triggers.filter((trigger) => !SKILL_TRIGGERS.includes(trigger));
  const names = (triggers: Trigger[]) => inWords(triggers.map((trigger) => TRIGGER_LABELS[trigger].label));
  const words = [
    runs.length > 0 ? `${names(runs)} ${runs.length === 1 ? 'runs' : 'run'} it.` : '',
    chats.length > 0 ? `It ran on ${names(chats)}: call it with $${row.skill} when you want it.` : '',
  ].filter(Boolean);
  return words.length > 0 ? words.join(' ') : 'It ran on no Trigger.';
}

/**
 * An old Playbooks address. `?playbook=<id>` of a Playbook the upgrade made into a Custom Skill opens that Skill; any
 * other opens the Triggers page.
 */
export function PlaybookAddress() {
  const [params] = useSearchParams();
  const playbook = params.get('playbook');
  const skills = useSkills();
  if (playbook !== null && skills.isPending) return <Empty>Reading Skills…</Empty>;
  const became = playbook === null ? undefined : skills.data?.items.find((skill) => skill.playbook_id === playbook);
  if (became) return <Navigate to={skillPage(became.id)} replace />;
  const trigger = params.get('trigger');
  return <Navigate to={trigger ? `/triggers?${new URLSearchParams({ trigger })}` : '/triggers'} replace />;
}
