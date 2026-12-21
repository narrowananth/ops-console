import { GitHost, type Repo } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { desktopBridge } from '../lib/desktop';
import { useCreateAnonymousSession, useRepos } from '../lib/queries';
import { useStored } from '../lib/remember';
import { pullRequestPath, sessionPath } from '../workspace/links';

/** Settings › Diffs & pull requests › Open pull requests in Ops Console: a pull request link of an imported Repo opens on its page. */
export const OPEN_PULL_REQUESTS_KEY = 'desktop.open-pull-requests-in-console';

/** The Session page whose Browser panel is open now, and the way to open a tab in it; null when none is. */
let browserPanel: ((url: string) => void) | null = null;

export function setActiveBrowserPanel(open: ((url: string) => void) | null): void {
  browserPanel = open;
}

/** A Session to open with a page in its Browser panel: `?browse=<url>` on the Session's address. */
export const BROWSE_PARAM = 'browse';

const PULL_PATTERNS: Record<GitHost, RegExp | null> = {
  [GitHost.Github]: /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/,
  [GitHost.Gitlab]: /^https:\/\/gitlab\.com\/(.+?)\/-\/merge_requests\/(\d+)/,
  [GitHost.Bitbucket]: /^https:\/\/bitbucket\.org\/([^/]+\/[^/]+)\/pull-requests\/(\d+)/,
  [GitHost.Local]: null,
};

/** The imported Repo and number a pull request link names; null for a link of no imported Repo. */
export function pullRequestOf(url: string, repos: readonly Repo[]): { repoId: string; number: number } | null {
  for (const repo of repos) {
    const match = PULL_PATTERNS[repo.host]?.exec(url);
    if (!match?.[1] || !match[2]) continue;
    const slug = match[1].toLowerCase();
    if (slug === repo.remote_slug?.toLowerCase() || slug === repo.origin_slug?.toLowerCase()) {
      return { repoId: repo.id, number: Number(match[2]) };
    }
  }
  return null;
}

/**
 * Web pages the Desktop app gets as macOS's default browser, as t3code routes them: a pull request of an imported Repo
 * on its page (while Open pull requests in Ops Console is on); else a new tab in the Browser panel of the Session on
 * screen when that panel is open; else a new Session with no Repo, its Browser panel open on the page.
 */
export function useWebLinks(): void {
  const navigate = useNavigate();
  const repos = useRepos();
  const create = useCreateAnonymousSession();
  const [openPullRequests] = useStored(OPEN_PULL_REQUESTS_KEY, z.boolean(), true);
  const latest = useRef({
    navigate,
    repos: repos.data?.data ?? [],
    create,
    openPullRequests,
    loaded: !repos.isPending,
  });
  latest.current = { navigate, repos: repos.data?.data ?? [], create, openPullRequests, loaded: !repos.isPending };
  const ready = !repos.isPending;
  useEffect(() => {
    // Pages wait in the app until the Repos are known, so a pull request link finds its Repo.
    if (!ready) return;
    return desktopBridge()?.onWebLink?.((url) => {
      const now = latest.current;
      const pull = now.openPullRequests ? pullRequestOf(url, now.repos) : null;
      if (pull) {
        now.navigate(pullRequestPath(pull.repoId, pull.number));
        return;
      }
      if (browserPanel) {
        browserPanel(url);
        return;
      }
      let title = 'Web page';
      try {
        title = new URL(url).host || title;
      } catch {
        // A file: link keeps the plain title.
      }
      now.create.mutate(
        { title },
        {
          onSuccess: (session) => now.navigate(`${sessionPath(session.id)}&${BROWSE_PARAM}=${encodeURIComponent(url)}`),
        },
      );
    });
  }, [ready]);
}
