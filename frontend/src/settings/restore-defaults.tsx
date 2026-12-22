import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { resettable, SETTINGS } from './registry';
import { useChangedSettings, useRestoreSettings } from './setting-values';
import { type SettingsTab, TABS } from './tabs';

const tabLabel = (tab: SettingsTab) => TABS.find((one) => one.id === tab)?.label ?? tab;

/**
 * Restore defaults, for one tab or for every tab (t3code's `useSettingsRestore`): asks first, listing each setting that
 * differs from its default, then puts them all back. A Repo's own settings stay; the Repo note resets those.
 */
export function RestoreDefaults({ tab }: { tab: SettingsTab | null }) {
  const changed = useChangedSettings();
  const restore = useRestoreSettings();
  const [asking, setAsking] = useState(false);
  const entries = SETTINGS.filter(
    (entry) => (tab === null || entry.tab === tab) && resettable(entry) && (entry.available?.() ?? true),
  ).filter(changed);
  const where = tab === null ? 'every tab' : tabLabel(tab);
  return (
    <>
      <Button
        className="px-3 py-1.25 text-xs"
        disabled={entries.length === 0 || restore.isPending}
        title={entries.length === 0 ? `Every setting on ${where} is at its default` : undefined}
        onClick={() => setAsking(true)}
      >
        {tab === null ? 'Restore all defaults' : 'Restore defaults'}
      </Button>
      {asking && (
        <ConfirmDialog
          title={tab === null ? 'Restore every setting?' : `Restore ${where} to its defaults?`}
          action="Restore defaults"
          pending={restore.isPending}
          error={restore.error?.message ?? null}
          onCancel={() => setAsking(false)}
          onConfirm={() => restore.mutate(entries, { onSuccess: () => setAsking(false) })}
        >
          <p className="m-0 mb-2">
            {entries.length === 1 ? 'This setting goes' : `These ${entries.length} settings go`} back to the default. A
            Repo's own settings stay.
          </p>
          <ul aria-label="Settings to restore" className="m-0 max-h-60 list-disc overflow-y-auto pl-5">
            {entries.map((entry) => (
              <li key={entry.id}>
                {entry.label}
                {tab === null && <span className="text-neutral-600"> · {tabLabel(entry.tab)}</span>}
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
