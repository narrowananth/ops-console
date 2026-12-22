import type { FindResult, Tab } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { endFind, useFindInPage } from '../lib/browser-queries';
import { FindButton } from '../workspace/find-bar';

/** The longest query the bar takes; the daemon takes 500. */
const MAX_QUERY = 200;
/** Typing waits this long before it searches the page again. */
const TYPING_MS = 120;

/**
 * Find in the page (t3code's PreviewFindBar): every match is marked in the page and the current one scrolled to; it shows
 * `n/m`, Enter and Shift+Enter step round the ends, Aa matches case, and Esc or × closes it and takes the marks off. A
 * page that loads again is searched again.
 */
export function PageFindBar({
  tab,
  focusRequest,
  onClose,
}: {
  tab: Tab;
  /** New for every `mod+f`: the field takes the focus again, its text selected. */
  focusRequest: number;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [result, setResult] = useState<FindResult | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const find = useFindInPage(tab.id);
  // The page holds marks: closing or emptying the field takes them off.
  const marked = useRef(false);
  const run = (direction: 'first' | 'next' | 'previous') => {
    if (query === '') return;
    marked.current = true;
    find.mutate({ query, direction, match_case: matchCase }, { onSuccess: setResult, onError: () => setResult(null) });
  };
  const runRef = useRef(run);
  runRef.current = run;

  // biome-ignore lint/correctness/useExhaustiveDependencies: each request focuses the field once
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [focusRequest]);

  // A changed query or case searches from the top, once typing pauses; an empty one takes the marks off.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed case searches again too
  useEffect(() => {
    if (query === '') {
      setResult(null);
      if (marked.current) void endFind(tab.id).catch(() => {});
      marked.current = false;
      return;
    }
    const timer = setTimeout(() => runRef.current('first'), TYPING_MS);
    return () => clearTimeout(timer);
  }, [query, matchCase, tab.id]);

  // A load drops the marks with the old document: the new page is searched once it has loaded.
  const loaded = !tab.loading;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a finished load searches again
  useEffect(() => {
    if (loaded) runRef.current('first');
  }, [loaded, tab.url]);

  useEffect(
    () => () => {
      if (marked.current) void endFind(tab.id).catch(() => {});
    },
    [tab.id],
  );

  const label = query === '' || result === null ? '' : `${result.active}/${result.matches}`;
  const none = result !== null && result.matches === 0;
  return (
    <search
      aria-label="Find in the page"
      className="absolute top-3 right-3 z-30 flex w-[min(24rem,calc(100%-1.5rem))] items-center gap-1 rounded-full border border-line bg-popover py-1 pr-1 pl-3 shadow-lg"
    >
      <input
        ref={field}
        type="search"
        aria-label="Find in the page"
        placeholder="Find in the page"
        maxLength={MAX_QUERY}
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            run(event.shiftKey ? 'previous' : 'next');
          }
        }}
        className="min-w-0 flex-1 border-0 bg-transparent py-1 text-[13px] text-text outline-none"
      />
      <span
        aria-live="polite"
        className={`min-w-10 text-center text-xs tabular-nums ${none ? 'text-accent-700' : 'text-neutral-700'}`}
      >
        {label}
      </span>
      <button
        type="button"
        aria-label="Match case"
        aria-pressed={matchCase}
        title="Match case"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setMatchCase((now) => !now)}
        className="flex h-7 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent px-1.5 text-xs text-neutral-700 hover:bg-neutral-200 hover:text-text aria-pressed:bg-neutral-200 aria-pressed:text-accent-700"
      >
        Aa
      </button>
      <FindButton label="Previous match" disabled={!result || result.matches === 0} onClick={() => run('previous')}>
        ↑
      </FindButton>
      <FindButton label="Next match" disabled={!result || result.matches === 0} onClick={() => run('next')}>
        ↓
      </FindButton>
      <FindButton label="Close find" onClick={onClose}>
        ×
      </FindButton>
    </search>
  );
}
