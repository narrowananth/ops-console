import type { ReactNode } from 'react';

/** Small line icons for the Session page's header and side card; each is 16px and takes the text colour. */
function Icon({
  children,
  size = 16,
  weight = 1.8,
  fill = 'none',
}: {
  children: ReactNode;
  size?: number;
  weight?: number;
  fill?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="flex-none"
    >
      {children}
    </svg>
  );
}

export const GlobeIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
  </Icon>
);

export const TerminalIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="m7.5 9.5 3 2.5-3 2.5M13 15h4" />
  </Icon>
);

export const BranchIcon = () => (
  <Icon>
    <circle cx="6" cy="5.5" r="2" />
    <circle cx="6" cy="18.5" r="2" />
    <circle cx="18" cy="8" r="2" />
    <path d="M6 7.5v9M18 10c0 4-6 3-12 7" />
  </Icon>
);

export const PullRequestIcon = () => (
  <Icon>
    <circle cx="6" cy="5.5" r="2" />
    <circle cx="6" cy="18.5" r="2" />
    <circle cx="18" cy="18.5" r="2" />
    <path d="M6 7.5v9M18 16.5V9a3 3 0 0 0-3-3h-3m2-2.5-2 2.5 2 2.5" />
  </Icon>
);

export const DiffIcon = () => (
  <Icon>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
    <path d="M9.5 12.5h5M12 10v5M9.5 17.5h5" />
  </Icon>
);

export const PanelIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M15 4v16" />
  </Icon>
);

export const AgentIcon = () => (
  <Icon>
    <rect x="4" y="8" width="16" height="11" rx="3" />
    <path d="M12 4v4M9 13.5v1M15 13.5v1" />
  </Icon>
);

export const CopyIcon = () => (
  <Icon>
    <rect x="9" y="9" width="11" height="11" rx="2.5" />
    <path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9" />
  </Icon>
);

export const LinkIcon = () => (
  <Icon>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Icon>
);

export const ForkIcon = () => (
  <Icon>
    <circle cx="6" cy="5.5" r="2" />
    <circle cx="18" cy="5.5" r="2" />
    <circle cx="12" cy="19" r="2" />
    <path d="M6 7.5v1.5a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7.5M12 12v5" />
  </Icon>
);

export const TrashIcon = () => (
  <Icon>
    <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5" />
  </Icon>
);

export const SendIcon = () => (
  <Icon>
    <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z" />
  </Icon>
);

export const UndoIcon = () => (
  <Icon>
    <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </Icon>
);

export const ClockIcon = () => (
  <Icon>
    <path d="M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
  </Icon>
);

export const PauseCircleIcon = () => (
  <Icon>
    <path d="M10 9v6M14 9v6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="m6 6 12 12M18 6 6 18" />
  </Icon>
);

export const BellIcon = () => (
  <Icon>
    <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16ZM10 20.5h4" />
  </Icon>
);

export const BookIcon = () => (
  <Icon>
    <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5v-15ZM5 19.5A1.5 1.5 0 0 0 6.5 21H19" />
  </Icon>
);

export const ChevronIcon = ({ open = false }: { open?: boolean }) => (
  <span className={`inline-flex transition-transform ${open ? 'rotate-180' : ''}`}>
    <Icon size={14}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  </span>
);

export const LaptopIcon = () => (
  <Icon>
    <rect x="5" y="5" width="14" height="10" rx="1.5" />
    <path d="M3 19h18" />
  </Icon>
);

export const FolderIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8A1.5 1.5 0 0 1 20.5 10v7.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

/** The Visual Studio Code mark, in its own blue. */
export const VsCodeIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden className="flex-none">
    <path
      fill="#2f8ad8"
      d="M17.6 2.3 9.9 9.4 5.3 5.9 3.5 6.8v10.4l1.8.9 4.6-3.5 7.7 7.1 3-1.4V3.7l-3-1.4ZM5.4 15V9l3 3-3 3Zm12.2.4-5.2-3.4 5.2-3.4v6.8Z"
    />
  </svg>
);

export const CommitIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="3" />
    <path d="M3 12h6M15 12h6" />
  </Icon>
);

export const PushIcon = () => (
  <Icon>
    <path d="M7 17.5H6a4 4 0 0 1-.6-7.96A6 6 0 0 1 17 8.5a4.5 4.5 0 0 1 .5 9H17M12 20v-8M9 14.5l3-3 3 3" />
  </Icon>
);

export const CheckCircleIcon = ({ tone }: { tone: string }) => (
  <span className={tone}>
    <Icon>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.4 2.4 4.6-4.8" />
    </Icon>
  </span>
);

export const CrossCircleIcon = ({ tone }: { tone: string }) => (
  <span className={tone}>
    <Icon>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </Icon>
  </span>
);

/** `</>`, for Inspect. */
export const CodeIcon = () => (
  <Icon>
    <path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 5l-4 14" />
  </Icon>
);

/** An arrow leaving a box, for "Open in your browser". */
export const ExternalIcon = () => (
  <Icon>
    <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
  </Icon>
);

/** A cookie with a bite out of it and a small x, for clearing a Session's cookies. */
export const CookieIcon = () => (
  <Icon>
    <path d="M9.5 3a6.5 6.5 0 1 0 6.5 6.5 3 3 0 0 1-3-3 3 3 0 0 1-3.5-3.5Z" />
    <path d="M6.8 8.2h.01M8.2 12h.01M11.8 11h.01" />
    <path d="m16.5 16.5 4.5 4.5m0-4.5-4.5 4.5" />
  </Icon>
);

/** A pointer arrow, for picking an element: drawn to the edges of its box and heavier than its neighbours, solid while on. */
export const PointerIcon = ({ solid = false }: { solid?: boolean }) => (
  <Icon size={20} weight={2.2} fill={solid ? 'currentColor' : 'none'}>
    <path d="M4 3.5 20 11l-7 2.2L10.8 20.5 4 3.5Z" />
  </Icon>
);

/** DevTools' own dock-side pictures: a window of its own, the bottom, the right. */
export const DockWindowIcon = () => (
  <Icon>
    <rect x="8" y="3" width="13" height="13" rx="2" />
    <path d="M16 20.5H5a2 2 0 0 1-2-2V8" />
  </Icon>
);

export const DockBottomIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 14h18" />
  </Icon>
);

export const DockRightIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M14.5 4v16" />
  </Icon>
);

export const DotCircleIcon = ({ tone }: { tone: string }) => (
  <span className={tone}>
    <Icon>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </Icon>
  </span>
);

export const LockIcon = () => (
  <Icon>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);

export const PencilIcon = () => (
  <Icon>
    <path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3ZM14.5 7.5l3 3" />
  </Icon>
);

export const SparkleIcon = () => (
  <Icon>
    <path d="M10 4.5 11.8 9.2 16.5 11 11.8 12.8 10 17.5 8.2 12.8 3.5 11 8.2 9.2 10 4.5ZM18 3.5v4M16 5.5h4M18 15v4M16 17h4" />
  </Icon>
);

export const ShieldOffIcon = () => (
  <Icon>
    <path d="M12 3 5 6v5.5c0 4.2 2.8 7.4 7 9 1.6-.6 3-1.4 4.1-2.5M19 11.5V6l-7-3-2.2.9M3 3l18 18" />
  </Icon>
);

/** An arrow turning back on itself, for Restart. */
export const RestartIcon = () => (
  <Icon>
    <path d="M4 12a8 8 0 1 0 2.6-5.9M4 4.5v4h4" />
  </Icon>
);

/** A box cut by one vertical line, for Split. */
export const SplitIcon = () => (
  <Icon>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M12 4.5v15" />
  </Icon>
);

/** Corners pointing out, for Maximize. */
export const MaximizeIcon = () => (
  <Icon>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Icon>
);

/** Corners pointing in, for Restore. */
export const RestoreIcon = () => (
  <Icon>
    <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
  </Icon>
);

export const BookmarkIcon = () => (
  <Icon>
    <path d="M17 3H7a2 2 0 0 0-2 2v16l7-4 7 4V5a2 2 0 0 0-2-2Z" />
  </Icon>
);

/** A cloud with an arrow down, for Pull. */
export const PullIcon = () => (
  <Icon>
    <path d="M7 17.5H6a4 4 0 0 1-.6-7.96A6 6 0 0 1 17 8.5a4.5 4.5 0 0 1 .5 9H17M12 11.5v8M9 17l3 3 3-3" />
  </Icon>
);

/** A push pin, for a pinned Repo. */
export const PinIcon = ({ filled = false }: { filled?: boolean }) => (
  <Icon fill={filled ? 'currentColor' : 'none'}>
    <path d="M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7" />
  </Icon>
);

/** An eye struck through, for a hidden Repo. */
export const EyeOffIcon = () => (
  <Icon>
    <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7a12.6 12.6 0 0 1-3 4.2M6.2 6.2A12.4 12.4 0 0 0 2 12c1 2.5 5 7 10 7a9.6 9.6 0 0 0 4.3-1" />
  </Icon>
);

/** Three dots in a row, for a menu of more actions. */
export const MoreIcon = () => (
  <Icon weight={2.4}>
    <path d="M5 12h.01M12 12h.01M19 12h.01" />
  </Icon>
);

/** A camera, for a screenshot of the page. */
export const CameraIcon = () => (
  <Icon>
    <path d="M4 8a2 2 0 0 1 2-2h1.5l1.5-2h6l1.5 2H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
    <circle cx="12" cy="12.5" r="3.5" />
  </Icon>
);

/** A dot in a ring, for recording; solid while it records. */
export const RecordIcon = ({ solid = false }: { solid?: boolean }) => (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="4" fill={solid ? 'currentColor' : 'none'} />
  </Icon>
);

/** A small window in the corner of a larger one, for picture in picture. */
export const PictureInPictureIcon = () => (
  <Icon>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" />
  </Icon>
);

/** A person, for the browser's cookie profile. */
export const PersonIcon = () => (
  <Icon>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
  </Icon>
);

export const PlayIcon = () => (
  <Icon>
    <path d="M8 5.5v13l10-6.5z" />
  </Icon>
);

export const StopIcon = () => (
  <Icon>
    <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />
  </Icon>
);

/** Lines of a log. */
export const LogsIcon = () => (
  <Icon>
    <path d="M4 6h10M4 10h16M4 14h12M4 18h8" />
  </Icon>
);

export const FindIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Icon>
);

/** A screen wiped clean: the Clear action of a terminal. */
export const ClearIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <path d="m6 6 12 12" />
  </Icon>
);

/** Two arrows round a circle: connect again, or read again. */
export const ReconnectIcon = () => (
  <Icon>
    <path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5" />
  </Icon>
);

export const ServerIcon = () => (
  <Icon>
    <rect x="3.5" y="4.5" width="17" height="6" rx="1.5" />
    <rect x="3.5" y="13.5" width="17" height="6" rx="1.5" />
    <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" />
  </Icon>
);

export const WarningIcon = () => (
  <Icon>
    <path d="M12 4 2.8 19.5h18.4zM12 10v4.5M12 17h.01" />
  </Icon>
);
