import { z } from 'zod';

/** A place in a tab that starts the agent. The first five run a Trigger skill; Reply in thread and Session message none. */
export enum Trigger {
  Verify = 'verify',
  Fix = 'fix',
  ReviewPr = 'review_pr',
  CheckReply = 'check_reply',
  AddressComments = 'address_comments',
  ThreadReply = 'thread_reply',
  SessionMessage = 'session_message',
}

/** Triggers in the order the Triggers page lists them. */
export const TRIGGERS: Trigger[] = Object.values(Trigger);

/** Triggers that start a job: a run that follows the Trigger skill, then the console's closing turn. */
export const JOB_TRIGGERS: readonly Trigger[] = [Trigger.Verify, Trigger.Fix];

/** Triggers that start a Round in a pull request's PR Session. */
export const PR_ACTION_TRIGGERS: readonly Trigger[] = [Trigger.ReviewPr, Trigger.CheckReply, Trigger.AddressComments];

/** Triggers that run a Trigger skill. */
export const SKILL_TRIGGERS: readonly Trigger[] = [...JOB_TRIGGERS, ...PR_ACTION_TRIGGERS];

export const TRIGGER_LABELS: Record<Trigger, { tab: string; label: string }> = {
  [Trigger.Verify]: { tab: 'Monitor', label: 'Verify' },
  [Trigger.Fix]: { tab: 'Monitor', label: 'Fix' },
  [Trigger.ReviewPr]: { tab: 'Workspace', label: 'Review PR' },
  [Trigger.CheckReply]: { tab: 'Workspace', label: 'Check reply' },
  [Trigger.AddressComments]: { tab: 'Workspace', label: 'Address comments' },
  [Trigger.ThreadReply]: { tab: 'Workspace', label: 'Reply in thread' },
  [Trigger.SessionMessage]: { tab: 'Workspace', label: 'Session message' },
};

export const TRIGGER_LIMITS = {
  /** Helper skills per Trigger. */
  helpers: 8,
  branches: 200,
  /** A step's name, as `record_step` takes it. */
  step: 80,
  summary: 500,
} as const;

/** A branch name the console passes to git: no option, no `..`, no space. */
const BRANCH_NAME = /^(?!-)(?!.*\.\.)[\w./-]+$/;

/** A Trigger's Branch field as the names it lists, in order; blank lists none. */
export function branchList(branches: string): string[] {
  return branches
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Where a skill comes from, as its tag reads: the console's own (Ops Console) or the operator's (Yours). */
export enum SkillSource {
  Builtin = 'builtin',
  Custom = 'custom',
}

/** A Trigger's Trigger skill. `id` is the Custom Skill's; null for the built-in Trigger skill. */
export const triggerSkillSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  source: z.enum(SkillSource),
  description: z.string(),
});

export type TriggerSkill = z.infer<typeof triggerSkillSchema>;

/** A Helper skill. A Built-in skill's id is `builtin:<pack id>/<skill name>`, as on the Skills page. */
export const helperSkillSchema = z.object({ id: z.string(), name: z.string(), source: z.enum(SkillSource) });

export type HelperSkill = z.infer<typeof helperSkillSchema>;

/** What the Triggers page reads for one Trigger. */
export const triggerViewSchema = z.object({
  trigger: z.enum(Trigger),
  /** Null on Reply in thread and Session message. */
  skill: triggerSkillSchema.nullable(),
  /** A to Z. */
  helpers: z.array(helperSkillSchema),
  /** The branches Verify and Fix read the code from, comma-separated, the first one origin has. Blank: the default. */
  branches: z.string(),
  /** Fix makes a Jira ticket first, when Jira is connected. */
  jira_ticket: z.boolean(),
  /** Null while the Trigger has no saved choice. */
  updated_at: z.string().nullable(),
});

export type TriggerView = z.infer<typeof triggerViewSchema>;

/**
 * Each Playbook of the upgrade, the Custom Skill it became and the Triggers the Playbook ran on, for the notice on the
 * Triggers page. A job or pull request Trigger among them now runs the Skill; on a chat Trigger it is a `$name` to call.
 */
export const migrationNoticeSchema = z.array(
  z.object({ playbook: z.string(), skill: z.string(), triggers: z.array(z.enum(Trigger)) }),
);

export type MigrationNotice = z.infer<typeof migrationNoticeSchema>;

export const triggerListSchema = z.object({
  data: z.array(triggerViewSchema),
  /** Null once the operator dismissed it, or when no Playbook was migrated. */
  notice: migrationNoticeSchema.nullable(),
});

export type TriggerList = z.infer<typeof triggerListSchema>;

const branchesSchema = z
  .string()
  .trim()
  .max(TRIGGER_LIMITS.branches)
  .refine((value) => branchList(value).every((name) => BRANCH_NAME.test(name)), 'not a branch name');

export const triggerPatchSchema = z
  .object({
    /** A Custom Skill's id; null puts back the built-in Trigger skill. */
    skill_id: z.string().min(1).nullable().optional(),
    /** Replaces the list. */
    helper_ids: z
      .array(z.string().min(1))
      .max(TRIGGER_LIMITS.helpers, `at most ${TRIGGER_LIMITS.helpers} Helper skills`)
      .refine((ids) => new Set(ids).size === ids.length, 'a Helper skill twice')
      .optional(),
    branches: branchesSchema.optional(),
    jira_ticket: z.boolean().optional(),
  })
  .strict();

export type TriggerPatch = z.infer<typeof triggerPatchSchema>;

/** How a Skill step of a job ended, or that it runs; `pending` is a step a Retry starts again. */
export enum StepStatus {
  Pending = 'pending',
  Running = 'running',
  Done = 'done',
  Skipped = 'skipped',
  Failed = 'failed',
}

export const jobStepSchema = z.object({
  title: z.string(),
  status: z.enum(StepStatus),
  summary: z.string().nullable(),
  /** Null until the step starts; a Retry from it starts it again. */
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

export type JobStep = z.infer<typeof jobStepSchema>;

/** The Trigger skill a Verification or a Fix followed, as copied at its start, with the steps the agent recorded. */
export const jobSkillSchema = z.object({
  name: z.string(),
  source: z.enum(SkillSource),
  steps: z.array(jobStepSchema),
});

export type JobSkill = z.infer<typeof jobSkillSchema>;

/** The Playbook a job from before Trigger skills followed: its name and the step rows it kept. */
export const jobPlaybookSchema = z.object({ name: z.string(), steps: z.array(jobStepSchema) });

export type JobPlaybook = z.infer<typeof jobPlaybookSchema>;

/** A failed job's retry. `skip` first marks the failed step skipped by the operator, so the job goes on after it. */
export const retryJobSchema = z.object({ skip: z.boolean().default(false) }).strict();

/** What the agent's `record_step` tool takes. */
export const recordStepInputSchema = z.object({
  step: z.string().trim().min(1).max(TRIGGER_LIMITS.step),
  status: z.enum([StepStatus.Running, StepStatus.Done, StepStatus.Skipped, StepStatus.Failed]),
  summary: z.string().trim().max(TRIGGER_LIMITS.summary).optional(),
});

export type RecordStepInput = z.infer<typeof recordStepInputSchema>;

/**
 * The console's rule for pull request descriptions. Every agent run gets it, a Session's chat, a Fix, a pull request
 * Round, before the console's other rules.
 */
export const PR_DESCRIPTION_RULE = `Pull request descriptions. Whenever you open a pull request, or are asked to write or update its description, write it in depth for a reviewer who has not seen this work:
- Summary: what changes and why, in two to four sentences.
- Problem or root cause: what was wrong or missing, where (file and line), and how it showed (the error, the Alert, the ticket).
- Changes: each file or area touched and what changed in it, and any design choice a reviewer could question, with why.
- Testing: the commands you ran and their results, tests added or changed, and what was not tested and why.
- Risk and rollback: what could break, who or what is affected, and how to undo it.
- Links: the Jira ticket, the Alert or Report, related pull requests.
Use the Repo's pull request template when it has one (such as .github/pull_request_template.md) and fill each of its sections to the same depth. Leave out a section only when it does not apply. Never a one-line description.`;
