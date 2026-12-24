import {
  AccessMode,
  AGENT_NAME,
  type Agent,
  aboveCeiling,
  agentOf,
  Effort,
  InteractionMode,
  MODEL_PICKER_JUMP_COMMANDS,
  type Model,
  PLAN_MODE_UNAVAILABLE,
  type Session,
} from '@ops-console/shared';
import { type ComponentProps, type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react';
import { ACCESS_MODES, AGENTS, EFFORTS, MODELS, type ModelOption, useModelOptions } from '../agents/options';
import { AGENT_BRAND } from '../components/ui/brand-icon';
import { BRANDS, type Brand } from '../components/ui/brands';
import { LockIcon, PencilIcon, ShieldOffIcon, SparkleIcon } from '../components/ui/icons';
import { item } from '../components/ui/item';
import { MODEL_PICKER_ATTR, useCommand, useShortcutLabel } from '../keybindings/commands';
import { modelFullName, modelShortName } from '../lib/model-names';
import { useAccessCeiling, useAccessLimits, useAgentSettings, useUpdateSession } from '../lib/queries';
import { BoxLayer, LAYER_GAP } from './box-layer';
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
function walk(event: KeyboardEvent<HTMLElement>, group: HTMLElement | null, before?: HTMLElement | null) {
  const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key) || !group) return;
  const buttons = [...group.querySelectorAll<HTMLElement>('button:not(:disabled)')];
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

/** The picker's tallest, and the room above the box under which it opens over the box instead. */
const PICKER_MAX = 480;
const PICKER_FLIP = 320;

/**
 * The picker at the composer box's right edge, never wider than the box: above the box when there is room, else on the
 * side of the pill with more, no taller than the room there.
 */
const placePicker: ComponentProps<typeof BoxLayer>['place'] = (pill, box, view) => {
  const room = (top: number) => top - LAYER_GAP * 2;
  const below = view.height - pill.bottom - LAYER_GAP * 2;
  const from = room(box.top) >= PICKER_FLIP ? box.top : pill.top;
  const up = room(from) >= PICKER_FLIP || room(from) >= below;
  return {
    right: view.width - box.right,
    width: `min(40rem, ${box.width}px)`,
    minWidth: '18rem',
    maxHeight: Math.max(0, Math.min(PICKER_MAX, up ? room(from) : below)),
    ...(up ? { bottom: view.height - from + LAYER_GAP } : { top: pill.bottom + LAYER_GAP }),
  };
};

const DefaultTag = () => (
  <span className="rounded-full bg-neutral-200 px-1.5 text-xs whitespace-nowrap text-neutral-700">default</span>
);

/**
 * The composer's one settings pill, `Sonnet 5.5 High`, and the popover it opens: a rail of the agents that can run
 * Sessions and have a signed-in account (a model of another agent moves the Session there from its next run), the chosen agent's
 * models with a search, the efforts the Session's model takes as Reasoning, and in the footer the Access mode chip. A
 * change applies from the Session's next run.
 */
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
  const defaults = useAgentSettings().data?.data.session_defaults;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [accessOpen, setAccessOpen] = useState(false);
  const ceiling = useAccessCeiling().data;
  const limits = useAccessLimits(session.id, accessOpen).data ?? [];
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const models = useRef<HTMLDivElement>(null);
  const reasoning = useRef<HTMLDivElement>(null);
  const modes = useRef<HTMLDivElement>(null);

  // Only agents with a driver; any of them carries the Session on (docs/specs/composer-and-conversation.md).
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
  const mode = ACCESS_MODES.find((one) => one.value === session.access_mode);
  const needle = query.trim().toLowerCase();
  const mine = offered.filter((one) => one.agent === shown && !one.disabled);
  const matching = needle ? mine.filter((one) => one.label.toLowerCase().includes(needle)) : mine;
  const ModeIcon = MODE_ICON[session.access_mode];
  const plan = session.interaction_mode === InteractionMode.Plan;
  const planning = plan && session.supports.plan;
  // Why a Session set to plan works as usual: its agent has no plan mode.
  const noPlan =
    plan && !session.supports.plan
      ? (PLAN_MODE_UNAVAILABLE[current] ??
        `${AGENT_NAME[current]} runs on ${AGENT_NAME[session.harness]} through the Console relay, which offers no plan mode for it.`)
      : null;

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
        title={`${modelFullName(session.model, named)}, ${effort?.label ?? session.effort} effort. Access: ${mode?.label ?? session.access_mode}.${planning ? ' Plan mode.' : ''}${noPlan ? ` ${noPlan}` : ''} A change applies from the Session's next run.${pickerKey ? ` (${pickerKey})` : ''}`}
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
            : `${modelShortName(session.model, named)} ${effort?.label ?? session.effort}`}
        </span>
        {planning && (
          <span className="flex-none rounded-full bg-accent-100 px-1.5 text-xs font-semibold text-accent-700">
            Plan
          </span>
        )}
      </button>
      {open && (
        <BoxLayer anchor={trigger} place={placePicker} className="z-51">
          <div
            role="dialog"
            {...{ [MODEL_PICKER_ATTR]: true }}
            aria-label="Model, effort and access"
            className="@container flex min-h-0 w-full flex-col overflow-hidden rounded-xl border border-line bg-popover shadow-lg"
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
                    return (
                      <button
                        key={one}
                        type="button"
                        role="tab"
                        aria-selected={on}
                        aria-label={AGENT_NAME[one]}
                        title={AGENT_NAME[one]}
                        tabIndex={on ? 0 : -1}
                        onClick={() => {
                          setAgent(one);
                          setQuery('');
                        }}
                        className={`flex w-full items-center justify-center gap-2 px-2 py-1.5 @[30rem]:justify-start text-[13px] outline-none focus-visible:bg-neutral-200 ${item(on)} ${on ? 'font-semibold' : ''}`}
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
                    walk(event, models.current, search.current);
                    typeToSearch(event);
                  }}
                  className="flex flex-col gap-0.5"
                >
                  {matching.length === 0 && <p className="m-0 px-2.5 py-2 text-xs text-neutral-700">No match</p>}
                  {matching.map((one) => {
                    const selected = several?.selected
                      ? several.selected.includes(one.value)
                      : one.value === session.model;
                    return (
                      <button
                        key={one.value}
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
                        !selected &&
                        ceiling?.max_access_mode != null &&
                        aboveCeiling(one.value, ceiling.max_access_mode);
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
              {noPlan && <p className="m-0 text-xs text-neutral-700">{noPlan}</p>}
              <div className="flex items-center justify-end gap-2">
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
        </BoxLayer>
      )}
    </>
  );
}
