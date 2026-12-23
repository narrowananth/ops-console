import { accentForeground, type Repo } from '@ops-console/shared';

/** `RepoName` as two capitals for the badge: `ops-console` is OC, `apis` is AP. */
export const initials = (name: string) => {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '').slice(0, 2);
  return letters.slice(0, 2).toUpperCase();
};

const SIZES = {
  sm: 'size-4.5 rounded-sm text-[9px]',
  lg: 'size-9 rounded-lg text-sm',
};

/**
 * A Repo's badge: its icon (an emoji or letters) or its two capitals, on its colour or the accent tint; `··` for a
 * Session with no Repo.
 */
export function RepoBadge({ repo, size = 'sm' }: { repo: Repo | null; size?: keyof typeof SIZES }) {
  const colour = repo?.color ?? null;
  return (
    <span
      aria-hidden
      style={colour ? { backgroundColor: colour, color: accentForeground(colour) } : undefined}
      className={`flex flex-none items-center justify-center font-mono font-semibold ${SIZES[size]} ${
        colour ? '' : repo ? 'bg-accent-100 text-accent-700' : 'bg-neutral-200 text-neutral-700'
      }`}
    >
      {repo ? (repo.icon ?? initials(repo.name)) : '··'}
    </span>
  );
}
