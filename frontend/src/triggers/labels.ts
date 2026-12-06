import {
  JOB_TRIGGERS,
  PR_ACTION_TRIGGERS,
  SkillSource,
  TRIGGER_LABELS,
  TRIGGERS,
  Trigger,
  type TriggerSkill,
  type TriggerView,
} from '@ops-console/shared';

/** What the agent does when each Trigger starts it, shown on hover wherever the Trigger is named. */
export const TRIGGER_TIPS: Record<Trigger, string> = {
  [Trigger.Verify]:
    'Verify on a Monitor Alert. The agent follows the failure through the code in a scratch copy, then the console asks it for the Report.',
  [Trigger.Fix]:
    'Fix on a Monitor Alert, after you confirm its Report. The agent changes the code on a new branch and commits; the console pushes it and opens the pull request.',
  [Trigger.ReviewPr]:
    "Review PR on a pull request. It starts a Round in the pull request's Session; the agent reviews, and the console posts each finding on its line, then one comment with the verdict and report.",
  [Trigger.CheckReply]:
    'Check replies on a pull request, or Check reply on one thread. It starts a Round; the agent reads the code at the head commit and gives each reply a verdict: fixed, partly fixed or not fixed.',
  [Trigger.AddressComments]:
    'Address comments on the threads you tick. It starts a Round; the agent makes the changes, and the console commits, pushes to the pull request branch and replies in each thread.',
  [Trigger.ThreadReply]:
    'Each question you ask the agent in a pull request thread. It answers in the thread and changes no code.',
  [Trigger.SessionMessage]: 'Each message you send in a Session. The agent answers it from the code and evidence.',
};

/** What the console asks of the agent on a Trigger that runs no Trigger skill. */
export const NO_SKILL_LINES: Partial<Record<Trigger, string>> = {
  [Trigger.ThreadReply]:
    "The console asks the agent to answer your latest reply from the code at the pull request's commit, and to change no code.",
  [Trigger.SessionMessage]:
    'The console asks the agent to answer your message from the code and evidence. Every skill is open here: type $name to run one.',
};

/** "Fix", "Fix and Ask", "Verify, Fix and Ask". */
export function inWords(words: string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** "Verify and Fix". */
export const triggerWords = (triggers: Trigger[]) => inWords(triggers.map((trigger) => TRIGGER_LABELS[trigger].label));

/** The Triggers that run a skill as their Trigger skill, and those that hold it as a Helper skill, in page order. */
export function triggersUsing(views: TriggerView[], skillId: string): { runs: Trigger[]; helps: Trigger[] } {
  return {
    runs: views.filter((view) => view.skill?.id === skillId).map((view) => view.trigger),
    helps: views.filter((view) => view.helpers.some((helper) => helper.id === skillId)).map((view) => view.trigger),
  };
}

/** A button that starts a Trigger names the Trigger skill it runs when that is one of the operator's Custom Skills. */
export const withSkill = (label: string, skill: TriggerSkill | null | undefined) =>
  skill?.source === SkillSource.Custom ? `${label} · ${skill.name}` : label;

/** What a Trigger starts: a job, a Round in a pull request's Session, or a chat. */
export type TriggerKind = 'job' | 'round' | 'chat';

export const triggerKind = (trigger: Trigger): TriggerKind =>
  JOB_TRIGGERS.includes(trigger) ? 'job' : PR_ACTION_TRIGGERS.includes(trigger) ? 'round' : 'chat';

/** The tabs that hold Triggers, in page order, each with its Triggers. */
export const TRIGGER_GROUPS: { tab: string; triggers: Trigger[] }[] = [
  ...new Set(TRIGGERS.map((trigger) => TRIGGER_LABELS[trigger].tab)),
].map((tab) => ({ tab, triggers: TRIGGERS.filter((trigger) => TRIGGER_LABELS[trigger].tab === tab) }));
