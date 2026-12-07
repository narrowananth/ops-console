import type { Page } from '@playwright/test';

/** Each Trigger, in page order, with its built-in Trigger skill; Reply in thread and Session message run none. */
export const BUILTIN_SKILLS: Record<string, string | null> = {
  verify: 'monitor-log-verify',
  fix: 'monitor-log-fix',
  review_pr: 'pr-review',
  check_reply: 'pr-reply-check',
  address_comments: 'pr-comments-address',
  thread_reply: null,
  session_message: null,
};

/**
 * `GET /api/triggers` as the daemon answers it: every Trigger on its built-in Trigger skill, but those `custom` names,
 * which run that Custom Skill of the operator's.
 */
export function triggerList(custom: Record<string, string> = {}) {
  return {
    data: Object.entries(BUILTIN_SKILLS).map(([trigger, builtin]) => {
      const name = custom[trigger];
      return {
        trigger,
        skill: name
          ? { id: `skill-${name}`, name, source: 'custom', description: `Use ${name}.` }
          : builtin && { id: null, name: builtin, source: 'builtin', description: `The ${trigger} method.` },
        helpers: [],
        branches: '',
        jira_ticket: false,
        updated_at: null,
      };
    }),
    notice: null,
  };
}

/** Answers the page's read of the Triggers with `triggerList(custom)`, whatever the daemon holds. */
export const routeTriggers = (page: Page, custom: Record<string, string> = {}) =>
  page.route('**/api/triggers', (route) => route.fulfill({ json: triggerList(custom) }));
