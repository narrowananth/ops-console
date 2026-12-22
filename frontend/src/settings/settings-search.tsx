import { useRef, useState } from 'react';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { type SettingEntry, searchSettings } from './registry';
import { TABS } from './tabs';

const tabLabel = (entry: SettingEntry) => TABS.find((one) => one.id === entry.tab)?.label ?? entry.tab;
const MAX_RESULTS = 12;

/**
 * Settings search: finds single settings by name, section, tab or a word about them, as t3code's settings search.
 * mod+F and `/` focus it on the Settings page; Arrow keys move through the hits, Enter opens one, Escape clears.
 */
export function SettingsSearch({ onPick }: { onPick: (entry: SettingEntry) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const hits = searchSettings(query).slice(0, MAX_RESULTS);
  const shortcut = useShortcutLabel('settings.search');
  useCommand('settings.search', () => {
    field.current?.focus();
    field.current?.select();
  });
  const pick = (entry: SettingEntry | undefined) => {
    if (!entry) return;
    setQuery('');
    setOpen(false);
    field.current?.blur();
    onPick(entry);
  };
  const shown = open && query.trim() !== '';
  return (
    <div className="relative w-72 max-w-full">
      <input
        ref={field}
        type="search"
        role="combobox"
        aria-label="Search settings"
        aria-expanded={shown}
        aria-controls="settings-search-results"
        aria-activedescendant={shown && hits[active] ? `settings-hit-${hits[active].id}` : undefined}
        placeholder={shortcut ? `Search settings (${shortcut})` : 'Search settings'}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (hits.length === 0) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive((now) => (now + step + hits.length) % hits.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            pick(hits[active]);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            if (query) setQuery('');
            else field.current?.blur();
          }
        }}
        className="w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs text-text outline-none focus:border-accent-400"
      />
      {shown && (
        <div
          id="settings-search-results"
          role="listbox"
          aria-label="Settings found"
          className="absolute top-full right-0 left-0 z-30 mt-1 max-h-96 overflow-y-auto rounded-lg border border-line bg-card p-1 shadow-lg"
        >
          {hits.length === 0 ? (
            <div className="px-3 py-2 text-xs text-neutral-700">No setting matches “{query.trim()}”.</div>
          ) : (
            hits.map((entry, at) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the field moves through the hits by arrow keys
              // biome-ignore lint/a11y/useFocusableInteractive: the field holds focus (aria-activedescendant)
              <div
                key={entry.id}
                id={`settings-hit-${entry.id}`}
                role="option"
                aria-selected={at === active}
                // Before the field's blur closes the list.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
                onMouseEnter={() => setActive(at)}
                className={`cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] ${at === active ? 'bg-neutral-200' : ''}`}
              >
                <div className="truncate">{entry.label}</div>
                <div className="truncate text-xs text-neutral-700">
                  {tabLabel(entry)} › {entry.section}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
