import { RunPurpose } from '@ops-console/shared';

/** What each kind of work is called, and in one line what it is. `kind:` entries are runs kept before purposes were. */
const WORK: Record<string, { label: string; text: string }> = {
  [RunPurpose.Chat]: { label: 'Your messages (chat)', text: 'Messages you send an agent in a Session' },
  [RunPurpose.Verify]: {
    label: 'Monitor Verify',
    text: 'Agent checks an Alert against the code and reports whether it holds',
  },
  [RunPurpose.Fix]: { label: 'Monitor Fix', text: 'Agent fixes a verified Alert and opens a pull request' },
  [RunPurpose.CommentPass]: {
    label: 'Comment pass',
    text: 'Agent works through review comments on a pull request',
  },
  [RunPurpose.ReplyCheck]: {
    label: 'Reply check',
    text: 'Agent reads the replies on review threads and says which are settled',
  },
  [RunPurpose.AgentReview]: { label: 'Agent Review', text: 'Agent reviews a pull request and leaves its findings' },
  [RunPurpose.OpenPullRequest]: {
    label: 'Open pull request',
    text: 'Agent writes the title and description and opens a pull request',
  },
  playbook: {
    label: 'Playbook step (earlier runs)',
    text: 'Playbook steps, each its own turn, run before Trigger skills replaced Playbooks',
  },
  'kind:pr_review': {
    label: 'Agent review (earlier runs)',
    text: 'Pull request reviews kept before purposes were recorded',
  },
  'kind:repo': { label: 'Repo session (earlier runs)', text: 'Repo Sessions kept before purposes were recorded' },
  'kind:devtools': { label: 'Dev tools (earlier runs)', text: 'Dev tools Sessions kept before purposes were recorded' },
  'kind:anonymous': {
    label: 'Anonymous session (earlier runs)',
    text: 'Anonymous Sessions kept before purposes were recorded',
  },
};
export const workLabel = (work: string) => WORK[work]?.label ?? work;
export const workText = (work: string) => WORK[work]?.text;
