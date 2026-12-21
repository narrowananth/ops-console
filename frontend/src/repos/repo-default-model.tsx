import type { Effort, Repo } from '@ops-console/shared';
import { EFFORTS, useModelOptions } from '../agents/options';
import { Dropdown } from '../components/ui/dropdown';
import { useRepoSessionDefaults, useSetRepoSessionDefaults } from '../lib/queries';

const INHERIT = 'inherit';

/**
 * A Repo card's Default model line (t3code's project default model): the model and effort a new Session in the Repo
 * starts with. Same as Settings follows Settings › Accounts' defaults.
 */
export function RepoDefaultModel({ repo }: { repo: Repo }) {
  const defaults = useRepoSessionDefaults(repo.id);
  const save = useSetRepoSessionDefaults(repo.id);
  const offered = useModelOptions(null, false).filter((one) => !one.disabled);
  if (defaults.isPending) return null;
  if (defaults.isError) return <div className="text-xs text-neutral-700">Could not read the Repo's default model.</div>;
  const { model, effort } = defaults.data;
  const picked = offered.find((one) => one.value === model);
  const efforts = EFFORTS.filter((one) => !picked || picked.efforts.includes(one.value));
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-neutral-700">New Sessions</span>
      <Dropdown
        label="Default model"
        caption=""
        compact
        value={model ?? INHERIT}
        options={[
          { value: INHERIT, label: 'Same as Settings', description: "Settings › Accounts' default model" },
          ...offered,
        ]}
        onChange={(next) =>
          save.mutate({ model: next === INHERIT ? null : next, effort: next === INHERIT ? null : effort })
        }
        className="w-48"
      />
      {model !== null && (
        <Dropdown<string>
          label="Default effort"
          caption=""
          compact
          value={effort ?? INHERIT}
          options={[{ value: INHERIT, label: 'Same as Settings' }, ...efforts]}
          onChange={(next) => save.mutate({ model, effort: next === INHERIT ? null : (next as Effort) })}
          className="w-36"
        />
      )}
      {save.error && (
        <span role="alert" className="text-accent-700">
          {save.error.message}
        </span>
      )}
    </div>
  );
}
