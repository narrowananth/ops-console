import { AccessMode, AGENT_MODELS, AGENT_NAME, Agent, Effort, Model, RUNNABLE_AGENTS } from '@ops-console/shared';
import type { DropdownOption } from '../components/ui/dropdown';
import { useAgentAccounts, useAgentModels } from '../lib/queries';

/** What each model is for, under its name in the pickers. */
const MODEL_USE: Record<Model, string> = {
  [Model.Opus]: 'Most capable for complex, multi-step work',
  [Model.Sonnet]: 'Balanced speed and capability for everyday coding',
  [Model.Haiku]: 'Fastest, for quick edits and lookups',
  [Model.Fable]: 'Mythos-tier model, for the hardest problems',
};

/**
 * A row of a model picker. `value` is a `Model` for a model the console runs; a row of an agent without a driver yet is
 * `disabled`, and its `description` says why.
 */
export type ModelOption = DropdownOption<string> & { agent: Agent; group: string; disabled?: boolean };

const option = (model: { id: Model; agent: Agent; name: string }): ModelOption => ({
  value: model.id,
  label: model.name,
  description: MODEL_USE[model.id],
  agent: model.agent,
  group: AGENT_NAME[model.agent],
});

/** Every model the console runs, for a name the models endpoint did not list. */
export const MODELS: ModelOption[] = AGENT_MODELS.map(option);

/** The agents in the order the pickers and Settings › Accounts show them. */
export const AGENTS = Object.values(Agent);

/** Why an agent's rows cannot be picked yet. */
export const awaitingDriver = (agent: Agent) => `Sessions on ${AGENT_NAME[agent]} arrive with its agent driver`;

/** Codex's models, named before its driver lands so the picker shows what is coming. Not selectable. */
const CODEX_MODELS = [
  { id: 'gpt-6.3-astra', name: 'GPT 6.3 Astra' },
  { id: 'gpt-6.2-sol', name: 'GPT 6.2 Sol' },
  { id: 'gpt-6-luna', name: 'GPT 6.0 Luna' },
];

/** The rows of an agent the console cannot run yet: Codex's models, or one line for an agent with none named. */
function waitingRows(agent: Agent): ModelOption[] {
  const why = awaitingDriver(agent);
  const base = { agent, group: AGENT_NAME[agent], disabled: true };
  return agent === Agent.Codex
    ? CODEX_MODELS.map((model) => ({ ...base, value: model.id, label: model.name, description: why }))
    : [{ ...base, value: `${agent}:waiting`, label: why, description: why }];
}

/**
 * The models a picker offers, grouped by agent in `AGENTS` order. Claude Code's always, from the models endpoint, or
 * every one the console knows while that list loads or when it fails. Another agent's group shows once one of its
 * accounts is signed in, disabled until its driver lands. `agent`: a Session that has run lists only its own agent's.
 */
export function useModelOptions(agent: Agent | null = null): ModelOption[] {
  const models = useAgentModels();
  const accounts = useAgentAccounts().data?.data ?? [];
  const served = models.isSuccess ? models.data.data.map(option) : MODELS;
  const listed = [
    ...served,
    ...MODELS.filter((known) => known.agent === Agent.Claude && !served.some((one) => one.value === known.value)),
  ];
  return AGENTS.filter((one) => agent === null || one === agent).flatMap((one) => {
    if (RUNNABLE_AGENTS.includes(one)) return listed.filter((model) => model.agent === one);
    const signedIn = accounts.some((account) => account.agent === one && account.signed_in);
    return signedIn || one === agent ? waitingRows(one) : [];
  });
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
