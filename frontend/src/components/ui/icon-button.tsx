import type { ReactNode } from 'react';

const BOX =
  'flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 p-0 transition-colors disabled:cursor-not-allowed disabled:opacity-50';

/** The look of an `IconButton`, for a link that opens something. */
export const iconLinkClasses = `${BOX} bg-transparent text-neutral-700 no-underline hover:bg-neutral-200 hover:text-text`;

/** A bare icon button of a toolbar or a row: a tooltip and an accessible name, no text. */
export function IconButton({
  label,
  title,
  disabled = false,
  pressed,
  tone = 'plain',
  onClick,
  children,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  /** Set on a button that stays on, such as one that shows a panel. */
  pressed?: boolean;
  /** `danger` turns red under the pointer: it stops or removes something. */
  tone?: 'plain' | 'danger';
  onClick: () => void;
  children: ReactNode;
}) {
  const hover =
    tone === 'danger' ? 'hover:bg-accent-100 hover:text-accent-700' : 'hover:bg-neutral-200 hover:text-text';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      className={`${BOX} ${pressed ? 'bg-neutral-200 text-text' : 'bg-transparent text-neutral-700'} ${hover}`}
    >
      {children}
    </button>
  );
}
