import {
  AccessMode,
  AGENT_NAME,
  type Agent,
  aboveCeiling,
  agentDeniedBy,
  agentOf,
  arrangeModels,
  Effort,
  type Harness,
  InteractionMode,
  MODEL_PICKER_JUMP_COMMANDS,
  type Model,
  type ModelCapabilities,
  type ModelOptions,
  NO_MODEL_PREFERENCES,
  PLAN_MODE_UNAVAILABLE,
  type Session,
  SessionState,
} from '@ops-console/shared';
import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react';
import { ACCESS_MODES, AGENTS, EFFORTS, MODELS, type ModelOption, useModelOptions } from '../agents/options';
import { useAppearance } from '../appearance/settings';
import { AGENT_BRAND } from '../components/ui/brand-icon';
import { BRANDS, type Brand } from '../components/ui/brands';
import { LockIcon, PencilIcon, ShieldOffIcon, SparkleIcon } from '../components/ui/icons';
import { item } from '../components/ui/item';
import { MODEL_PICKER_ATTR, useCommand, useShortcutLabel } from '../keybindings/commands';
import { modelFullName, modelShortName } from '../lib/model-names';
import {
  useAccessCeiling,
  useAccessLimits,
  useAgentSettings,
  usePatchSettings,
  usePolicy,
  useUpdateSession,
} from '../lib/queries';
import { toggleModel } from './model-selection';

/** Several picked models on the pill: two by name, the rest counted (t3code). */
const severalLabel = (names: string[]) =>
  names.length > 2 ? `${names.slice(0, 2).join(', ')}, ${names.length - 2} more` : names.join(', ');

/** Access modes in order of trust: what each one's button shows. */
const MODE_ICON: Record<AccessMode, () => ReactElement> = {
  [AccessMode.Supervised]: LockIcon,
  [AccessMode.AcceptEdits]: PencilIcon,
  [AccessMode.Auto]: SparkleIcon,
  [AccessMode.Full]: ShieldOffIcon,
};

/** A model the pickers do not offer now, as the console knows it: its efforts from its agent's own list. */
const fallbackOf = (id: string): { efforts: readonly Effort[] } =>
  MODELS.find((one) => one.value === id) ?? { efforts: Object.values(Effort) };

/** The mark of the agent a model runs on. */
function AgentMark({ agent }: { agent: Agent }) {
  const brand: Brand = BRANDS[AGENT_BRAND[agent]];
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill={brand.hex} aria-hidden className="flex-none">
      <path d={brand.path} fillRule={brand.evenodd ? 'evenodd' : undefined} />
    </svg>
  );
}

/** Arrow keys move the focus between a group's buttons; the first one's Up goes to `before`. */
function walk(
  event: KeyboardEvent<HTMLElement>,
  group: HTMLElement | null,
  before?: HTMLElement | null,
  selector = 'button:not(:disabled)',
) {
  const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key) || !group) return;
  const buttons = [...group.querySelectorAll<HTMLElement>(selector)];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
  if (event.key === 'ArrowUp' && at === 0 && before) return before.focus();
  const to =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (at + (forward ? 1 : -1) + buttons.length) % buttons.length;
  buttons[to]?.focus();
}

/** The Model options the composer offers, in the order its switches show, each with what it does. */
const MODEL_OPTION_SWITCHES: { key: keyof ModelOptions; label: string; tip: string }[] = [
  { key: 'fast', label: 'Fast', tip: 'Fast mode: quicker answers at a higher price per token.' },
  { key: 'thinking', label: 'Thinking', tip: 'Extended thinking before answering. Off answers at once.' },
  { key: 'context_1m', label: '1M context', tip: 'The 1M-token context window, for a large conversation.' },
  { key: 'ultracode', label: 'Ultracode', tip: 'Ultracode: Claude Code orchestrates dynamic workflows for the task.' },
];

/** Switches for the Model options the Session's model takes; none shows for a model that takes none. */
function ModelOptionSwitches({
  options,
  capabilities,
  onChange,
}: {
  options: ModelOptions;
  capabilities: ModelCapabilities;
  onChange: (patch: Partial<ModelOptions>) => void;
}) {
  const offered = MODEL_OPTION_SWITCHES.filter((one) => capabilities[one.key]);
  if (offered.length === 0) return null;
  return (
    <fieldset aria-label="Model options" className="m-0 flex flex-wrap items-center gap-1 border-0 p-0 px-1">
      {offered.map((one) => {
        const on = options[one.key];
        return (
          <button
            key={one.key}
            type="button"
            role="switch"
            aria-checked={on}
            title={`${one.tip} Applies from the Session's next run.`}
            onClick={() => onChange({ [one.key]: !on })}
            className={`cursor-pointer rounded-lg border-0 px-2.5 py-1 text-xs transition-colors ${
              on
                ? 'bg-accent-100 font-semibold text-accent-700 hover:bg-accent-200'
                : 'bg-neutral-200 text-text hover:bg-neutral-300'
            }`}
          >
            {one.label}
          </button>
        );
      })}
    </fieldset>
  );
}

const DefaultTag = () => (
  <span className="rounded-full bg-neutral-200 px-1.5 text-xs whitespace-nowrap text-neutral-700">default</span>
);

/**
 * The composer's one settings pill, `Sonnet 5.5 High`, and the popover it opens: a rail of the agents that can run
 * Sessions and have a signed-in account (a model of another agent moves the Session there from its next run), the chosen agent's
 * models with a search, the efforts the Session's model takes as Reasoning, and in the footer the Plan switch beside the
 * Access mode chip. Plan is off, with the reason, on an agent with no plan mode. A change applies from the Session's next run. The popover
 * sits over the composer box, the nearest positioned ancestor, so it never runs wider than the Session column.
 */
/**
 * Runs on: the agent program the Session's runs go through, among those that can carry its agent through the Console
 * relay. Staying keeps the conversation whole; moving between programs hands it over (relay-shared-accounts).
 */
function RunsOn({ session, onPick }: { session: Session; onPick: (harness: Harness) => void }) {
  const group = useRef<HTMLDivElement>(null);
  const busy = session.state !== SessionState.Idle && session.state !== SessionState.Failed;
  const tip = busy
    ? 'Applies after this run.'
    : 'Moving between programs hands the conversation over; staying keeps it whole.';
  if (session.harnesses.length < 2) {
    return (
      <div className="flex items-center justify-between gap-2 px-1 text-xs" title={tip}>
        <span className="font-semibold text-neutral-700">Runs on</span>
        <span className="text-text">{AGENT_NAME[session.harness]}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2 px-1">
      <span className="text-xs font-semibold text-neutral-700">Runs on</span>
      <div
        ref={group}
        role="radiogroup"
        aria-label="Runs on"
        title={tip}
        onKeyDown={(event) => walk(event, group.current)}
        className="flex gap-0.5 rounded-lg bg-neutral-200 p-0.5"
      >
        {session.harnesses.map((one) => {
          const selected = one === session.harness;
          return (
            // biome-ignore lint/a11y/useSemanticElements: the radio is a styled button, as the segmented rows are
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              onClick={() => {
                if (!selected) onPick(one);
              }}
              className={`cursor-pointer rounded-md border-0 px-2 py-1 text-xs outline-none transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 ${
                selected ? 'bg-card text-text shadow-sm' : 'bg-transparent text-neutral-700 hover:text-text'
              }`}
            >
              {AGENT_NAME[one]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ComposerSettings({
  session,
  several,
}: {
  session: Session;
  /**
   * The models a new Repo Session's first message goes to when Shift picked more than one (t3code's multiple-model
   * send); left out where one model is all a message can go to.
   */
  several?: { selected: string[] | null; onChange: (next: string[] | null) => void };
}) {
  const update = useUpdateSession(session.id);
  const settings = useAgentSettings().data?.data;
  const defaults = settings?.session_defaults;
  const preferences = settings?.model_preferences ?? NO_MODEL_PREFERENCES;
  const patchSettings = usePatchSettings();
  const ceiling = useAccessCeiling().data;
  const policy = usePolicy().data;
  // Star: a favourite lists first in every picker (t3code's model favourites).
  const toggleFavorite = (id: string) => {
    const favorites = preferences.favorites.includes(id)
      ? preferences.favorites.filter((one) => one !== id)
      : [...preferences.favorites, id];
    patchSettings.mutate({ model_preferences: { ...preferences, favorites } });
  };
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [accessOpen, setAccessOpen] = useState(false);
  const limits = useAccessLimits(session.id, accessOpen).data ?? [];
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const models = useRef<HTMLDivElement>(null);
  const reasoning = useRef<HTMLDivElement>(null);
  const modes = useRef<HTMLDivElement>(null);

  // Only agents with a driver; any of them carries the Session on (docs/specs/cross-agent-sessions.md).
  const offered = useModelOptions(null, false);
  const current = session.agent ?? agentOf(session.model);
  const agents = AGENTS.filter((one) => one === current || offered.some((model) => model.agent === one));
  const [agent, setAgent] = useState<Agent>(current);
  const shown = agents.includes(agent) ? agent : current;
  const rail = useRef<HTMLDivElement>(null);
  const named = offered.map((one) => ({ id: one.value, name: one.label }));
  const model = offered.find((one) => one.value === session.model);
  // The efforts the Session's model takes: Claude's whole list, a GPT model's own.
  const efforts = EFFORTS.filter((one) => (model ?? fallbackOf(session.model)).efforts.includes(one.value));
  const effort = EFFORTS.find((one) => one.value === session.effort);
  const effortDisplay = useAppearance((state) => state.settings.effortDisplay);
  const mode = ACCESS_MODES.find((one) => one.value === session.access_mode);
  const needle = query.trim().toLowerCase();
  const mine = arrangeModels(
    offered.filter((one) => one.agent === shown && !one.disabled),
    preferences,
    session.model,
  );
  const matching = needle ? mine.filter((one) => one.label.toLowerCase().includes(needle)) : mine;
  const ModeIcon = MODE_ICON[session.access_mode];
  const planning = session.interaction_mode === InteractionMode.Plan;
  const noPlan = session.supports.plan
    ? null
    : (PLAN_MODE_UNAVAILABLE[current] ??
      `${AGENT_NAME[current]} runs on ${AGENT_NAME[session.harness]} through the Console relay, which offers no plan mode for it.`);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // The part of the open popover a shortcut asked for: the search, the Reasoning row or the Access row.
  const [focusOn, setFocusOn] = useState<'search' | 'reasoning' | 'access' | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a shortcut asks, once the popover is drawn
  useEffect(() => {
    if (!open || focusOn === null) return;
    const group = focusOn === 'reasoning' ? reasoning.current : focusOn === 'access' ? modes.current : null;
    if (group) (group.querySelector<HTMLElement>('[aria-checked="true"]') ?? group.querySelector('button'))?.focus();
    else search.current?.focus();
    setFocusOn(null);
  }, [open, focusOn, accessOpen]);
  const openAt = (part: 'search' | 'reasoning' | 'access') => {
    setQuery('');
    if (part === 'access') setAccessOpen(true);
    setOpen(true);
    setFocusOn(part);
  };
  const pickerKey = useShortcutLabel('modelPicker.toggle');
  useCommand('modelPicker.toggle', () => {
    if (open) {
      setOpen(false);
      trigger.current?.focus();
    } else openAt('search');
  });
  useCommand('composer.effort', () => openAt('reasoning'));
  useCommand('composer.mode', () => openAt('access'));
  // A step along the model's efforts, without opening the picker (t3code `composer.increaseEffort`).
  const stepEffort = (step: 1 | -1) => {
    const at = efforts.findIndex((one) => one.value === session.effort);
    const next = efforts[at + step];
    if (at < 0 || !next) return;
    update.mutate({ effort: next.value });
  };
  useCommand('composer.increaseEffort', () => stepEffort(1));
  useCommand('composer.decreaseEffort', () => stepEffort(-1));
  const stepAgent = (step: 1 | -1) => {
    if (!open || agents.length < 2) return false;
    const at = agents.indexOf(shown);
    setAgent(agents[(at + step + agents.length) % agents.length] ?? shown);
    setQuery('');
  };
  useCommand('modelPicker.previousProvider', open ? () => stepAgent(-1) : null);
  useCommand('modelPicker.nextProvider', open ? () => stepAgent(1) : null);

  const firstPickable = matching[0];
  // A model that does not take the Session's effort moves it to High, or the model's nearest.
  const pickModel = (picked: ModelOption) => {
    several?.onChange(null);
    if (picked.value === session.model) return;
    const keeps = picked.efforts.includes(session.effort);
    const next = keeps ? session.effort : picked.efforts.includes(Effort.High) ? Effort.High : picked.efforts.at(-1);
    update.mutate({ model: picked.value as Model, ...(keeps || next === undefined ? {} : { effort: next }) });
  };
  // mod+1 to mod+9 while the picker is open pick the models it lists, in order.
  for (const [index, command] of MODEL_PICKER_JUMP_COMMANDS.entries()) {
    // biome-ignore lint/correctness/useHookAtTopLevel: a fixed list of nine, called in the same order every render
    useCommand(command, open && matching[index] ? () => matching[index] && pickModel(matching[index]) : null);
  }
  // Typing from anywhere in the list goes to the search box.
  const typeToSearch = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey)
      search.current?.focus();
  };

  return (
    <>
      {open && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-50 cursor-default"
          onClick={() => setOpen(false)}
        />
      )}
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Model, effort and access"
        title={`${modelFullName(session.model, named)}, ${effort?.label ?? session.effort} effort. Access: ${mode?.label ?? session.access_mode}.${planning ? ' Plan mode.' : ''} A change applies from the Session's next run.${pickerKey ? ` (${pickerKey})` : ''}`}
        onClick={() => {
          setQuery('');
          setOpen((now) => !now);
        }}
        className={`flex h-9 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm text-text transition-colors hover:bg-neutral-200 ${
          open ? 'border-divider bg-neutral-200' : 'border-transparent bg-transparent'
        }`}
      >
        <AgentMark agent={session.agent ?? agentOf(session.model)} />
        <span className="min-w-0 truncate">
          {several?.selected
            ? severalLabel(several.selected.map((id) => modelShortName(id, named)))
            : effortDisplay === 'bars' && efforts.length > 1
              ? modelShortName(session.model, named)
              : `${modelShortName(session.model, named)} ${effort?.label ?? session.effort}`}
        </span>
        {!several?.selected && effortDisplay === 'bars' && efforts.length > 1 && (
          <EffortBars
            level={efforts.findIndex((one) => one.value === session.effort) + 1}
            steps={efforts.length}
            label={`${effort?.label ?? session.effort} effort`}
          />
        )}
        {planning && (
          <span className="flex-none rounded-full bg-accent-100 px-1.5 text-xs font-semibold text-accent-700">
            Plan
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          {...{ [MODEL_PICKER_ATTR]: true }}
          aria-label="Model, effort and access"
          className="@container absolute right-0 bottom-[calc(100%+6px)] z-51 flex max-h-[min(30rem,70vh)] w-[min(40rem,100%)] max-w-[calc(100vw-1rem)] min-w-72 flex-col overflow-hidden rounded-xl border border-line bg-popover shadow-lg"
        >
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {agents.length > 1 && (
              <div
                ref={rail}
                role="tablist"
                aria-label="Agent"
                aria-orientation="vertical"
                onKeyDown={(event) => walk(event, rail.current)}
                className="flex w-11 flex-none flex-col gap-0.5 overflow-y-auto border-r border-line bg-surface/40 p-1 @[30rem]:w-36 @[30rem]:p-1.5"
              >
                {agents.map((one) => {
                  const on = one === shown;
                  const denied = agentDeniedBy(policy, one);
                  return (
                    <button
                      key={one}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      aria-label={AGENT_NAME[one]}
                      title={denied ?? AGENT_NAME[one]}
                      tabIndex={on ? 0 : -1}
                      onClick={() => {
                        setAgent(one);
                        setQuery('');
                      }}
                      className={`flex w-full items-center justify-center gap-2 px-2 py-1.5 @[30rem]:justify-start text-[13px] outline-none focus-visible:bg-neutral-200 ${item(on)} ${on ? 'font-semibold' : ''} ${denied ? 'opacity-50' : ''}`}
                    >
                      <AgentMark agent={one} />
                      <span className="hidden min-w-0 flex-1 truncate @[30rem]:inline">{AGENT_NAME[one]}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
              <input
                ref={search}
                type="search"
                aria-label="Search models"
                placeholder="Search models..."
                value={query}
                // biome-ignore lint/a11y/noAutofocus: the popover opens to be searched
                autoFocus
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    models.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
                  } else if (event.key === 'Enter' && firstPickable) {
                    event.preventDefault();
                    pickModel(firstPickable);
                  }
                }}
                className="block w-full rounded-md border border-divider bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400"
              />
              {several && (
                <p className="m-0 px-1 text-xs text-neutral-700">
                  Shift-click to send the first message to several models, each in a Session and worktree of its own.
                </p>
              )}
              <div
                ref={models}
                role="listbox"
                aria-label="Model"
                aria-multiselectable={several ? true : undefined}
                tabIndex={-1}
                onKeyDown={(event) => {
                  walk(event, models.current, search.current, '[role="option"]');
                  typeToSearch(event);
                }}
                className="flex flex-col gap-0.5"
              >
                {matching.length === 0 && (
                  <p className="m-0 px-2.5 py-2 text-xs text-neutral-700">
                    {agentDeniedBy(policy, shown) ?? 'No match'}
                  </p>
                )}
                {matching.map((one) => {
                  const selected = several?.selected
                    ? several.selected.includes(one.value)
                    : one.value === session.model;
                  const favorite = preferences.favorites.includes(one.value);
                  return (
                    <div key={one.value} className="group flex items-center gap-0.5">
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        title={one.description}
                        onClick={(event) => {
                          if (!several || !event.shiftKey) return pickModel(one);
                          const { selection, single } = toggleModel(several.selected, session.model, one.value);
                          several.onChange(selection);
                          const kept = single === null ? undefined : offered.find((other) => other.value === single);
                          if (kept && kept.value !== session.model) pickModel(kept);
                        }}
                        className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-[13px] outline-none focus-visible:bg-neutral-200 ${item(selected)} ${selected ? 'focus-visible:bg-accent-200' : ''}`}
                      >
                        <span className={`min-w-0 flex-1 truncate ${selected ? 'font-semibold' : ''}`}>
                          {modelShortName(one.value, named)}
                        </span>
                        {one.tag && (
                          <span className="rounded-full bg-neutral-200 px-1.5 text-xs whitespace-nowrap text-neutral-700">
                            {one.tag}
                          </span>
                        )}
                        {one.value === defaults?.model && <DefaultTag />}
                        <span aria-hidden className={`w-3 flex-none text-xs ${selected ? 'text-accent' : 'invisible'}`}>
                          ✓
                        </span>
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-pressed={favorite}
                        aria-label={`${favorite ? 'Unstar' : 'Star'} ${one.label}`}
                        title={favorite ? 'Starred: lists first. Click to unstar.' : 'Star: list this model first'}
                        onClick={() => toggleFavorite(one.value)}
                        className={`flex-none cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-1 text-xs hover:bg-neutral-200 ${
                          favorite
                            ? 'text-accent'
                            : 'text-neutral-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                        }`}
                      >
                        {favorite ? '★' : '☆'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex w-32 flex-none flex-col gap-1 overflow-y-auto border-l border-line p-2 @[30rem]:w-40">
              <div className="flex items-baseline justify-between gap-2 px-2.5 py-1.5 text-[13px]">
                <span className="font-semibold text-neutral-700">Reasoning</span>
              </div>
              <div
                ref={reasoning}
                role="radiogroup"
                aria-label="Reasoning"
                onKeyDown={(event) => walk(event, reasoning.current)}
                className="flex flex-col gap-0.5"
              >
                {efforts.map((one) => {
                  const selected = one.value === session.effort;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: the radio is a styled button, as the segmented rows are
                    <button
                      key={one.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      title={one.description}
                      onClick={() => {
                        if (!selected) update.mutate({ effort: one.value });
                      }}
                      className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-[13px] outline-none focus-visible:bg-neutral-200 ${item(selected)} ${selected ? 'font-semibold focus-visible:bg-accent-200' : ''}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{one.label}</span>
                      {one.value === defaults?.effort && <DefaultTag />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="flex flex-none flex-col gap-2 border-t border-line p-2">
            <RunsOn session={session} onPick={(harness) => update.mutate({ harness })} />
            {model && (
              <ModelOptionSwitches
                options={session.model_options}
                capabilities={model.capabilities}
                onChange={(patch) => update.mutate({ model_options: patch })}
              />
            )}
            {accessOpen && (
              <div id={`access-${session.id}`} className="flex flex-col gap-1.5 px-1 pt-0.5 pb-1">
                <div className="text-xs font-semibold text-neutral-700">Access</div>
                <div
                  ref={modes}
                  role="radiogroup"
                  aria-label="Access"
                  onKeyDown={(event) => walk(event, modes.current)}
                  className="grid grid-cols-4 gap-0.5 rounded-lg bg-neutral-200 p-0.5"
                >
                  {ACCESS_MODES.map((one) => {
                    const Icon = MODE_ICON[one.value];
                    const selected = one.value === session.access_mode;
                    // Above the Managed policy's Access ceiling: shown, not pickable.
                    const capped =
                      !selected && ceiling?.max_access_mode != null && aboveCeiling(one.value, ceiling.max_access_mode);
                    // Turned off in the agent's own settings, as Claude's `disableBypassPermissionsMode` does.
                    const limit = selected ? undefined : limits.find((other) => other.mode === one.value);
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: the radio is a styled button, as the segmented rows are
                      <button
                        key={one.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={one.label}
                        title={
                          capped
                            ? `${one.label}: ${ceiling?.message ?? ''}`
                            : limit
                              ? `${one.label}: ${limit.reason}`
                              : one.label
                        }
                        disabled={capped || limit !== undefined}
                        onClick={() => {
                          if (!selected) update.mutate({ access_mode: one.value });
                        }}
                        className={`flex cursor-pointer items-center justify-center rounded-md border-0 py-1.5 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 ${
                          selected ? 'bg-card text-text shadow-sm' : 'bg-transparent text-neutral-700 hover:text-text'
                        }`}
                      >
                        <Icon />
                      </button>
                    );
                  })}
                </div>
                <div className="text-[13px] font-semibold text-text">{mode?.label}</div>
                <p className="m-0 text-xs text-neutral-700">{mode?.description}</p>
                {ceiling?.message && <p className="m-0 text-xs text-neutral-700">{ceiling.message}</p>}
                {limits.map((one) => (
                  <p key={one.mode} className="m-0 text-xs text-neutral-700">
                    {one.reason}
                  </p>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={planning && noPlan === null}
                disabled={noPlan !== null}
                title={
                  noPlan ??
                  (planning
                    ? 'Plan mode: the agent reads and proposes a plan for you to approve, and changes nothing. Click to work as usual.'
                    : 'Plan mode: the agent reads and proposes a plan for you to approve, and changes nothing.')
                }
                onClick={() =>
                  update.mutate({ interaction_mode: planning ? InteractionMode.Default : InteractionMode.Plan })
                }
                className={`flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 px-2.5 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  planning && noPlan === null
                    ? 'bg-accent-100 font-semibold text-accent-700 hover:bg-accent-200'
                    : 'bg-neutral-200 text-text hover:bg-neutral-300'
                }`}
              >
                Plan
                {noPlan !== null && <span className="sr-only">: {noPlan}</span>}
              </button>
              <button
                type="button"
                aria-expanded={accessOpen}
                aria-controls={`access-${session.id}`}
                title="Access mode: what the agent may do without asking you. Full access asks about nothing."
                onClick={() => setAccessOpen((now) => !now)}
                className="flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-neutral-200 px-2.5 py-1.5 text-xs text-text transition-colors hover:bg-neutral-300"
              >
                <ModeIcon />
                <span className="sr-only">Access: </span>
                <span className="min-w-0 truncate">{mode?.label}</span>
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 10 10"
                  aria-hidden
                  className={`flex-none text-neutral-600 transition-transform ${accessOpen ? '' : 'rotate-180'}`}
                >
                  <path
                    d="M2 3.5 5 6.5 8 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The Session's effort as bars, one per step the model takes, filled up to the Session's (Settings › Appearance ›
 * Effort display).
 */
function EffortBars({ level, steps, label }: { level: number; steps: number; label: string }) {
  return (
    <span role="img" aria-label={label} data-effort-bars className="flex flex-none items-end gap-0.5">
      {Array.from({ length: steps }, (_, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the bars are steps, fixed in number and order
          key={at}
          data-filled={at < level || undefined}
          style={{ height: `${6 + (at * 8) / Math.max(steps - 1, 1)}px` }}
          className={`w-1 rounded-sm ${at < level ? 'bg-text' : 'bg-neutral-300'}`}
        />
      ))}
    </span>
  );
}
