import { z } from 'zod';
import { Empty } from '../components/ui/empty';
import { useRepos } from '../lib/queries';
import { useAddress, useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { ListPage } from '../workspace/list-page';
import { IssueView } from './issue-view';
import { IssuesPane } from './issues-pane';
import { NewIssue } from './new-issue';

export function IssuesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <circle cx="8" cy="8" r="5.75" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
    </svg>
  );
}

/**
 * The Issues page: a Repo's issues on its tracker on the left, the picked issue or New issue on the right. The Repo,
 * the issue and New issue live in the address; the Repo last looked at is kept for the next visit.
 */
export function IssuesPage() {
  const [address, setAddress] = useAddress('repo', 'issue', 'new');
  const repos = ascending(useRepos().data?.data ?? [], (repo) => repo.name);
  const [last, setLast] = useStored('issues.repo', z.string().nullable(), null);
  const repoId = address.repo ?? (repos.some((repo) => repo.id === last) ? last : null) ?? repos[0]?.id ?? null;
  return (
    <ListPage
      page="issues"
      title="Issues"
      tip="Each Repo's issues on its tracker: read, file, edit and start a Session on one"
      icon={<IssuesIcon />}
      list={
        <IssuesPane
          repoId={repoId}
          selected={address.issue}
          onRepo={(next) => {
            setLast(next);
            setAddress({ repo: next, issue: null, new: null });
          }}
          onSelect={(key) => setAddress({ repo: repoId, issue: key, new: null })}
          onNew={() => setAddress({ repo: repoId, issue: null, new: '1' })}
        />
      }
    >
      {repoId !== null && address.new !== null ? (
        <NewIssue
          key={repoId}
          repoId={repoId}
          onCreated={(issue) => setAddress({ repo: repoId, issue: issue.key, new: null })}
          onCancel={() => setAddress({ new: null })}
        />
      ) : repoId !== null && address.issue !== null ? (
        <IssueView key={`${repoId}#${address.issue}`} repoId={repoId} issueKey={address.issue} />
      ) : (
        <Empty>Pick an issue.</Empty>
      )}
    </ListPage>
  );
}
