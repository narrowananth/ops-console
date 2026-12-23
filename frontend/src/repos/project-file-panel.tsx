import type { Repo } from '@ops-console/shared';
import { RepoIcon } from '../components/ui/brand-icon';
import { useRepoIcon } from '../lib/project-file-queries';

/** The Repo's own icon (the file's `iconPath`, then the usual places), else its Git host's. */
export function RepoAvatar({ repo }: { repo: Repo }) {
  const icon = useRepoIcon(repo.id, repo.project_file.icon_path);
  if (icon.data) {
    return <img src={icon.data} alt="" className="size-9 flex-none rounded-lg object-contain" />;
  }
  return <RepoIcon host={repo.host} size="lg" />;
}
