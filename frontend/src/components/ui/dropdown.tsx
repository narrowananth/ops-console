import { type CSSProperties, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { consoleRect, consoleWindow } from '../../app/ui-store';
import { item, menu } from './item';

/** `group`: options in a row with the same group draw under its name, as the model picker's agents. */
export type DropdownOption<T extends string> = {
  value: T;
  label: string;
  description?: string;
  group?: string;
  /** Shown but not pickable; `description` says why, under the label and on hover. */
  disabled?: boolean;
  /** A word tagged beside the label, such as `Custom`. */
  tag?: string;
};

/** Options in a row that share a group, in their order. */
export function groupRuns<O extends { group?: string }>(options: O[]): { group: string | undefined; options: O[] }[] {
  const out: { group: string | undefined; options: O[] }[] = [];
  for (const option of options) {
    const last = out.at(-1);
    if (last && last.group === option.group) last.options.push(option);
    else out.push({ group: option.group, options: [option] });
  }
  return out;
}

/** A tag beside an option's label: `default`, `Custom`. */
export const TAG = 'mt-0.5 rounded-full bg-neutral-200 px-1.5 text-xs whitespace-nowrap text-neutral-700';

/** A list draws this many options; a repo with thousands of branches would otherwise put each in the page. */
const MAX_OPTIONS = 100;

/**
 * A button that opens a list of options with descriptions; the current one is tinted and ticked. `chip` is the
 * composer's borderless `Label Value ▼` button, whose list opens upward under a heading unless `opens` says down.
 * The list floats over the page, so a scrolling pane around the button does not clip it; scrolling closes it.
 */
export function Dropdown<T extends string>({
  label,
  caption = label,
  value,
  options,
  onChange,
  className = '',
  listClassName = 'w-68',
  variant = 'field',
  opens = variant === 'chip' ? 'up' : 'down',
  align = variant === 'chip' && opens === 'up' ? 'left' : 'right',
  heading,
  searchable = false,
  defaultValue,
  title,
  disabled = false,
  compact = false,
  create,
}: {
  label: string;
  /** The text a chip shows before its value; empty for none. */
  caption?: string;
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  /** The list's width. */
  listClassName?: string;
  variant?: 'field' | 'chip';
  opens?: 'up' | 'down';
  /** Which edge of the button the list lines up with. */
  align?: 'left' | 'right';
  heading?: string;
  /** A search box tops the list and narrows it by label and description. */
  searchable?: boolean;
  /** Tagged `default` in the list. */
  defaultValue?: T;
  title?: string;
  disabled?: boolean;
  /** A field button as small as a row's own buttons, for a strip of controls. */
  compact?: boolean;
  /**
   * With `searchable`: a text no option's label matches exactly offers a row that makes `onCreate` pick it as new.
   * `describe` is the row's second line.
   */
  create?: { label: (name: string) => string; describe?: string; onCreate: (name: string) => void };
}) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // The list renders hidden first, so its height is known before it picks a side.
  const [measured, setMeasured] = useState(false);
  const [query, setQuery] = useState('');
  const open = place !== null;
  const current = options.find((option) => option.value === value);
  const chip = variant === 'chip';
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? options.filter((option) => `${option.label} ${option.description ?? ''}`.toLowerCase().includes(needle))
    : options;
  // The current option always draws, so the list opens on it.
  const shown =
    matching.length <= MAX_OPTIONS
      ? matching
      : [
          ...matching.slice(0, MAX_OPTIONS),
          ...(current && !needle && !matching.slice(0, MAX_OPTIONS).includes(current) ? [current] : []),
        ];
  const hidden = matching.length - shown.length;

  const typed = query.trim();
  const offerCreate =
    create !== undefined && searchable && typed !== '' && !options.some((option) => option.label === typed);

  useEffect(() => {
    if (!open) return;
    const close = () => setPlace(null);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      trigger.current?.focus();
    };
    // A scroll anywhere but inside the list would leave it floating away from its button. One that leaves the button
    // where it was does not, such as the late event of a scroll that brought the button into view before the click.
    const opened = trigger.current?.getBoundingClientRect();
    const scroll = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[role=listbox]')) return;
      const now = trigger.current?.getBoundingClientRect();
      if (!opened || !now || Math.abs(now.top - opened.top) > 0.5 || Math.abs(now.left - opened.left) > 0.5) close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  // `opens` is the preferred side. A list taller than the room there opens on the other side when that has more
  // room, and scrolls inside whatever room it gets.
  useLayoutEffect(() => {
    if (!open || measured) return;
    const read = trigger.current?.getBoundingClientRect();
    const height = list.current?.scrollHeight;
    if (!read || height === undefined) return;
    const box = consoleRect(read);
    const view = consoleWindow();
    const margin = 8;
    const below = view.height - box.bottom - 4 - margin;
    const above = box.top - 6 - margin;
    const preferred = opens === 'up' ? above : below;
    const other = opens === 'up' ? below : above;
    const side = height <= preferred || preferred >= other ? opens : opens === 'up' ? 'down' : 'up';
    const room = side === 'up' ? above : below;
    setPlace((now) => {
      if (now === null) return now;
      const { top: _top, bottom: _bottom, ...rest } = now;
      // A list that would run past the window's edge lines up with the button's other edge.
      const width = list.current?.offsetWidth ?? 0;
      const sideways =
        rest.left !== undefined && box.left + width > view.width - margin
          ? { left: undefined, right: Math.max(margin, view.width - box.right) }
          : rest.right !== undefined && box.right - width < margin
            ? { right: undefined, left: Math.max(margin, box.left) }
            : {};
      return {
        ...rest,
        ...sideways,
        ...(side === 'up' ? { bottom: view.height - box.top + 6 } : { top: box.bottom + 4 }),
        maxHeight: Math.min(320, room),
      };
    });
    setMeasured(true);
  }, [open, measured, opens]);

  // The list takes the keyboard when it opens: the current option is focused, and the arrow keys move between options.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the list is measured and shown
  useEffect(() => {
    if (!open || !measured || searchable) return;
    const options = list.current?.querySelectorAll<HTMLElement>('[role=option]:not(:disabled)');
    const at = options && [...options].find((option) => option.getAttribute('aria-selected') === 'true');
    (at ?? options?.[0])?.focus({ preventScroll: true });
  }, [open, measured]);

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const options = [...(list.current?.querySelectorAll<HTMLElement>('[role=option]:not(:disabled)') ?? [])];
    if (options.length === 0) return;
    event.preventDefault();
    const at = options.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : event.key === 'ArrowDown'
            ? (at + 1) % options.length
            : (at - 1 + options.length) % options.length;
    options[to]?.focus();
  };

  const toggle = () => {
    const read = trigger.current?.getBoundingClientRect();
    if (open || !read) return setPlace(null);
    const box = consoleRect(read);
    const view = consoleWindow();
    setMeasured(false);
    setQuery('');
    setPlace({
      ...(opens === 'up' ? { bottom: view.height - box.top + 6 } : { top: box.bottom + 4 }),
      ...(align === 'left' ? { left: box.left } : { right: view.width - box.right }),
      minWidth: variant === 'field' ? box.width : undefined,
    });
  };

  const drawOption = (option: DropdownOption<T>) => {
    const selected = option.value === value;
    return (
      <button
        key={option.value}
        type="button"
        role="option"
        aria-selected={selected}
        aria-disabled={option.disabled || undefined}
        disabled={option.disabled}
        title={option.disabled ? option.description : undefined}
        onClick={() => {
          setPlace(null);
          trigger.current?.focus();
          if (!selected) onChange(option.value);
        }}
        className={`flex w-full items-start gap-2.5 px-2.5 py-2 outline-none focus-visible:bg-neutral-200 ${item(selected)} ${selected ? 'focus-visible:bg-accent-200' : ''}`}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={`text-[13px] break-words ${selected ? 'font-semibold' : ''}`}>{option.label}</span>
          {option.description && option.description !== option.label && (
            <span className="text-xs font-normal text-neutral-700">{option.description}</span>
          )}
        </span>
        {option.tag && <span className={TAG}>{option.tag}</span>}
        {option.value === defaultValue && <span className={TAG}>default</span>}
        <span aria-hidden className={`mt-0.5 w-3 flex-none text-xs ${selected ? 'text-accent' : 'invisible'}`}>
          ✓
        </span>
      </button>
    );
  };

  return (
    <div className={`relative ${className}`}>
      {open && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-50 cursor-default"
          onClick={() => setPlace(null)}
        />
      )}
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={title}
        disabled={disabled}
        onClick={toggle}
        // As a native select opens on the arrow keys.
        onKeyDown={(event) => {
          if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
          event.preventDefault();
          toggle();
        }}
        className={
          chip
            ? `flex max-w-full min-w-0 cursor-pointer items-center gap-1.25 rounded-full border px-2.5 py-1 text-xs text-text transition-colors hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50 ${
                open ? 'border-divider bg-neutral-200' : 'border-transparent bg-transparent'
              }`
            : `flex w-full cursor-pointer items-center gap-2 rounded-md border bg-card ${compact ? 'px-2.5 py-1 text-xs' : 'px-3 py-2 text-[13px]'} text-left text-text shadow-sm transition-colors hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-50 ${
                open ? 'border-accent-400 shadow-[0_0_0_3px_var(--color-accent-100)]' : 'border-divider'
              }`
        }
      >
        {chip && caption && <span className="flex-none text-neutral-700">{caption}</span>}
        <span className={chip ? 'min-w-0 truncate font-semibold' : 'min-w-0 flex-1 truncate'}>
          {current?.label ?? value}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden
          className={`flex-none text-neutral-600 transition-transform ${open ? 'rotate-180' : ''}`}
        >
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {place && (
        <div
          role="listbox"
          aria-label={label}
          ref={list}
          onKeyDown={onListKey}
          style={{ ...place, visibility: measured ? undefined : 'hidden' }}
          className={`fixed z-51 max-h-80 max-w-[calc(100vw-16px)] overflow-auto ${menu} ${listClassName}`}
        >
          {heading && (
            <div className="px-2.5 pt-1.5 pb-1 text-xs font-semibold tracking-[0.06em] text-neutral-600 uppercase">
              {heading}
            </div>
          )}
          {searchable && (
            <input
              type="search"
              aria-label={`Search ${label}`}
              placeholder="Search"
              value={query}
              // biome-ignore lint/a11y/noAutofocus: the list opens to be searched
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
              className="sticky top-0 z-10 mb-1 block w-full border border-divider bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400"
            />
          )}
          {offerCreate && (
            <button
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                setPlace(null);
                trigger.current?.focus();
                create.onCreate(typed);
              }}
              className={`flex w-full items-start gap-2.5 px-2.5 py-2 outline-none focus-visible:bg-neutral-200 ${item(false)}`}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] break-words">{create.label(typed)}</span>
                {create.describe && <span className="text-xs font-normal text-neutral-700">{create.describe}</span>}
              </span>
            </button>
          )}
          {shown.length === 0 && !offerCreate && <div className="px-2.5 py-2 text-xs text-neutral-700">No match</div>}
          {groupRuns(shown).map((run) =>
            run.group === undefined ? (
              run.options.map(drawOption)
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox, where a fieldset cannot sit
              <div key={run.group} role="group" aria-label={run.group}>
                <div
                  aria-hidden
                  className="px-2.5 pt-2 pb-1 text-xs font-semibold tracking-[0.06em] text-neutral-600 uppercase"
                >
                  {run.group}
                </div>
                {run.options.map(drawOption)}
              </div>
            ),
          )}
          {hidden > 0 && (
            <div className="px-2.5 py-2 text-xs text-neutral-700">
              {searchable ? `${hidden} more: type to narrow the list` : `${hidden} more not shown`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
