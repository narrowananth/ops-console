import { UsageRange } from '@ops-console/shared';

/** The ranges of Insights and Failures: what the console keeps in detail, 90 days at most. */
export const RUN_RANGES = [
  { id: UsageRange.Today, label: 'Today', phrase: 'today' },
  { id: UsageRange.Week, label: '7 days', phrase: 'in the last 7 days' },
  { id: UsageRange.Month, label: '30 days', phrase: 'in the last 30 days' },
  { id: UsageRange.Quarter, label: '90 days', phrase: 'in the last 90 days' },
] as const;

export type RunRange = (typeof RUN_RANGES)[number]['id'];

/** The range an address names; 7 days when it names none or one the page does not offer. */
export const rangeOf = (value: string | null): RunRange =>
  RUN_RANGES.find((one) => one.id === value)?.id ?? UsageRange.Week;

export const phraseOf = (range: RunRange) => RUN_RANGES.find((one) => one.id === range)?.phrase ?? '';

/** Today, 7, 30 or 90 days. */
export function RangePicker({ value, onChange }: { value: RunRange; onChange: (range: RunRange) => void }) {
  return (
    <fieldset aria-label="Range" className="m-0 flex gap-0.5 rounded-lg border-0 bg-neutral-200 p-0.75">
      {RUN_RANGES.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={`cursor-pointer rounded-md border-0 px-3 py-1 text-xs ${
            value === option.id ? 'bg-card font-bold text-text shadow-sm' : 'bg-transparent text-neutral-700'
          }`}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
