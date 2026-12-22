import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ChevronIcon, CloseIcon } from '../components/ui/icons';
import type { FindResults } from '../components/ui/xterm-view';

/** A bare icon button of the find bar. */
function FindButton({
  label,
  title,
  disabled = false,
  pressed,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-neutral-200 aria-pressed:text-text"
    >
      {children}
    </button>
  );
}

/**
 * Find in the terminal in focus (t3code's drawer find): matches marked as typed, Enter or Down for the next,
 * Shift+Enter or Up for the one before, Aa for case, and the count. Escape closes it and the terminal takes the keys
 * back.
 */
export function TerminalFindBar({
  focusRequest,
  results,
  onFind,
  onClose,
}: {
  /** New for each `terminal.find`: the field takes the focus again. */
  focusRequest: number;
  results: FindResults;
  onFind: (query: string, options: { backwards?: boolean; caseSensitive?: boolean }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each request takes the focus again
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [focusRequest]);
  const find = (backwards = false, text = query, exact = caseSensitive) =>
    onFind(text, { backwards, caseSensitive: exact });
  return (
    <search
      aria-label="Find in terminal"
      className="flex flex-none items-center gap-1 border-b border-line bg-surface px-2 py-1"
    >
      <input
        data-compact
        ref={field}
        aria-label="Find in terminal"
        placeholder="Find"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          find(false, event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          else if (event.key === 'Enter' || event.key === 'ArrowDown') find(event.shiftKey);
          else if (event.key === 'ArrowUp') find(true);
          else return;
          event.preventDefault();
        }}
        className="w-48 min-w-0 rounded-md border border-divider bg-card px-2 py-0.5 text-xs text-text outline-none focus:border-accent-400"
      />
      <span aria-live="polite" className="min-w-16 px-1 text-xs text-neutral-700">
        {query === '' ? '' : results.count === 0 ? 'No results' : `${results.index} of ${results.count}`}
      </span>
      <FindButton
        label="Match case"
        pressed={caseSensitive}
        onClick={() => {
          setCaseSensitive(!caseSensitive);
          find(false, query, !caseSensitive);
        }}
      >
        <span aria-hidden className="text-[11px] font-semibold">
          Aa
        </span>
      </FindButton>
      <FindButton label="Previous match" disabled={results.count === 0} onClick={() => find(true)}>
        <span className="flex rotate-180">
          <ChevronIcon />
        </span>
      </FindButton>
      <FindButton label="Next match" disabled={results.count === 0} onClick={() => find(false)}>
        <ChevronIcon />
      </FindButton>
      <FindButton label="Close find" onClick={onClose}>
        <CloseIcon />
      </FindButton>
    </search>
  );
}

/** The program a terminal's shell runs in front, as an editor's terminal tab names it. */
export function BusyLabel({ program }: { program: string }) {
  return (
    <span
      title={`Running ${program}`}
      className="flex-none rounded-full bg-accent-100 px-1.5 font-mono text-[10px] font-semibold text-accent-800"
    >
      {program}
    </span>
  );
}
