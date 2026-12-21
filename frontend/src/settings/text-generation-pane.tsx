import {
  TEXT_GENERATOR_PRESETS,
  type TextGeneration,
  type TextGenerator,
  type TextGeneratorModel,
  type TextGeneratorPreset,
  textGeneratorBaseUrlSchema,
  textGeneratorName,
  WritingStyle,
} from '@ops-console/shared';
import { type ReactNode, useId, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import {
  usePatchTextGeneration,
  useTextGeneration,
  useTextGeneratorAction,
  useTextGeneratorModels,
} from '../lib/text-generation-queries';

const DEFAULT = 'default';

const INPUT =
  'w-60 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

const SMALL = 'px-3 py-1.25 text-xs';

const STYLES: { value: WritingStyle; label: string; title: string }[] = [
  {
    value: WritingStyle.RepoConventions,
    label: 'Repository conventions',
    title: "Follows the Repo's recent commit subjects, pull request titles and AGENTS.md",
  },
  { value: WritingStyle.ConventionalCommits, label: 'Conventional commits', title: 'type(scope): description' },
  { value: WritingStyle.Custom, label: 'Custom', title: 'Your own instructions' },
];

/**
 * Settings › Text generation: the model API that writes Session titles, branch names, commit messages and pull request
 * text, or Default, which writes them as the console always has.
 */
export function TextGenerationPane() {
  const query = useTextGeneration();
  if (query.isPending) return <Empty>Loading text generators…</Empty>;
  if (query.isError) return <Empty>Could not read the text generators: {query.error.message}</Empty>;
  return (
    <div>
      <ChoiceSection state={query.data} />
      <GeneratorsSection generators={query.data.generators} />
    </div>
  );
}

function Row({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/** Which generator writes, and in what style. */
function ChoiceSection({ state }: { state: TextGeneration }) {
  const patch = usePatchTextGeneration();
  const [instructions, setInstructions] = useState(state.custom_instructions);
  const chosen = state.generators.find((one) => one.id === state.generator_id) ?? null;
  const setting = {
    generator_id: state.generator_id,
    style: state.style,
    custom_instructions: state.custom_instructions,
    source_control_generator_id: state.source_control_generator_id,
    title_instructions: state.title_instructions,
  };
  const options = [
    { value: DEFAULT, label: 'Default', description: "The console's own text, and the agent's Session title" },
    ...state.generators.map((one) => ({
      value: one.id,
      label: textGeneratorName(one),
      description: one.model ?? 'No model chosen',
      disabled: !one.enabled,
    })),
  ];
  return (
    <Section
      title="Text generation"
      sub="What writes Session titles, branch names, commit messages and pull request text. A generator is a model API: faster and cheaper than an agent run."
    >
      <div className="divide-y divide-line">
        <Row
          title="Text generator"
          text="Default keeps the console's own text. When the chosen generator is off or fails, Default writes instead."
        >
          <Dropdown
            label="Text generator"
            value={state.generator_id ?? DEFAULT}
            options={options}
            onChange={(value) => patch.mutate({ ...setting, generator_id: value === DEFAULT ? null : value })}
          />
        </Row>
        {chosen?.last_error && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
            Last try fell back to Default: {chosen.last_error}
          </p>
        )}
        <Row title="Writing style" text="How a generator words commit messages and pull requests.">
          <Segmented
            label="Writing style"
            hideLabel
            value={state.style}
            options={STYLES}
            onChange={(style) => patch.mutate({ ...setting, style })}
          />
        </Row>
        {state.style === WritingStyle.Custom && (
          <div className="flex flex-col gap-2 px-5 py-4">
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              Custom instructions
              <textarea
                value={instructions}
                rows={4}
                maxLength={20_000}
                onChange={(event) => setInstructions(event.target.value)}
                className="rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs font-normal outline-none focus:border-accent-400"
              />
            </label>
            <div>
              <Button
                className={SMALL}
                disabled={instructions === state.custom_instructions || patch.isPending}
                onClick={() => patch.mutate({ ...setting, custom_instructions: instructions })}
              >
                Save instructions
              </Button>
            </div>
          </div>
        )}
        {patch.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
            {patch.error.message}
          </p>
        )}
      </div>
    </Section>
  );
}

function GeneratorsSection({ generators }: { generators: TextGenerator[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <Section
      title="Generators"
      sub="API keys stay in the macOS Keychain and never come back to this page."
      aside={
        !adding && (
          <Button className={SMALL} onClick={() => setAdding(true)}>
            Add generator
          </Button>
        )
      }
    >
      <div className="divide-y divide-line">
        {adding && <AddGenerator onDone={() => setAdding(false)} />}
        {generators.length === 0 && !adding && (
          <Empty>No text generators. Default writes titles, branches, commits and pull request text.</Empty>
        )}
        {generators.map((generator) => (
          <GeneratorRow key={generator.id} generator={generator} />
        ))}
      </div>
    </Section>
  );
}

/** The model field: typed, or picked from the list Show models read. */
function ModelField({
  value,
  onChange,
  models,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  models: TextGeneratorModel[];
  label: string;
}) {
  const list = useId();
  return (
    <>
      <input
        aria-label={label}
        list={list}
        value={value}
        spellCheck={false}
        placeholder="Model, such as gpt-5-mini"
        onChange={(event) => onChange(event.target.value)}
        className={INPUT}
      />
      <datalist id={list}>
        {models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.name}
          </option>
        ))}
      </datalist>
    </>
  );
}

/** What Show models or Test answered, or why it failed. */
function Outcome({ models }: { models: ReturnType<typeof useTextGeneratorModels> }) {
  if (models.isPending) return <Spinner />;
  if (models.isError)
    return (
      <p role="alert" className="m-0 w-full text-xs text-accent-700">
        {models.error.message}
      </p>
    );
  if (!models.data) return null;
  return (
    <p role="status" className="m-0 w-full text-xs text-neutral-700">
      {models.data.tested_model
        ? `${models.data.tested_model} answered.`
        : `${models.data.models.length} models listed. Pick one in the model field.`}
    </p>
  );
}

function GeneratorRow({ generator }: { generator: TextGenerator }) {
  const action = useTextGeneratorAction();
  const models = useTextGeneratorModels();
  const [model, setModel] = useState(generator.model ?? '');
  const [key, setKey] = useState('');
  const name = textGeneratorName(generator);
  const listed = models.data?.models ?? [];
  const update = (input: Parameters<typeof action.mutate>[0]) => action.mutate(input);
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{name}</div>
          <div className="truncate font-mono text-xs text-neutral-700">{generator.base_url}</div>
        </div>
        <Toggle
          label={`Use ${name}`}
          checked={generator.enabled}
          onChange={(enabled) => update({ kind: 'update', id: generator.id, input: { enabled } })}
        />
        <Button
          className={SMALL}
          title="Remove it and delete its key from the Keychain"
          disabled={action.isPending}
          onClick={() => update({ kind: 'remove', id: generator.id })}
        >
          Remove
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ModelField label={`${name} model`} value={model} onChange={setModel} models={listed} />
        <Button
          className={SMALL}
          disabled={model.trim() === (generator.model ?? '') || action.isPending}
          onClick={() =>
            update({ kind: 'update', id: generator.id, input: { model: model.trim() === '' ? null : model.trim() } })
          }
        >
          Save model
        </Button>
        <Button
          className={SMALL}
          disabled={models.isPending}
          onClick={() => models.mutate({ id: generator.id, refresh: models.data !== undefined })}
        >
          {models.data ? 'Refresh models' : 'Show models'}
        </Button>
        <Button
          className={SMALL}
          title="Send one tiny request: proves the key, endpoint and model"
          disabled={models.isPending}
          onClick={() =>
            models.mutate({ id: generator.id, test: true, ...(model.trim() ? { model: model.trim() } : {}) })
          }
        >
          Test
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={`${name} API key`}
          type="password"
          autoComplete="off"
          value={key}
          placeholder={generator.has_key ? 'Saved in the Keychain' : 'API key'}
          onChange={(event) => setKey(event.target.value)}
          className={INPUT}
        />
        <Button
          className={SMALL}
          disabled={key.trim() === '' || action.isPending}
          onClick={() =>
            action.mutate(
              { kind: 'update', id: generator.id, input: { api_key: key.trim() } },
              { onSuccess: () => setKey('') },
            )
          }
        >
          Save key
        </Button>
        {generator.has_key && (
          <Button
            className={SMALL}
            disabled={action.isPending}
            onClick={() => update({ kind: 'update', id: generator.id, input: { api_key: '' } })}
          >
            Delete key
          </Button>
        )}
      </div>
      <Outcome models={models} />
      {generator.last_error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Last try failed: {generator.last_error}
        </p>
      )}
      {action.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
    </div>
  );
}

function AddGenerator({ onDone }: { onDone: () => void }) {
  const action = useTextGeneratorAction();
  const models = useTextGeneratorModels();
  const [preset, setPreset] = useState<TextGeneratorPreset>(TEXT_GENERATOR_PRESETS[0] as TextGeneratorPreset);
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const url = preset.base_url || baseUrl.trim();
  const urlOk = textGeneratorBaseUrlSchema.safeParse(url).success;
  const unsaved = {
    kind: preset.kind,
    base_url: url,
    ...(key.trim() ? { api_key: key.trim() } : {}),
  };
  return (
    <div className="flex flex-col gap-3 bg-surface/50 px-5 py-4">
      <Segmented
        label="Service"
        value={preset.id}
        options={TEXT_GENERATOR_PRESETS.map((one) => ({ value: one.id, label: one.label }))}
        onChange={(id) => setPreset(TEXT_GENERATOR_PRESETS.find((one) => one.id === id) ?? preset)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Label"
          value={label}
          placeholder="Label (optional)"
          onChange={(event) => setLabel(event.target.value)}
          className={INPUT}
        />
        {preset.id === 'custom' ? (
          <input
            aria-label="Base URL"
            value={baseUrl}
            spellCheck={false}
            placeholder="http://localhost:11434/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
            className={INPUT}
          />
        ) : (
          <span className="font-mono text-xs text-neutral-700">{preset.base_url}</span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="API key"
          type="password"
          autoComplete="off"
          value={key}
          placeholder={preset.id === 'custom' ? 'API key (optional)' : 'API key'}
          onChange={(event) => setKey(event.target.value)}
          className={INPUT}
        />
        <ModelField label="Model" value={model} onChange={setModel} models={models.data?.models ?? []} />
        <Button className={SMALL} disabled={!urlOk || models.isPending} onClick={() => models.mutate(unsaved)}>
          Show models
        </Button>
        <Button
          className={SMALL}
          disabled={!urlOk || models.isPending}
          onClick={() => models.mutate({ ...unsaved, test: true, ...(model.trim() ? { model: model.trim() } : {}) })}
        >
          Test
        </Button>
      </div>
      <Outcome models={models} />
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={!urlOk || action.isPending}
          title={urlOk ? undefined : 'An http or https URL with no user name, password, query or fragment'}
          onClick={() =>
            action.mutate(
              {
                kind: 'create',
                input: {
                  ...unsaved,
                  enabled: true,
                  ...(label.trim() ? { label: label.trim() } : {}),
                  ...(model.trim() ? { model: model.trim() } : {}),
                },
              },
              { onSuccess: onDone },
            )
          }
        >
          Save
        </Button>
        <Button className={SMALL} variant="plain" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {action.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
    </div>
  );
}
