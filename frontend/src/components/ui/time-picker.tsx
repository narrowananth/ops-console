import { useEffect, useState } from 'react';
import { item, menu } from './item';
import { usePopover } from './popover';

const pad = (value: number) => String(value).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, hour) => pad(hour));
const MINUTES = Array.from({ length: 12 }, (_, step) => pad(step * 5));

/** `9:30`, `0930` or `21:05` as `HH:MM`; null when it is no time of day. */
export function parseTime(typed: string): string | null {
  const match = /^\s*(\d{1,2}):?(\d{2})\s*$/.exec(typed);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? `${pad(hour)}:${pad(minute)}` : null;
}

/**
 * A time field: typed as `HH:MM`, or picked from an hour column and a minute column that open from its clock button in
 * the Dropdown's floating box. `value` and `onChange` speak `HH:MM`, as a native time field's value.
 */
export function TimePicker({
  label,
  value,
  onChange,
  className = '',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const popover = usePopover();
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  const [hour = '00', minute = '00'] = value.split(':');
  const minutes = MINUTES.includes(minute) ? MINUTES : [...MINUTES, minute].sort();
  const invalid = parseTime(typed) === null;

  const commit = () => {
    const time = parseTime(typed);
    if (time === null) return setTyped(value);
    setTyped(time);
    if (time !== value) onChange(time);
  };

  // The picked hour and minute take the keyboard's place in their columns when the list opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the list is shown
  useEffect(() => {
    if (!popover.ready) return;
    for (const column of popover.panel.current?.querySelectorAll('[role=listbox]') ?? []) {
      column.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'center' });
    }
    popover.panel.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus({ preventScroll: true });
  }, [popover.ready]);

  const column = (name: string, values: string[], current: string, pick: (value: string) => void) => (
    <div
      role="listbox"
      aria-label={name}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=option]')];
        const at = options.indexOf(document.activeElement as HTMLElement);
        options[(at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
      }}
      className="flex max-h-56 w-14 flex-col gap-0.5 overflow-y-auto"
    >
      {values.map((one) => (
        <button
          key={one}
          type="button"
          role="option"
          aria-selected={one === current}
          onClick={() => pick(one)}
          className={`flex-none px-2 py-1 text-center font-mono text-xs outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-400)] ${item(one === current)}`}
        >
          {one}
        </button>
      ))}
    </div>
  );

  return (
    <div className={`relative ${className}`}>
      {popover.open && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-50 cursor-default"
          onClick={popover.close}
        />
      )}
      <div
        className={`flex items-center rounded-md border bg-card shadow-sm transition-colors focus-within:border-accent-400 ${
          popover.open
            ? 'border-accent-400 shadow-[0_0_0_3px_var(--color-accent-100)]'
            : invalid
              ? 'border-accent-500'
              : 'border-divider hover:border-neutral-400'
        }`}
      >
        <input
          aria-label={label}
          aria-invalid={invalid || undefined}
          inputMode="numeric"
          placeholder="HH:MM"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'ArrowDown' && !popover.open) {
              event.preventDefault();
              popover.show();
            }
          }}
          className="w-14 min-w-0 flex-1 rounded-md border-0 bg-transparent py-1 pl-2.5 font-mono text-xs text-text outline-none"
        />
        <button
          ref={popover.trigger}
          type="button"
          aria-label={`Pick ${label}`}
          title={`Pick ${label}`}
          aria-haspopup="listbox"
          aria-expanded={popover.open}
          onClick={() => (popover.open ? popover.close() : popover.show())}
          className="flex cursor-pointer items-center self-stretch rounded-md border-0 bg-transparent px-2 text-neutral-600 hover:text-text"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M8 4.5V8l2.3 1.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {popover.open && (
        <div ref={popover.panel} style={popover.style} className={`fixed z-51 flex gap-1 overflow-hidden ${menu}`}>
          {column(`${label} hour`, HOURS, hour, (one) => onChange(`${one}:${minute}`))}
          <div aria-hidden className="w-px bg-line" />
          {column(`${label} minute`, minutes, minute, (one) => {
            // A minute finishes the time.
            popover.close();
            popover.trigger.current?.focus();
            onChange(`${hour}:${one}`);
          })}
        </div>
      )}
    </div>
  );
}
