import { Link } from 'react-router-dom';
import { sessionPath } from './links';
import { CHIP_CLASS, describeMention, MENTION_NOUN, mentionIcon } from './mentions';

/**
 * A mention drawn as a chip: a skill, a Repo, a folder, a Session, a pull request or a model by name, or a file by its
 * name with its path in the tip. A Session chip opens the Session; a pull request chip its page on the Git host.
 */
export function MentionChip({ raw }: { raw: string }) {
  const { kind, label, title, badge, target } = describeMention(raw);
  const icon = mentionIcon(kind);
  const body = (
    <>
      {icon !== null ? (
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          aria-hidden
          className="flex-none"
        >
          <path d={icon} />
        </svg>
      ) : (
        <span aria-hidden data-badge={badge || 'FILE'} className={CHIP_CLASS.badge} />
      )}
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
  if (target && 'session' in target)
    return (
      <Link
        to={sessionPath(target.session)}
        data-mention={raw}
        aria-label={`${MENTION_NOUN[kind]} ${label}`}
        title={title}
        className={`${CHIP_CLASS[kind]} no-underline`}
      >
        {body}
      </Link>
    );
  if (target && 'url' in target)
    return (
      <a
        href={target.url}
        target="_blank"
        rel="noreferrer"
        data-mention={raw}
        aria-label={`${MENTION_NOUN[kind]} ${label}`}
        title={title}
        className={`${CHIP_CLASS[kind]} no-underline`}
      >
        {body}
      </a>
    );
  return (
    <span
      data-mention={raw}
      role="img"
      aria-label={`${MENTION_NOUN[kind]} ${label}`}
      title={title}
      className={CHIP_CLASS[kind]}
    >
      {body}
    </span>
  );
}
