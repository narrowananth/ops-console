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

export const TRIGGER_LABELS: Record<Trigger, string> = {
  [Trigger.Verify]: 'Verify',
  [Trigger.Fix]: 'Fix',
  [Trigger.ReviewPr]: 'Review PR',
  [Trigger.CheckReply]: 'Check reply',
  [Trigger.AddressComments]: 'Address comments',
  [Trigger.ThreadReply]: 'Reply in thread',
  [Trigger.SessionMessage]: 'Session message',
};

/** Where a skill comes from, as its tag reads: the console's own (Ops Console) or the operator's (Yours). */
export enum SkillSource {
  Builtin = 'builtin',
  Custom = 'custom',
}

/** The Trigger skill a Verification or a Fix followed, as copied at its start. */
export const jobSkillSchema = z.object({ name: z.string(), source: z.enum(SkillSource) });

export type JobSkill = z.infer<typeof jobSkillSchema>;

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
