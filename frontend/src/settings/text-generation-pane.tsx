import {
  AGENT_NAME,
  type PutRepoTextGeneration,
  type RepoTextGeneration,
  TEXT_GENERATOR_PRESETS,
  type TextGeneration,
  type TextGenerator,
  TextGeneratorKind,
  type TextGeneratorModel,
  type TextGeneratorPreset,
  textGeneratorBaseUrlSchema,
  textGeneratorName,
  WritingStyle,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { useAgentAccounts, useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import {
  usePatchTextGeneration,
  usePutRepoTextGeneration,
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

const CONSOLE = 'console';
const INHERIT = 'inherit';
const SAME = 'same';
const TEXTAREA =
  'rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs font-normal outline-none focus:border-accent-400';

/**
 * Which generator writes, in what style, and with which Session title instructions: for the console, or as a Repo's own
 * override. A Repo's field left on Inherit takes the console's (Repo › console › default, as t3code's project scope).
 */
function ChoiceSection({ state }: { state: TextGeneration }) {
  const repos = ascending(useRepos().data?.data ?? [], (repo) => repo.name);
  const [scope, setScope] = useState<string>(CONSOLE);
  const repo = scope === CONSOLE ? null : (repos.find((one) => one.id === scope) ?? null);
  const own = repo === null ? null : (state.repos.find((one) => one.repo_id === repo.id) ?? null);
  const overridden = new Set(state.repos.map((one) => one.repo_id));
  return (
    <Section
      title="Text generation"
      sub="What writes Session titles, branch names, commit messages and pull request text. A generator is a model API, or a signed-in Agent account through the Console relay: faster and cheaper than an agent run."
      aside={
        <Dropdown
          className="min-w-40"
          label="Applying settings for"
          value={repo === null ? CONSOLE : repo.id}
          options={[
            { value: CONSOLE, label: 'Every Repo', description: "The console's settings" },
            ...repos.map((one) => ({
              value: one.id,
              label: one.name,
              description: overridden.has(one.id) ? 'Has settings of its own' : 'Inherits every setting',
            })),
          ]}
          onChange={setScope}
        />
      }
    >
      {repo === null ? (
        <ConsoleChoices key="console" state={state} />
      ) : (
        <RepoChoices key={repo.id} state={state} repoId={repo.id} repoName={repo.name} own={own} />
      )}
    </Section>
  );
}

function generatorOptions(state: TextGeneration) {
  return state.generators.map((one) => ({
    value: one.id,
    label: textGeneratorName(one),
    description: one.model ?? 'No model chosen',
    disabled: !one.enabled,
  }));
}

function generatorLabel(state: TextGeneration, id: string | null): string {
  if (id === null || id === DEFAULT) return 'Default';
  const found = state.generators.find((one) => one.id === id);
  return found ? textGeneratorName(found) : 'Default';
}

/** A textarea saved with its own button, and Reset when it holds anything. */
function InstructionsField({
  label,
  hint,
  saved,
  placeholder,
  busy,
  onSave,
}: {
  label: string;
  hint: string;
  saved: string;
  placeholder?: string;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(saved);
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        {label}
        <span className="text-xs font-normal text-neutral-700">{hint}</span>
        <textarea
          value={value}
          rows={3}
          maxLength={20_000}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          className={TEXTAREA}
        />
      </label>
      <div className="flex gap-2">
        <Button className={SMALL} disabled={value === saved || busy} onClick={() => onSave(value)}>
          Save {label.toLowerCase()}
        </Button>
        {saved !== '' && (
          <Button
            className={SMALL}
            variant="plain"
            disabled={busy}
            onClick={() => {
              setValue('');
              onSave('');
            }}
          >
            Reset
          </Button>
        )}
      </div>
    </div>
  );
}

function ConsoleChoices({ state }: { state: TextGeneration }) {
  const patch = usePatchTextGeneration();
  const chosen = state.generators.find((one) => one.id === state.generator_id) ?? null;
  const setting = {
    generator_id: state.generator_id,
    style: state.style,
    custom_instructions: state.custom_instructions,
    source_control_generator_id: state.source_control_generator_id,
    title_instructions: state.title_instructions,
    transcript_instructions: state.transcript_instructions,
  };
  return (
    <div className="divide-y divide-line">
      <Row
        title="Text generator"
        text="Writes Session titles, and the rest unless Source control says otherwise. Default keeps the console's own text. When the chosen generator is off or fails, Default writes instead."
      >
        <Dropdown
          className="min-w-40"
          label="Text generator"
          value={state.generator_id ?? DEFAULT}
          options={[
            { value: DEFAULT, label: 'Default', description: "The console's own text, and the agent's Session title" },
            ...generatorOptions(state),
          ]}
          onChange={(value) => patch.mutate({ ...setting, generator_id: value === DEFAULT ? null : value })}
        />
      </Row>
      {chosen?.last_error && (
        <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
          Last try fell back to Default: {chosen.last_error}
        </p>
      )}
      <Row title="Source control" text="What writes commit messages, branch names and pull request text.">
        <Dropdown
          className="min-w-40"
          label="Source control generator"
          value={state.source_control_generator_id ?? SAME}
          options={[
            { value: SAME, label: 'Same as titles', description: generatorLabel(state, state.generator_id) },
            { value: DEFAULT, label: 'Default', description: "The console's own text" },
            ...generatorOptions(state),
          ]}
          onChange={(value) => patch.mutate({ ...setting, source_control_generator_id: value === SAME ? null : value })}
        />
      </Row>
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
        <InstructionsField
          label="Custom instructions"
          hint="How commit messages and pull requests are worded."
          saved={state.custom_instructions}
          busy={patch.isPending}
          onSave={(custom_instructions) => patch.mutate({ ...setting, custom_instructions })}
        />
      )}
      <InstructionsField
        label="Session title instructions"
        hint="How a generator titles Sessions, such as their language, length or a prefix. They win over the built-in rules."
        placeholder="Titles in French, at most four words."
        saved={state.title_instructions}
        busy={patch.isPending}
        onSave={(title_instructions) => patch.mutate({ ...setting, title_instructions })}
      />
      <InstructionsField
        label="Transcript cleanup instructions"
        hint="How Clean up transcript tidies dictated text in the composer. Empty keeps the built-in rules: punctuation, fillers and spoken corrections, nothing reworded."
        placeholder="Keep British spelling."
        saved={state.transcript_instructions}
        busy={patch.isPending}
        onSave={(transcript_instructions) => patch.mutate({ ...setting, transcript_instructions })}
      />
      {patch.isError && (
        <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
          {patch.error.message}
        </p>
      )}
    </div>
  );
}

/** A Repo's override: each field on Inherit or a value of its own, and Reset all. */
function RepoChoices({
  state,
  repoId,
  repoName,
  own,
}: {
  state: TextGeneration;
  repoId: string;
  repoName: string;
  own: RepoTextGeneration | null;
}) {
  const put = usePutRepoTextGeneration();
  const current: PutRepoTextGeneration = {
    generator_id: own?.generator_id ?? null,
    source_control_generator_id: own?.source_control_generator_id ?? null,
    style: own?.style ?? null,
    custom_instructions: own?.custom_instructions ?? null,
    title_instructions: own?.title_instructions ?? null,
  };
  const save = (change: PutRepoTextGeneration) => put.mutate({ repoId, input: { ...current, ...change } });
  const style = current.style ?? state.style;
  const inherit = (text: string) => ({ value: INHERIT, label: 'Inherit', description: text });
  return (
    <div className="divide-y divide-line">
      <Row title={`${repoName}'s own settings`} text="A setting left on Inherit follows the console's.">
        <Button
          className={SMALL}
          disabled={own === null || put.isPending}
          onClick={() => put.mutate({ repoId, input: null })}
        >
          Reset all
        </Button>
      </Row>
      <Row
        title="Text generator"
        text="Writes this Repo's Session titles, and the rest unless Source control says otherwise."
      >
        <Dropdown
          className="min-w-40"
          label="Text generator"
          value={current.generator_id ?? INHERIT}
          options={[
            inherit(generatorLabel(state, state.generator_id)),
            { value: DEFAULT, label: 'Default', description: "The console's own text" },
            ...generatorOptions(state),
          ]}
          onChange={(value) => save({ generator_id: value === INHERIT ? null : value })}
        />
      </Row>
      <Row title="Source control" text="What writes this Repo's commit messages, branch names and pull request text.">
        <Dropdown
          className="min-w-40"
          label="Source control generator"
          value={current.source_control_generator_id ?? INHERIT}
          options={[
            inherit(
              state.source_control_generator_id === null
                ? 'Same as titles'
                : generatorLabel(state, state.source_control_generator_id),
            ),
            { value: DEFAULT, label: 'Default', description: "The console's own text" },
            ...generatorOptions(state),
          ]}
          onChange={(value) => save({ source_control_generator_id: value === INHERIT ? null : value })}
        />
      </Row>
      <Row title="Writing style" text="How a generator words this Repo's commit messages and pull requests.">
        <Segmented
          label="Writing style"
          hideLabel
          value={current.style ?? INHERIT}
          options={[{ value: INHERIT, label: 'Inherit', title: "The console's style" }, ...STYLES]}
          onChange={(value) => save({ style: value === INHERIT ? null : (value as WritingStyle) })}
        />
      </Row>
      {style === WritingStyle.Custom && (
        <InheritedInstructions
          key={`custom:${current.custom_instructions ?? ''}:${current.custom_instructions === null}`}
          label="Custom instructions"
          inherited={state.custom_instructions}
          own={current.custom_instructions ?? null}
          busy={put.isPending}
          onSave={(custom_instructions) => save({ custom_instructions })}
        />
      )}
      <InheritedInstructions
        key={`title:${current.title_instructions ?? ''}:${current.title_instructions === null}`}
        label="Session title instructions"
        inherited={state.title_instructions}
        own={current.title_instructions ?? null}
        busy={put.isPending}
        onSave={(title_instructions) => save({ title_instructions })}
      />
      {put.isError && (
        <p role="alert" className="m-0 px-5 py-3 text-xs text-accent-700">
          {put.error.message}
        </p>
      )}
    </div>
  );
}

/** Instructions a Repo inherits until it saves its own; Inherit drops them again. */
function InheritedInstructions({
  label,
  inherited,
  own,
  busy,
  onSave,
}: {
  label: string;
  inherited: string;
  own: string | null;
  busy: boolean;
  onSave: (value: string | null) => void;
}) {
  const [value, setValue] = useState(own ?? inherited);
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        {label}
        <span className="text-xs font-normal text-neutral-700">
          {own === null ? "Inherits the console's. Saving makes them this Repo's own." : "This Repo's own."}
        </span>
        <textarea
          value={value}
          rows={3}
          maxLength={20_000}
          onChange={(event) => setValue(event.target.value)}
          className={TEXTAREA}
        />
      </label>
      <div className="flex gap-2">
        <Button className={SMALL} disabled={value === (own ?? inherited) || busy} onClick={() => onSave(value)}>
          Save {label.toLowerCase()}
        </Button>
        {own !== null && (
          <Button
            className={SMALL}
            variant="plain"
            disabled={busy}
            onClick={() => {
              setValue(inherited);
              onSave(null);
            }}
          >
            Inherit
          </Button>
        )}
      </div>
    </div>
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
  // A typed model no list has yet still shows as picked.
  const options =
    models.some((model) => model.id === value) || value === '' ? models : [...models, { id: value, name: value }];
  return (
    <Dropdown
      label={label}
      className="min-w-0 flex-1"
      listClassName="w-80"
      searchable
      placeholder="Model, such as gpt-5-mini"
      value={value}
      onChange={onChange}
      options={options.map((model) => ({
        value: model.id,
        label: model.id,
        description: model.name === model.id ? undefined : model.name,
      }))}
      create={{ label: (name) => `Use “${name}”`, describe: 'A model the list does not show', onCreate: onChange }}
    />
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
  const onAccount = generator.kind === TextGeneratorKind.AgentAccount;
  const accounts = useAgentAccounts().data?.data ?? [];
  const account = onAccount ? accounts.find((one) => one.id === generator.account_id) : undefined;
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{name}</div>
          <div className="truncate font-mono text-xs text-neutral-700">
            {onAccount
              ? account
                ? `${AGENT_NAME[account.agent]} account ${account.label}, through the Console relay`
                : 'Its Agent account was removed'
              : generator.base_url}
          </div>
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
      {!onAccount && (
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
      )}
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
  const accounts = (useAgentAccounts().data?.data ?? []).filter((one) => one.signed_in);
  const [accountId, setAccountId] = useState('');
  const onAccount = preset.kind === TextGeneratorKind.AgentAccount;
  const url = preset.base_url || baseUrl.trim();
  const urlOk = onAccount ? accountId !== '' : textGeneratorBaseUrlSchema.safeParse(url).success;
  const unsaved = onAccount
    ? { account_id: accountId }
    : { kind: preset.kind, base_url: url, ...(key.trim() ? { api_key: key.trim() } : {}) };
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
        {onAccount ? (
          <Dropdown
            className="min-w-40"
            label="Agent account"
            placeholder={accounts.length === 0 ? 'No signed-in Agent account' : 'Pick an Agent account'}
            value={accountId}
            options={accounts.map((one) => ({
              value: one.id,
              label: one.label,
              description: AGENT_NAME[one.agent],
            }))}
            onChange={setAccountId}
          />
        ) : preset.id === 'custom' ? (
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
        {!onAccount && (
          <input
            aria-label="API key"
            type="password"
            autoComplete="off"
            value={key}
            placeholder={preset.id === 'custom' ? 'API key (optional)' : 'API key'}
            onChange={(event) => setKey(event.target.value)}
            className={INPUT}
          />
        )}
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
          title={
            urlOk
              ? undefined
              : onAccount
                ? 'Pick an Agent account'
                : 'An http or https URL with no user name, password, query or fragment'
          }
          onClick={() =>
            action.mutate(
              {
                kind: 'create',
                input: {
                  ...('account_id' in unsaved ? { kind: TextGeneratorKind.AgentAccount, ...unsaved } : unsaved),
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
