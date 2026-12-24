import {
  AccessMode,
  AGENT_MODELS,
  AGENT_NAME,
  AGENT_ORDER,
  Agent,
  agentDeniedBy,
  capabilitiesOf,
  Effort,
  Model,
  type ModelCapabilities,
  RUNNABLE_AGENTS,
} from '@ops-console/shared';
import type { DropdownOption } from '../components/ui/dropdown';
import { modelFullName } from '../lib/model-names';
import { useAgentAccounts, useAgentModels, usePolicy } from '../lib/queries';

/** What each model is for, under its name in the pickers. */
const MODEL_USE: Partial<Record<string, string>> = {
  [Model.Opus]: 'Most capable for complex, multi-step work',
  [Model.Sonnet]: 'Balanced speed and capability for everyday coding',
  [Model.Opus55]: 'The previous Opus',
  [Model.Sonnet55]: 'The previous Sonnet',
  [Model.Haiku]: 'Fastest, for quick edits and lookups',
  [Model.Fable]: 'Mythos-tier model, for the hardest problems',
};

/** The efforts a model takes when the models endpoint has not said: every one for Claude, fewer for the others. */
export const FALLBACK_EFFORTS: Record<Agent, readonly Effort[]> = {
  [Agent.Claude]: Object.values(Effort),
  [Agent.Codex]: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
  [Agent.Gemini]: [Effort.Low, Effort.Medium, Effort.High],
  [Agent.Grok]: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh],
  [Agent.DeepSeek]: [Effort.Low, Effort.Medium, Effort.High],
  [Agent.Antigravity]: [Effort.Low, Effort.Medium, Effort.High],
  // Cursor's model id names its effort (`-high`, `-thinking`): one row per model, no effort to pick.
  [Agent.Cursor]: [Effort.Medium],
};

/**
 * A row of a model picker: a model with its agent and the efforts it takes. A row of an agent without a driver yet is
 * `disabled`, and its `description` says why.
 */
export type ModelOption = DropdownOption<string> & {
  agent: Agent;
  group: string;
  efforts: readonly Effort[];
  disabled?: boolean;
  /** A Custom model an Agent account lists: the ids of the accounts that list it, which alone run a Session on it. */
  custom?: string[];
  /** The Model options it takes. */
  capabilities: ModelCapabilities;
};

type Served = {
  id: string;
  agent: Agent;
  name: string;
  efforts?: readonly Effort[];
  account_ids?: string[] | null;
  capabilities?: ModelCapabilities;
};

const option = (model: Served): ModelOption => ({
  value: model.id,
  // The console's own name first, so a model reads the same in every picker and list.
  label: modelFullName(model.id, [model]),
  description: MODEL_USE[model.id],
  agent: model.agent,
  group: AGENT_NAME[model.agent],
  efforts: model.efforts && model.efforts.length > 0 ? model.efforts : FALLBACK_EFFORTS[model.agent],
  capabilities: model.capabilities ?? capabilitiesOf(model.id),
  ...(model.account_ids ? { custom: model.account_ids } : {}),
});

/** The tip of a Custom model: the accounts that list it, by label. */
export function customTip(option: ModelOption, accounts: readonly { id: string; label: string }[]): string | undefined {
  if (!option.custom) return undefined;
  const labels = option.custom.map((id) => accounts.find((one) => one.id === id)?.label ?? id);
  return `Custom model. Runs only on ${labels.join(', ')}`;
}

/** Every model the console runs, for a name the models endpoint did not list. */
export const MODELS: ModelOption[] = AGENT_MODELS.map(option);

/** The agents in the order the pickers and Settings › Accounts show them. */
export const AGENTS = AGENT_ORDER;

/** What a harness agent's account shows in place of usage bars: its provider names no usage window. */
export const NO_WINDOWS = (name: string) => `Signed in. ${name} names no usage window to show.`;

/** Why an agent's rows cannot be picked yet. */
export const awaitingDriver = (agent: Agent) => `Sessions on ${AGENT_NAME[agent]} arrive with its agent driver`;

/** The one row of an agent the console cannot run yet. */
const waitingRow = (agent: Agent): ModelOption => {
  const why = awaitingDriver(agent);
  return {
    agent,
    group: AGENT_NAME[agent],
    efforts: [],
    capabilities: capabilitiesOf(''),
    disabled: true,
    value: `${agent}:waiting`,
    label: why,
    description: why,
  };
};

/**
 * The models a picker offers, grouped by agent in `AGENTS` order. Claude Code's always: the models endpoint's, or every
 * one the console knows while that list loads or when it fails. Another agent with a driver lists its models once one
 * of its accounts is signed in, as its plan offers them. `withWaiting`: an agent without a driver and a signed-in
 * account shows one disabled row saying when it arrives (Settings); the composer leaves those out. `agent`: a Session
 * that has run lists only its own agent's.
 */
export function useModelOptions(agent: Agent | null = null, withWaiting = true): ModelOption[] {
  const models = useAgentModels();
  const accounts = useAgentAccounts().data?.data ?? [];
  const policy = usePolicy().data;
  // A Custom model says in its tip which accounts list it.
  const served = models.isSuccess
    ? models.data.data.map((model) => {
        const one = option(model);
        return one.custom ? { ...one, description: customTip(one, accounts), tag: 'Custom' } : one;
      })
    : null;
  const signedIn = (one: Agent) => accounts.some((account) => account.agent === one && account.signed_in);
  return AGENTS.filter((one) => agent === null || one === agent).flatMap((one) => {
    // An agent the Managed policy leaves out shows its models greyed, with the reason.
    const denied = agentDeniedBy(policy, one);
    return denied === null
      ? offeredOf(one)
      : offeredOf(one).map((model) => ({ ...model, disabled: true, description: denied }));
  });

  function offeredOf(one: Agent): ModelOption[] {
    if (!RUNNABLE_AGENTS.includes(one)) return withWaiting && (signedIn(one) || one === agent) ? [waitingRow(one)] : [];
    const listed = served?.filter((model) => model.agent === one) ?? [];
    // Claude Code keeps every model it has always listed, under the endpoint's names where it gives them.
    if (one === Agent.Claude) {
      return [
        ...listed,
        ...MODELS.filter((model) => model.agent === one && !listed.some((it) => it.value === model.value)),
      ];
    }
    if (listed.length > 0) return listed;
    // Another agent's models wait for a signed-in account, and for its plan's list once that has come.
    return served === null && signedIn(one) ? MODELS.filter((model) => model.agent === one) : [];
  }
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
  {
    value: AccessMode.Supervised,
    label: 'Supervised',
    description: 'Asks before every edit and command. Claude Code may save its own notes without asking.',
  },
  {
    value: AccessMode.AcceptEdits,
    label: 'Auto-accept edits',
    description: 'Applies file edits; asks before running commands',
  },
  { value: AccessMode.Auto, label: 'Auto', description: 'Runs edits and safe commands; asks for risky ones' },
  { value: AccessMode.Full, label: 'Full access', description: 'Nothing asks: edits, commands and tools all run' },
];
