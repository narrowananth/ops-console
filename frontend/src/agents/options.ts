import { AccessMode, AGENT_MODELS, AGENT_NAME, Agent, Effort, Model } from '@ops-console/shared';
import type { DropdownOption } from '../components/ui/dropdown';
import { useAgentModels } from '../lib/queries';

/** What each model is for, under its name in the pickers. */
const MODEL_USE: Record<Model, string> = {
  [Model.Opus]: 'Most capable for complex, multi-step work',
  [Model.Sonnet]: 'Balanced speed and capability for everyday coding',
  [Model.Haiku]: 'Fastest, for quick edits and lookups',
  [Model.Fable]: 'Mythos-tier model, for the hardest problems',
};

export type ModelOption = DropdownOption<Model> & { agent: Agent; group: string };

const option = (model: { id: Model; agent: Agent; name: string }): ModelOption => ({
  value: model.id,
  label: model.name,
  description: MODEL_USE[model.id],
  agent: model.agent,
  group: AGENT_NAME[model.agent],
});

/** Every model the console knows, for a name the models endpoint did not list. */
export const MODELS: ModelOption[] = AGENT_MODELS.map(option);

/** The agents in the order the pickers and Settings › Accounts show them. */
export const AGENTS = Object.values(Agent);

/**
 * The models a picker offers, grouped by agent in `AGENTS` order: Claude Code's always, as before there were other
 * agents, and another agent's once one of its accounts is signed in; every model the console knows while that list
 * loads or when it fails. `agent`: a Session that has run lists only its own agent's.
 */
export function useModelOptions(agent: Agent | null = null): ModelOption[] {
  const models = useAgentModels();
  const served = models.isSuccess ? models.data.data.map(option) : MODELS;
  const listed = [
    ...served,
    ...MODELS.filter((known) => known.agent === Agent.Claude && !served.some((one) => one.value === known.value)),
  ];
  return AGENTS.filter((one) => agent === null || one === agent).flatMap((one) =>
    listed.filter((model) => model.agent === one),
  );
}

export const EFFORTS: DropdownOption<Effort>[] = [
  { value: Effort.Low, label: 'Low', description: 'Quick answers, least thinking' },
  { value: Effort.Medium, label: 'Medium', description: 'Some planning before acting' },
  { value: Effort.High, label: 'High', description: 'Plans and checks its work' },
  { value: Effort.XHigh, label: 'Extra high', description: 'Deeper reasoning on tricky changes' },
  { value: Effort.Max, label: 'Max', description: 'Longest reasoning budget' },
  { value: Effort.Ultrathink, label: 'Ultrathink', description: 'Maximum thinking for the hardest tasks' },
];

export const ACCESS_MODES: DropdownOption<AccessMode>[] = [
  { value: AccessMode.Supervised, label: 'Supervised', description: 'Asks before every edit and command' },
  {
    value: AccessMode.AcceptEdits,
    label: 'Auto-accept edits',
    description: 'Applies file edits; asks before running commands',
  },
  { value: AccessMode.Auto, label: 'Auto', description: 'Runs edits and safe commands; asks for risky ones' },
  { value: AccessMode.Full, label: 'Full access', description: 'Nothing asks: edits, commands and tools all run' },
];
