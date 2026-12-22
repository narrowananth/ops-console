import { AGENT_NAME, arrangeModels, type ModelPreferences, NO_MODEL_PREFERENCES } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Toggle } from '../components/ui/toggle';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { AGENTS, useModelOptions } from './options';

/**
 * Settings › Accounts › Models (t3code's provider Models section): search the models the pickers offer, star one to
 * list it first, hide one from the pickers, and move one up or down to set the order.
 */
export function ModelPreferencesSection() {
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const [query, setQuery] = useState('');
  const offered = useModelOptions(null, false).filter((one) => !one.disabled);
  const preferences = settings.data?.data.model_preferences ?? NO_MODEL_PREFERENCES;
  const save = (next: ModelPreferences) => patch.mutate({ model_preferences: next });
  const needle = query.trim().toLowerCase();

  return (
    <Section
      title="Models"
      sub="Starred models list first in the model picker; hidden ones leave it. Move a model up or down to set its place."
    >
      <div className="flex flex-col gap-3 px-5 py-4">
        <input
          type="search"
          aria-label="Filter models"
          placeholder="Filter models..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full max-w-80 rounded-md border border-divider bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400"
        />
        {patch.isError && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            Not saved: {patch.error.message}
          </p>
        )}
        {AGENTS.map((agent) => {
          // Hidden ones stay listed here, so they can be shown again.
          const mine = arrangeModels(
            offered.filter((one) => one.agent === agent),
            { ...preferences, hidden: [] },
          );
          const shown = needle ? mine.filter((one) => one.label.toLowerCase().includes(needle)) : mine;
          if (shown.length === 0) return null;
          const ids = mine.map((one) => one.value);
          const move = (id: string, step: 1 | -1) => {
            const at = ids.indexOf(id);
            const to = at + step;
            if (at < 0 || to < 0 || to >= ids.length) return;
            const order = [...ids];
            [order[at], order[to]] = [order[to] as string, order[at] as string];
            // Starred models keep their own order among themselves; the rest follow `order`.
            const favorites = preferences.favorites.filter((one) => !ids.includes(one));
            save({
              ...preferences,
              favorites: [...favorites, ...order.filter((one) => preferences.favorites.includes(one))],
              order: [...preferences.order.filter((one) => !ids.includes(one)), ...order],
            });
          };
          return (
            <div key={agent} className="flex flex-col gap-1">
              <div className="text-xs font-semibold text-neutral-700">{AGENT_NAME[agent]}</div>
              <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-lg border border-line p-0">
                {shown.map((one) => {
                  const favorite = preferences.favorites.includes(one.value);
                  const hidden = preferences.hidden.includes(one.value);
                  return (
                    <li key={one.value} className="flex items-center gap-2 px-3 py-1.5 text-[13px]">
                      <button
                        type="button"
                        aria-pressed={favorite}
                        aria-label={`${favorite ? 'Unstar' : 'Star'} ${one.label}`}
                        title={favorite ? 'Starred: lists first' : 'Star: list first'}
                        onClick={() =>
                          save({
                            ...preferences,
                            favorites: favorite
                              ? preferences.favorites.filter((id) => id !== one.value)
                              : [...preferences.favorites, one.value],
                          })
                        }
                        className={`cursor-pointer border-0 bg-transparent p-0 text-sm ${favorite ? 'text-accent' : 'text-neutral-500'}`}
                      >
                        {favorite ? '★' : '☆'}
                      </button>
                      <span className={`min-w-0 flex-1 truncate ${hidden ? 'text-neutral-600 line-through' : ''}`}>
                        {one.label}
                      </span>
                      <Button
                        variant="plain"
                        className="px-1.5 py-0.5 text-xs"
                        aria-label={`Move ${one.label} up`}
                        disabled={ids.indexOf(one.value) === 0}
                        onClick={() => move(one.value, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        variant="plain"
                        className="px-1.5 py-0.5 text-xs"
                        aria-label={`Move ${one.label} down`}
                        disabled={ids.indexOf(one.value) === ids.length - 1}
                        onClick={() => move(one.value, 1)}
                      >
                        ↓
                      </Button>
                      <Toggle
                        label={`Show ${one.label} in the picker`}
                        checked={!hidden}
                        onChange={(on) =>
                          save({
                            ...preferences,
                            hidden: on
                              ? preferences.hidden.filter((id) => id !== one.value)
                              : [...preferences.hidden, one.value],
                          })
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
