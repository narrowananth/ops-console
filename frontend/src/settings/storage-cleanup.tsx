import { useEffect, useRef, useState } from 'react';
import { Toggle } from '../components/ui/toggle';
import { useCleanupSettings, usePatchCleanupSettings } from '../lib/storage-cleanup-queries';
import { ManagedSetting } from './managed-setting';
import { SettingRow } from './setting-row';

/** A day count turned on and off. Turning it on opens a draft at 8 days, saved on Enter or when the field loses focus. */
export function DaysRule({
  title,
  text,
  value,
  min,
  onChange,
  disabled = false,
  setting,
}: {
  setting?: string | undefined;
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
    <SettingRow setting={setting} title={title} text={text}>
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
    </SettingRow>
  );
}

/** Settings › Storage & privacy › Cleanup rules: how long rotated logs and unused browser panel data stay. */
export function StorageCleanupRows() {
  const settings = useCleanupSettings();
  const patch = usePatchCleanupSettings();
  const storage = settings.data?.storage_cleanup;
  return (
    <ManagedSetting path="storage_cleanup" block>
      <DaysRule
        title="Delete old rotated logs"
        text="Rotated daemon trace files older than this go. The file being written stays."
        value={storage?.logs_after_days ?? null}
        min={1}
        disabled={!settings.data}
        onChange={(logs_after_days) => storage && patch.mutate({ storage_cleanup: { ...storage, logs_after_days } })}
      />
      <DaysRule
        title="Delete old browser data"
        text="A Session's browser panel data (cookies, cache, local storage) unused this long goes; its pages open signed out. A browser that is open keeps its data."
        value={storage?.browser_after_days ?? null}
        min={1}
        disabled={!settings.data}
        onChange={(browser_after_days) =>
          storage && patch.mutate({ storage_cleanup: { ...storage, browser_after_days } })
        }
      />
    </ManagedSetting>
  );
}
