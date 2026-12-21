/**
 * A round pick-one box in the console's style, the Checkbox's sibling: a ring that fills with the accent dot when
 * picked. A real radio sits invisibly on top, so a wrapping `<label>`, the arrow keys within its `name` group and screen
 * readers work as with the OS's own.
 */
export function Radio({
  name,
  checked,
  onChange,
  disabled = false,
  label,
  className = '',
}: {
  /** The group: radios sharing a name pick one between them. */
  name: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  /** The name a screen reader reads, when no `<label>` wraps the box. */
  label?: string;
  className?: string;
}) {
  return (
    <span className={`relative inline-flex size-3.5 flex-none ${className}`}>
      <input
        type="radio"
        name={name}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="peer absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden
        className={`pointer-events-none flex size-full items-center justify-center rounded-full border bg-card transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-accent peer-disabled:opacity-50 ${
          checked ? 'border-accent' : 'border-neutral-400 peer-hover:border-neutral-600'
        }`}
      >
        {checked && <span className="size-1.5 rounded-full bg-accent" />}
      </span>
    </span>
  );
}
