import { ScriptIcon } from '@ops-console/shared';

const PATHS: Record<ScriptIcon, string> = {
  [ScriptIcon.Play]: 'M8 5.5v13l10-6.5z',
  [ScriptIcon.Test]: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9',
  [ScriptIcon.Lint]: 'M4 7h10M4 12h7M4 17h6M14 15l2.5 2.5L21 13',
  [ScriptIcon.Configure]:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1.1z',
  [ScriptIcon.Build]: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
  [ScriptIcon.Debug]:
    'M8 8a4 4 0 0 1 8 0M7 10h10v5a5 5 0 0 1-10 0zM12 10v10M3 13h4M17 13h4M4 19l3-2M20 19l-3-2M4 7l3 2M20 7l-3 2',
};

const isIcon = (value: string | undefined): value is ScriptIcon =>
  value !== undefined && (Object.values(ScriptIcon) as string[]).includes(value);

/** An Action's icon from the Project file: play, test, lint, configure, build or debug. */
export function ActionIcon({ icon, size = 14 }: { icon: string | undefined; size?: number }) {
  const path = PATHS[isIcon(icon) ? icon : ScriptIcon.Play];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="flex-none"
    >
      <path d={path} />
    </svg>
  );
}
