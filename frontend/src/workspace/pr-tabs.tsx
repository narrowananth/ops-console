import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';

export type PrTab = { id: string; label: string; icon: ReactNode; count?: number };

/**
 * Tabs in the console's segmented look, the pull request's by default: the picked tab's highlight slides to it. Arrow
 * keys, Home and End move between them.
 */
export function PrTabs<T extends string>({
  tabs,
  value,
  onChange,
  label = 'Pull request',
}: {
  label?: string;
  tabs: (PrTab & { id: T })[];
  value: T;
  onChange: (id: T) => void;
}) {
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  // The highlight sits under the picked tab, measured after each layout so a count or a font change follows.
  const [under, setUnder] = useState<{ left: number; width: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the counts change a tab's width, so they move the highlight too
  useLayoutEffect(() => {
    const picked = buttons.current[value];
    if (picked) setUnder({ left: picked.offsetLeft, width: picked.offsetWidth });
  }, [value, tabs.map((tab) => `${tab.label}${tab.count ?? ''}`).join()]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((tab) => tab.id === value);
    const to =
      event.key === 'ArrowRight'
        ? (at + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (at - 1 + tabs.length) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : -1;
    const next = tabs[to];
    if (!next) return;
    event.preventDefault();
    onChange(next.id);
    buttons.current[next.id]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="relative flex w-max gap-1 rounded-xl bg-neutral-200 p-1"
    >
      {under && (
        <span
          aria-hidden
          className="absolute top-1 bottom-1 rounded-lg bg-card shadow-md motion-safe:transition-[left,width] motion-safe:duration-300 motion-safe:ease-out"
          style={{ left: under.left, width: under.width }}
        />
      )}
      {tabs.map((tab) => {
        const on = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={(node) => {
              buttons.current[tab.id] = node;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`relative z-[1] flex cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-4 py-1.5 text-[13px] transition-colors ${
              on ? 'font-bold text-text' : 'font-semibold text-neutral-700 hover:text-text'
            } ${on && !under ? 'bg-card shadow-md' : ''}`}
          >
            <span className={on ? 'text-accent' : ''}>{tab.icon}</span>
            {tab.label}
            {tab.count !== undefined && (
              <span className="rounded-full bg-neutral-300 px-1.75 py-px font-mono text-[10px] font-semibold text-neutral-800">
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function OverviewIcon() {
  return (
    <Icon>
      <path d="M4 5h16M4 12h16M4 19h10" />
    </Icon>
  );
}

export function FilesIcon() {
  return (
    <Icon>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M12 10v6" />
    </Icon>
  );
}

export function CommitsIcon() {
  return (
    <Icon>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 3v5.5M12 15.5V21" />
    </Icon>
  );
}

export function GuideIcon() {
  return (
    <Icon>
      <path d="M4 19V5l8 3 8-3v14l-8 3z" />
      <path d="M12 8v14" />
    </Icon>
  );
}
