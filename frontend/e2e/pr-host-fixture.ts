/** The pull request page with its Git host answered by the test: what each PR host spec starts from. */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

export const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
export const NOW = '2026-11-01T09:00:00.000Z';
export const HEAD = '9c1e4b7d00000000000000000000000000000000';
const ALL = [
  'edit',
  'close',
  'draft',
  'reviewers',
  'labels',
  'delete_branch',
  'update_branch',
  'auto_merge',
  'edit_comment',
  'reactions',
  'checks',
  'batch_review',
];

// The pull request and every host write are answered here, so each test sees exactly what the page sent.

export const pullRequest = (extra: Record<string, unknown> = {}) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number: 7,
  url: 'https://github.com/example/checkout-api/pull/7',
  title: 'Guard empty carts',
  author: 'someone',
  branch: 'fix/empty-cart',
  base_branch: 'main',
  head_sha: HEAD,
  state: 'open',
  review_state: 'approved',
  approved_by: ['lead'],
  checks: 'passed',
  additions: 3,
  deletions: 1,
  body: 'Carts can be empty.',
  opened_at: NOW,
  merged_at: null,
  is_mine: false,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  draft: false,
  labels: [] as string[],
  reviewers: [] as string[],
  auto_merge: null as string | null,
  files: [] as unknown[],
  comments: [] as unknown[],
  action_sessions: [] as unknown[],
  commits: [] as unknown[],
  conflicts: { state: 'clean', files: [] as string[], checked_at: null as string | null },
  capabilities: ALL,
  merge_methods: ['squash', 'merge', 'rebase'],
  viewed_files: [] as string[],
  stack: [] as unknown[],
  ...extra,
});

export type Sent = { method: string; path: string; body: unknown };

/**
 * Answers the pull request with `detail.current` and every write under it with `answer`, recording what was sent. A
 * write that answers a pull request replaces `detail.current`, as the host would.
 */
export async function routeHost(
  page: Page,
  detail: { current: ReturnType<typeof pullRequest> },
  answer: (sent: Sent) => { status: number; json?: unknown } = () => ({ status: 200, json: { data: detail.current } }),
) {
  const sent: Sent[] = [];
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/star', (route) => route.fulfill({ json: { data: { starred: false } } }));
  await page.route('**/api/repos/r1/pull-requests/7/checks', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/repos\/r1\/pull-requests\/7(\/.*)?$/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/repos/r1/pull-requests/7') {
      return route.fulfill({ json: { data: detail.current } });
    }
    if (request.method() === 'GET') return route.fallback();
    const one = { method: request.method(), path, body: request.postDataJSON() };
    sent.push(one);
    const answered = answer(one);
    return route.fulfill({ status: answered.status, json: answered.json });
  });
  return sent;
}

export const openPullRequest = (page: Page) => page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
export const PULL = '/api/repos/r1/pull-requests/7';
