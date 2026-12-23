import { useEffect, useRef } from 'react';

/**
 * A tick box in the console's style: a rounded square that fills with the accent and shows a tick, or a dash when
 * `indeterminate`. A real checkbox sits invisibly on top, so a wrapping `<label>`, the keyboard and screen readers work
 * as with the OS's own.
 */
export function Checkbox({
  checked,
  onChange,
  indeterminate = false,
  disabled = false,
  label,
  tone = 'accent',
  className = '',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Some of what it stands for is ticked: drawn as a dash, and read as mixed. */
  indeterminate?: boolean;
  disabled?: boolean;
  /** The name a screen reader reads, when no `<label>` wraps the box. */
  label?: string;
  /** `ok` for a box that marks something done, such as a file Viewed. */
  tone?: 'accent' | 'ok';
  className?: string;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = indeterminate;
  }, [indeterminate]);
  const filled = checked || indeterminate;
  const fill = tone === 'ok' ? 'border-ok bg-ok' : 'border-accent bg-accent';
  return (
    <span className={`relative inline-flex size-3.5 flex-none ${className}`}>
      <input
        ref={box}
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-[4px] opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden
        className={`pointer-events-none flex size-full items-center justify-center rounded-[4px] border text-on-fill transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-accent peer-disabled:opacity-50 ${
          filled ? fill : 'border-neutral-400 bg-card peer-hover:border-neutral-600'
        }`}
      >
        {indeterminate ? (
          <svg viewBox="0 0 10 10" aria-hidden className="size-2.5">
            <path d="M2.5 5h5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        ) : checked ? (
          <svg viewBox="0 0 10 10" aria-hidden className="size-2.5">
            <path
              d="M2 5.2 4.1 7.2 8 3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : null}
      </span>
    </span>
  );
}
