import { KeepWhen, type WorktreeCleanupRules } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FoldTitle } from '../components/ui/fold';
import { Toggle } from '../components/ui/toggle';

/** A setting row: what it does on the left, its control on the right. */
export function RuleRow({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/** A day count turned on and off. Turning it on opens a draft at 8 days, saved on Enter or when the field loses focus. */
export function DaysRule({
  title,
  text,
  value,
  min,
  onChange,
  disabled = false,
}: {
  title: string;
  text: string;
  value: number | null;
  min: 0 | 1;
  onChange: (days: number | null) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const opening = useRef(false);
  useEffect(() => {
    if (opening.current && draft !== null) {
      opening.current = false;
      field.current?.focus();
      field.current?.select();
    }
  }, [draft]);
  const save = () => {
    if (draft === null) return;
    const typed = Number.parseInt(draft, 10);
    const days = Math.min(3650, Math.max(min, Number.isFinite(typed) ? typed : 8));
    setDraft(null);
    if (days !== value) onChange(days);
  };
  const on = value !== null || draft !== null;
  return (
    <RuleRow title={title} text={text}>
      {on ? (
        <label className="flex items-center gap-1.5 text-xs text-neutral-700">
          <input
            ref={field}
            type="number"
            inputMode="numeric"
            aria-label={`${title}, days`}
            min={min}
            max={3650}
            disabled={disabled}
            value={draft ?? String(value ?? '')}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save();
              if (event.key === 'Escape') setDraft(null);
            }}
            className="w-16 rounded-md border border-line bg-surface px-2 py-1 text-right font-mono text-xs text-text"
          />
          days
        </label>
      ) : (
        <span className="text-xs text-neutral-700">Off</span>
      )}
      <Toggle
        label={title}
        checked={on}
        disabled={disabled}
        onChange={(next) => {
          if (next) {
            opening.current = true;
            setDraft('8');
          } else {
            setDraft(null);
            onChange(null);
          }
        }}
      />
    </RuleRow>
  );
}

export const KEEP_WHEN_OPTIONS: { value: KeepWhen; label: string; help: string }[] = [
  { value: KeepWhen.AnyLocalFiles, label: 'Any local files', help: 'Includes ignored files, except node_modules.' },
  {
    value: KeepWhen.UncommittedChanges,
    label: 'Uncommitted changes',
    help: 'Keeps edits and untracked files. Deletes ignored files, including .env.',
  },
  {
    value: KeepWhen.TrackedChanges,
    label: 'Edited tracked files',
    help: 'Deletes untracked and ignored files, including .env.',
  },
];

/**
 * The Worktree cleanup rules, for the console or one Repo: deleted Sessions, merged and inactive first, then under
 * Advanced settled, unchanged and what local changes keep a worktree.
 */
export function CleanupRules({
  rules,
  onChange,
  advancedKey,
  disabled = false,
}: {
  rules: WorktreeCleanupRules;
  onChange: (rules: WorktreeCleanupRules) => void;
  /** Keeps each Advanced fold apart: the console's and each Repo's. */
  advancedKey: string;
  disabled?: boolean;
}) {
  const [advanced, setAdvanced] = useState(false);
  const set = (patch: Partial<WorktreeCleanupRules>) => onChange({ ...rules, ...patch });
  const keep = KEEP_WHEN_OPTIONS.find((option) => option.value === rules.keep_when);
  return (
    <div className="divide-y divide-line" data-rules={advancedKey}>
      <RuleRow
        title="Delete worktrees with deleted Sessions"
        text="Remove unused worktrees when Sessions are deleted. Worktrees with local changes are kept."
      >
        <Toggle
          label="Delete worktrees with deleted Sessions"
          checked={rules.on_delete}
          disabled={disabled}
          onChange={(on_delete) => set({ on_delete })}
        />
      </RuleRow>
      <RuleRow
        title="Delete merged worktrees"
        text="Remove worktrees whose pull request is merged and whose commits are included in the default branch."
      >
        <Toggle
          label="Delete merged worktrees"
          checked={rules.on_merge}
          disabled={disabled}
          onChange={(on_merge) => set({ on_merge })}
        />
      </RuleRow>
      <DaysRule
        title="Delete inactive worktrees"
        text="Remove worktrees after their Sessions have been inactive for this many days. Branches and Session history are kept."
        value={rules.inactive_after_days}
        min={1}
        disabled={disabled}
        onChange={(inactive_after_days) => set({ inactive_after_days })}
      />
      <div className="px-5 py-3">
        <FoldTitle label="Advanced" folded={!advanced} onToggle={() => setAdvanced((now) => !now)}>
          <span className="text-xs font-semibold">Advanced</span>
        </FoldTitle>
      </div>
      {advanced && (
        <>
          <DaysRule
            title="Delete settled worktrees"
            text="Remove worktrees this many days after their Session settles. Set 0 days to remove them at the next cleanup. Branches and Session history are kept."
            value={rules.settled_after_days}
            min={0}
            disabled={disabled}
            onChange={(settled_after_days) => set({ settled_after_days })}
          />
          <RuleRow
            title="Delete unchanged worktrees"
            text="Remove worktrees of settled or archived Sessions with no commits beyond the default branch."
          >
            <Toggle
              label="Delete unchanged worktrees"
              checked={rules.unchanged}
              disabled={disabled}
              onChange={(unchanged) => set({ unchanged })}
            />
          </RuleRow>
          <RuleRow title="Keep worktrees with local changes" text={keep?.help ?? ''}>
            <select
              aria-label="Keep worktrees with local changes"
              value={rules.keep_when}
              disabled={disabled}
              onChange={(event) => set({ keep_when: event.target.value as KeepWhen })}
              className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-text"
            >
              {KEEP_WHEN_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </RuleRow>
        </>
      )}
    </div>
  );
}
