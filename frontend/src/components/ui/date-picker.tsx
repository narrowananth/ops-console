import { type KeyboardEvent, type MutableRefObject, useEffect, useState } from 'react';
import { timestampLocale, weekStartsOn } from '../../i18n/time';
import { item, menu } from './item';
import { usePopover } from './popover';

/** `YYYY-MM-DD`, as a native date field's value. */
type Day = { year: number; month: number; day: number };

const pad = (value: number) => String(value).padStart(2, '0');
const toValue = ({ year, month, day }: Day) => `${year}-${pad(month + 1)}-${pad(day)}`;
const toDate = ({ year, month, day }: Day) => new Date(year, month, day);
const fromDate = (date: Date): Day => ({ year: date.getFullYear(), month: date.getMonth(), day: date.getDate() });

function parse(value: string): Day | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return toValue(fromDate(date)) === value ? fromDate(date) : null;
}

function shift(at: Day, days: number, months = 0): Day {
  if (months === 0) return fromDate(new Date(at.year, at.month, at.day + days));
  // A month on from the 31st lands on the last day of a shorter month.
  const last = new Date(at.year, at.month + months + 1, 0).getDate();
  return { ...fromDate(new Date(at.year, at.month + months, 1)), day: Math.min(at.day, last) };
}

/** The 6 weeks a month's page shows, from the week its first day falls in. */
function page(year: number, month: number, firstWeekday: number): Day[] {
  const lead = (new Date(year, month, 1).getDay() - firstWeekday + 7) % 7;
  return Array.from({ length: 42 }, (_, index) => fromDate(new Date(year, month, 1 - lead + index)));
}

/**
 * A date field: a button showing the date that opens a month calendar in the Dropdown's floating box. Arrow keys move a
 * day or a week, Page Up and Page Down a month, Enter picks. `value` and `onChange` speak `YYYY-MM-DD`.
 */
export function DatePicker({
  label,
  value,
  onChange,
  min,
  className = '',
  buttonRef,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The first day that can be picked, `YYYY-MM-DD`. */
  min?: string;
  className?: string;
  /** The field's button, for a dialog that focuses it first. */
  buttonRef?: MutableRefObject<HTMLButtonElement | null>;
}) {
  const popover = usePopover({ align: 'left' });
  const picked = parse(value);
  const today = fromDate(new Date());
  const [focus, setFocus] = useState<Day>(picked ?? today);
  const locale = timestampLocale();
  const firstWeekday = weekStartsOn() ?? 0;
  const days = page(focus.year, focus.month, firstWeekday);
  const lowest = min ? parse(min) : null;
  const tooEarly = (day: Day) => lowest !== null && toValue(day) < toValue(lowest);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
  const longDay = new Intl.DateTimeFormat(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  // The focused day takes the keyboard when the calendar opens and as the arrow keys move it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the focused day while the calendar is shown
  useEffect(() => {
    if (!popover.ready) return;
    popover.panel.current?.querySelector<HTMLElement>(`[data-day="${toValue(focus)}"]`)?.focus({ preventScroll: true });
  }, [popover.ready, focus.year, focus.month, focus.day]);

  const pick = (day: Day) => {
    if (tooEarly(day)) return;
    popover.close();
    popover.trigger.current?.focus();
    onChange(toValue(day));
  };

  const onGridKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const column = (toDate(focus).getDay() - firstWeekday + 7) % 7;
    const months = event.shiftKey ? 12 : 1;
    const next =
      event.key === 'ArrowLeft'
        ? shift(focus, -1)
        : event.key === 'ArrowRight'
          ? shift(focus, 1)
          : event.key === 'ArrowUp'
            ? shift(focus, -7)
            : event.key === 'ArrowDown'
              ? shift(focus, 7)
              : event.key === 'Home'
                ? shift(focus, -column)
                : event.key === 'End'
                  ? shift(focus, 6 - column)
                  : event.key === 'PageUp'
                    ? shift(focus, 0, -months)
                    : event.key === 'PageDown'
                      ? shift(focus, 0, months)
                      : null;
    if (next === null) return;
    event.preventDefault();
    setFocus(next);
  };

  const setRef = (node: HTMLButtonElement | null) => {
    popover.trigger.current = node;
    if (buttonRef) buttonRef.current = node;
  };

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
      <button
        ref={setRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={popover.open}
        aria-label={label}
        onClick={() => {
          if (popover.open) return popover.close();
          setFocus(picked ?? today);
          popover.show();
        }}
        className={`flex w-full cursor-pointer items-center gap-2 rounded-md border bg-card px-2.5 py-1 text-left text-xs text-text shadow-sm transition-colors hover:border-neutral-400 ${
          popover.open ? 'border-accent-400 shadow-[0_0_0_3px_var(--color-accent-100)]' : 'border-divider'
        }`}
      >
        <span className="min-w-0 flex-1 truncate">
          {picked
            ? new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(
                toDate(picked),
              )
            : 'Pick a date'}
        </span>
        <CalendarIcon />
      </button>
      {popover.open && (
        <div
          role="dialog"
          data-slot="popover"
          aria-label={label}
          ref={popover.panel}
          style={popover.style}
          className={`fixed z-51 w-64 overflow-auto ${menu}`}
        >
          <div className="flex items-center gap-1 px-1 pb-1.5">
            <MonthButton label="Previous month" onClick={() => setFocus(shift(focus, 0, -1))} back />
            <span aria-live="polite" className="flex-1 text-center text-[13px] font-semibold">
              {new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(
                new Date(focus.year, focus.month, 1),
              )}
            </span>
            <MonthButton label="Next month" onClick={() => setFocus(shift(focus, 0, 1))} />
          </div>
          <table aria-label={label} onKeyDown={onGridKey} className="w-full border-collapse">
            <thead>
              <tr>
                {days.slice(0, 7).map((day) => (
                  <th
                    key={toValue(day)}
                    scope="col"
                    className="py-1 text-center text-xs font-semibold text-neutral-600"
                  >
                    {weekday.format(toDate(day))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[0, 1, 2, 3, 4, 5].map((week) => (
                <tr key={week}>
                  {days.slice(week * 7, week * 7 + 7).map((day) => {
                    const key = toValue(day);
                    const selected = picked !== null && key === toValue(picked);
                    const outside = day.month !== focus.month;
                    const isToday = key === toValue(today);
                    return (
                      <td key={key} className="p-px">
                        <button
                          type="button"
                          data-day={key}
                          tabIndex={key === toValue(focus) ? 0 : -1}
                          disabled={tooEarly(day)}
                          aria-label={longDay.format(toDate(day))}
                          aria-pressed={selected}
                          aria-current={isToday ? 'date' : undefined}
                          onClick={() => pick(day)}
                          className={`flex h-7 w-full items-center justify-center text-xs tabular-nums outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent-400)] ${item(selected)} ${
                            selected ? 'font-semibold' : outside ? 'text-neutral-500' : ''
                          } ${isToday && !selected ? 'font-semibold text-accent-700' : ''}`}
                        >
                          {day.day}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1.5 flex justify-end border-t border-line px-1 pt-1.5">
            <button
              type="button"
              disabled={tooEarly(today)}
              onClick={() => pick(today)}
              className={`px-2 py-1 text-xs ${item(false)}`}
            >
              Today
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function MonthButton({ label, onClick, back = false }: { label: string; onClick: () => void; back?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex size-7 items-center justify-center text-neutral-700 ${item(false)}`}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={back ? 'rotate-90' : '-rotate-90'}>
        <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function CalendarIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden className="flex-none text-neutral-600">
      <rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
