import {
  ACCENT_COLOR,
  ACCENT_SWATCHES,
  ACCOUNT_VARIABLE_NAME,
  AGENT_NAME,
  Agent,
  CHECK_TIMEOUT_MAX_S,
  CHECK_TIMEOUT_MIN_S,
  type ClaudeAccount,
  type Effort,
  ENDPOINT_AGENTS,
  EndpointAuth,
  endpointBaseUrlSchema,
  MODEL_PREFIX,
  PROGRAM_AGENTS,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AccountBadge, accountName } from '../components/ui/account-badge';
import { AgentBadge } from '../components/ui/agent-badge';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { CloseIcon } from '../components/ui/icons';
import { ManagedNote } from '../components/ui/managed-note';
import { Toggle } from '../components/ui/toggle';
import { useAccountSettings, usePolicy } from '../lib/queries';
import { EFFORTS, FALLBACK_EFFORTS } from './options';

const SMALL = 'px-3 py-1.25 text-xs';
const FIELD =
  'min-w-0 rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';
const NONE = "None. The account uses the agent's defaults.";
/** What a secret's value shows: never the value itself (ADR 0004). */
const MASKED = '••••••';

type Settings = ReturnType<typeof useAccountSettings>;

/**
 * The organization whose Managed policy locks `field` (`program`, `launch_args`, `variables.<NAME>`) on the account's
 * agent; null when the operator sets it.
 */
function useLockedBy(account: ClaudeAccount, field: string): string | null {
  const policy = usePolicy().data;
  const locked = policy?.limits.locked_account_fields[account.agent] ?? [];
  return policy?.organization && locked.includes(field) ? policy.organization : null;
}

/** A section of the panel: its title, what it does, its body, and its own save error beside it. */
function Part({
  title,
  sub,
  error,
  managedBy = null,
  children,
}: {
  title: string;
  sub: string;
  error: Error | null;
  /** The organization whose Managed policy locks the section. */
  managedBy?: string | null;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-line px-5 py-4">
      <div className="flex items-center gap-2">
        <h3 className="m-0 flex-1 text-[13px] font-semibold">{title}</h3>
        {managedBy !== null && <ManagedNote organization={managedBy} />}
      </div>
      <p className="m-0 text-xs text-neutral-700">{sub}</p>
      {children}
      {error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {error.message}
        </p>
      )}
    </section>
  );
}

/** Program: an absolute path to the agent's CLI; empty runs the one on the login PATH. */
function ProgramPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const saved = account.settings.program;
  const [program, setProgram] = useState(saved ?? '');
  const save = settings.program;
  const typed = program.trim();
  const lockedBy = useLockedBy(account, 'program');
  return (
    <Part
      title="Program"
      sub={`The ${AGENT_NAME[account.agent]} CLI this account runs, by its absolute path. Empty runs ${PROGRAM_REPLACES[account.agent] ?? 'the Claude Code the console ships, which harness agents run on'}.`}
      error={save.error}
      managedBy={lockedBy}
    >
      <div className="flex gap-2">
        <input
          aria-label="Program"
          disabled={lockedBy !== null}
          className={`${FIELD} flex-1 font-mono disabled:opacity-60`}
          spellCheck={false}
          placeholder={`/usr/local/bin/${account.agent === Agent.Cursor ? 'cursor-agent' : account.agent === Agent.Codex ? 'codex' : 'claude'}`}
          value={program}
          onChange={(event) => setProgram(event.target.value)}
        />
        <Button
          variant="primary"
          className={SMALL}
          disabled={lockedBy !== null || save.isPending || typed === (saved ?? '')}
          onClick={() => save.mutate(typed === '' ? null : typed)}
        >
          {save.isPending && <Spinner />}
          Save
        </Button>
        {saved !== null && lockedBy === null && (
          <Button
            className={SMALL}
            disabled={save.isPending}
            onClick={() => save.mutate(null, { onSuccess: () => setProgram('') })}
          >
            Clear
          </Button>
        )}
      </div>
    </Part>
  );
}

/** Display name and Accent colour: how the account shows in the console, nothing it runs with. */
function IdentityPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const saved = account.settings;
  const [name, setName] = useState(saved.display_name ?? '');
  const [color, setColor] = useState(saved.accent_color ?? '');
  const save = settings.identity;
  const typedName = name.trim();
  const typedColor = color.trim().toLowerCase();
  const colorValid = typedColor === '' || ACCENT_COLOR.test(typedColor);
  const changed = typedName !== (saved.display_name ?? '') || typedColor !== (saved.accent_color ?? '');
  return (
    <Part
      title="Name and colour"
      sub="How this account shows on its card, in pickers and on Usage. Empty keeps its email and the colour Usage gives it."
      error={save.error}
    >
      <div className="flex items-center gap-2">
        <AccountBadge
          account={{
            label: account.label,
            settings: {
              ...saved,
              display_name: typedName || null,
              accent_color: colorValid && typedColor ? typedColor : null,
            },
          }}
        />
        <input
          aria-label="Display name"
          className={`${FIELD} flex-1`}
          maxLength={60}
          placeholder={account.label}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <fieldset aria-label="Accent colour" className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0">
        {ACCENT_SWATCHES.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-pressed={typedColor === swatch}
            aria-label={swatch}
            onClick={() => setColor(swatch)}
            className={`size-5 cursor-pointer rounded-full border-2 ${typedColor === swatch ? 'border-text' : 'border-transparent'}`}
            style={{ backgroundColor: swatch }}
          />
        ))}
        <input
          aria-label="Accent colour as #RRGGBB"
          aria-invalid={!colorValid}
          className={`${FIELD} w-24 font-mono`}
          spellCheck={false}
          placeholder="#RRGGBB"
          value={color}
          onChange={(event) => setColor(event.target.value)}
        />
      </fieldset>
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={save.isPending || !colorValid || !changed}
          onClick={() =>
            save.mutate({
              display_name: typedName === '' ? null : typedName,
              accent_color: typedColor === '' ? null : typedColor,
            })
          }
        >
          {save.isPending && <Spinner />}
          Save
        </Button>
        {(saved.display_name !== null || saved.accent_color !== null) && (
          <Button
            className={SMALL}
            disabled={save.isPending}
            onClick={() =>
              save.mutate(
                { display_name: null, accent_color: null },
                {
                  onSuccess: () => {
                    setName('');
                    setColor('');
                  },
                },
              )
            }
          >
            Reset
          </Button>
        )}
      </div>
      {!colorValid && <p className="m-0 text-xs text-accent-700">A colour as #RRGGBB, such as #30a46c.</p>}
    </Part>
  );
}

/** Launch arguments: added to the agent's CLI at every run of this account. */
function LaunchArgsPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const saved = account.settings.launch_args;
  const [args, setArgs] = useState(saved ?? '');
  const save = settings.identity;
  const typed = args.trim();
  const lockedBy = useLockedBy(account, 'launch_args');
  return (
    <Part
      title="Launch arguments"
      sub={`Added to ${AGENT_NAME[account.agent]}'s CLI at every run, split as a shell splits them. Flags the console sets itself are refused.`}
      error={save.error}
      managedBy={lockedBy}
    >
      <div className="flex gap-2">
        <input
          aria-label="Launch arguments"
          disabled={lockedBy !== null}
          className={`${FIELD} flex-1 font-mono disabled:opacity-60`}
          spellCheck={false}
          placeholder={LAUNCH_ARGS_HINT[account.agent] ?? '--flag value'}
          value={args}
          onChange={(event) => setArgs(event.target.value)}
        />
        <Button
          variant="primary"
          className={SMALL}
          disabled={lockedBy !== null || save.isPending || typed === (saved ?? '')}
          onClick={() => save.mutate({ launch_args: typed === '' ? null : typed })}
        >
          {save.isPending && <Spinner />}
          Save
        </Button>
        {saved !== null && lockedBy === null && (
          <Button
            className={SMALL}
            disabled={save.isPending}
            onClick={() => save.mutate({ launch_args: null }, { onSuccess: () => setArgs('') })}
          >
            Clear
          </Button>
        )}
      </div>
    </Part>
  );
}

/**
 * Custom endpoint: the API this account's runs reach, always through the Console relay (ADR 0005). The key goes to the
 * Keychain and never comes back.
 */
function EndpointPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const saved = account.settings.endpoint;
  const [base, setBase] = useState(saved?.base_url ?? '');
  const [auth, setAuth] = useState<EndpointAuth>(saved?.auth ?? ENDPOINT_DEFAULT_AUTH[account.agent]);
  const [key, setKey] = useState('');
  const save = settings.endpoint;
  const typed = base.trim().replace(/\/+$/, '');
  const valid = endpointBaseUrlSchema.safeParse(typed).success;
  const changed = typed !== (saved?.base_url ?? '') || auth !== saved?.auth || key.trim() !== '';
  return (
    <Part
      title="Custom endpoint"
      sub={`An API this account's runs reach in place of ${AGENT_NAME[account.agent]}'s own service, ${ENDPOINT_SHAPE[account.agent] ?? ''}. Runs go through the Console relay, which adds the key; with an endpoint the account needs no sign-in.`}
      error={save.error}
    >
      <input
        aria-label="Endpoint base URL"
        className={`${FIELD} font-mono`}
        spellCheck={false}
        placeholder={ENDPOINT_PLACEHOLDER[account.agent] ?? 'https://llm.example.com/v1'}
        value={base}
        onChange={(event) => setBase(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Dropdown
          label="How the endpoint takes its key"
          className="w-52"
          value={auth}
          onChange={setAuth}
          options={[
            { value: EndpointAuth.ApiKey, label: 'x-api-key header' },
            { value: EndpointAuth.Bearer, label: 'Authorization: Bearer' },
          ]}
        />
        <input
          aria-label="Endpoint key"
          type="password"
          autoComplete="off"
          className={`${FIELD} flex-1`}
          placeholder={saved?.has_key ? `${MASKED} saved in the Keychain` : 'Key (optional)'}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={save.isPending || !valid || !changed}
          onClick={() =>
            save.mutate(
              { base_url: typed, auth, ...(key.trim() ? { api_key: key.trim() } : {}) },
              { onSuccess: () => setKey('') },
            )
          }
        >
          {save.isPending && <Spinner />}
          Save
        </Button>
        {saved !== null && (
          <Button
            className={SMALL}
            disabled={save.isPending}
            onClick={() => save.mutate(null, { onSuccess: () => setBase('') })}
          >
            Remove
          </Button>
        )}
      </div>
      {typed !== '' && !valid && (
        <p className="m-0 text-xs text-accent-700">
          An http or https URL with no user name, password, query or fragment.
        </p>
      )}
      {saved?.base_url.startsWith('http:') && !/^http:\/\/(127\.|localhost|\[::1\])/.test(saved.base_url) && (
        <p className="m-0 text-xs text-accent-700">
          This endpoint is plain HTTP: its key crosses the network unencrypted.
        </p>
      )}
    </Part>
  );
}

const LAUNCH_ARGS_HINT: Partial<Record<Agent, string>> = {
  [Agent.Claude]: '--chrome',
  [Agent.Codex]: '--listen stdio://',
};

const ENDPOINT_SHAPE: Partial<Record<Agent, string>> = {
  [Agent.Claude]: "one that speaks Anthropic's Messages API",
  [Agent.Codex]: "one that speaks OpenAI's Responses API",
  [Agent.DeepSeek]: 'one that speaks the OpenAI chat completions API',
};

const ENDPOINT_PLACEHOLDER: Partial<Record<Agent, string>> = {
  [Agent.Claude]: 'https://gateway.example.com',
  [Agent.Codex]: 'https://llm.example.com/v1',
  [Agent.DeepSeek]: 'https://api.deepseek.com',
};

const ENDPOINT_DEFAULT_AUTH: Record<Agent, EndpointAuth> = Object.fromEntries(
  Object.values(Agent).map((agent) => [agent, agent === Agent.Claude ? EndpointAuth.ApiKey : EndpointAuth.Bearer]),
) as Record<Agent, EndpointAuth>;

/** What a Program replaces, by agent, for the Program field's line. */
const PROGRAM_REPLACES: Partial<Record<Agent, string>> = {
  [Agent.Claude]: 'the Claude Code the console ships',
  [Agent.Codex]: 'the Codex CLI the console pins',
  [Agent.Cursor]: 'cursor-agent from your login PATH',
};

/** Check timeout: whole seconds from 5 to 300; empty keeps each check's own wait. */
function TimeoutPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const saved = account.settings.check_timeout_s;
  const [seconds, setSeconds] = useState(saved === null ? '' : String(saved));
  const save = settings.timeout;
  const typed = seconds.trim() === '' ? null : Number(seconds);
  const valid =
    typed === null || (Number.isInteger(typed) && typed >= CHECK_TIMEOUT_MIN_S && typed <= CHECK_TIMEOUT_MAX_S);
  return (
    <Part
      title="Check timeout"
      sub="How long the console waits on this account's usage read, sign-in check and model list. Empty keeps each check's own wait."
      error={save.error}
    >
      <div className="flex items-center gap-2">
        <input
          aria-label="Check timeout"
          type="number"
          min={CHECK_TIMEOUT_MIN_S}
          max={CHECK_TIMEOUT_MAX_S}
          className={`${FIELD} w-24`}
          value={seconds}
          onChange={(event) => setSeconds(event.target.value)}
        />
        <span className="text-xs text-neutral-700">seconds</span>
        <Button
          variant="primary"
          className={SMALL}
          disabled={save.isPending || !valid || typed === saved}
          onClick={() => save.mutate(typed)}
        >
          {save.isPending && <Spinner />}
          Save
        </Button>
      </div>
      {!valid && (
        <p className="m-0 text-xs text-accent-700">
          A whole number from {CHECK_TIMEOUT_MIN_S} to {CHECK_TIMEOUT_MAX_S}, or empty.
        </p>
      )}
    </Part>
  );
}

type CustomModel = ClaudeAccount['settings']['models'][number];

/**
 * Custom models: ids the agent takes that the console does not list. Each row's efforts toggle; every change saves the
 * whole list. An id is typed as the agent takes it, without the console's prefix.
 */
function ModelsPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const models = account.settings.models;
  const save = settings.models;
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const offered = FALLBACK_EFFORTS[account.agent];
  const prefix = MODEL_PREFIX[account.agent] ?? '';
  const body = (list: CustomModel[]) =>
    list.map((one) => ({
      id: one.id,
      name: one.name,
      efforts: one.efforts.length === offered.length ? null : one.efforts,
    }));
  const toggle = (model: CustomModel, effort: Effort) => {
    const has = model.efforts.includes(effort);
    const efforts = has ? model.efforts.filter((one) => one !== effort) : [...model.efforts, effort];
    if (efforts.length === 0) return;
    save.mutate(body(models.map((one) => (one.id === model.id ? { ...one, efforts } : one))));
  };
  return (
    <Part
      title="Custom models"
      sub={`Model ids ${AGENT_NAME[account.agent]} takes that the console does not list. They show in the model picker, tagged Custom, and a Session on one runs only on accounts that list it.`}
      error={save.error}
    >
      {models.length === 0 ? (
        <p className="m-0 text-xs text-neutral-700">{NONE}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {models.map((model) => (
            <li key={model.id} aria-label={model.id} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[13px]">{model.id.slice(prefix.length)}</span>
              {model.name && <span className="text-xs text-neutral-700">{model.name}</span>}
              {offered.length > 1 && (
                <span className="flex gap-1">
                  {EFFORTS.filter((one) => offered.includes(one.value)).map((one) => {
                    const on = model.efforts.includes(one.value);
                    return (
                      <button
                        key={one.value}
                        type="button"
                        aria-pressed={on}
                        title={`${on ? 'Offered' : 'Not offered'}: ${one.description}`}
                        disabled={save.isPending}
                        onClick={() => toggle(model, one.value)}
                        className={`cursor-pointer rounded-full border px-2 text-xs ${on ? 'border-accent-400 bg-accent-100 text-accent-700' : 'border-divider bg-transparent text-neutral-700'}`}
                      >
                        {one.label}
                      </button>
                    );
                  })}
                </span>
              )}
              <Button
                className={`${SMALL} ml-auto`}
                disabled={save.isPending}
                onClick={() => save.mutate(body(models.filter((one) => one.id !== model.id)))}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="Model id"
          className={`${FIELD} flex-1 font-mono`}
          spellCheck={false}
          placeholder="Model id"
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        <input
          aria-label="Model name"
          className={`${FIELD} flex-1`}
          placeholder="Name (optional)"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button
          className={SMALL}
          disabled={save.isPending || id.trim() === ''}
          onClick={() =>
            save.mutate(
              [...body(models), { id: id.trim(), name: name.trim() === '' ? null : name.trim(), efforts: null }],
              {
                onSuccess: () => {
                  setId('');
                  setName('');
                },
              },
            )
          }
        >
          Add model
        </Button>
      </div>
    </Part>
  );
}

type Variable = ClaudeAccount['settings']['variables'][number];

/**
 * One Environment variable. A plain value shows as typed and saves in place. A secret's never comes back: it shows
 * masked, with Replace. Turning a secret plain asks for a new value, since the old one stays in the Keychain.
 */
function VariableRow({
  account,
  variable,
  settings,
}: {
  account: ClaudeAccount;
  variable: Variable;
  settings: Settings;
}) {
  const lockedBy = useLockedBy(account, `variables.${variable.name}`);
  const [value, setValue] = useState(variable.value ?? '');
  // Replacing: the value is typed again, to keep secret (`true`) or to make plain (`false`).
  const [replacing, setReplacing] = useState<boolean | null>(null);
  const put = settings.variable;
  const remove = settings.deleteVariable;
  const busy = lockedBy !== null || put.isPending || remove.isPending;
  const send = (secret: boolean) =>
    put.mutate({ name: variable.name, value, secret }, { onSuccess: () => setReplacing(null) });
  useEffect(() => {
    if (replacing === null) setValue(variable.value ?? '');
  }, [variable.value, replacing]);
  return (
    <li aria-label={variable.name} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="w-40 flex-none truncate font-mono text-[13px]" title={variable.name}>
          {variable.name}
        </span>
        {variable.secret && replacing === null ? (
          <span title="Kept in the Keychain; it never shows" className="flex-1 font-mono text-[13px] text-neutral-700">
            {MASKED}
          </span>
        ) : (
          <input
            aria-label={`${variable.name} value`}
            type={variable.secret || replacing === true ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            className={`${FIELD} flex-1 font-mono`}
            placeholder={replacing === null ? '' : 'New value'}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        )}
        <Toggle
          label={`${variable.name} secret`}
          title={variable.secret ? 'Secret: kept in the Keychain and shown masked' : 'Plain: kept and shown as typed'}
          checked={replacing === null ? variable.secret : replacing}
          disabled={busy}
          onChange={(secret) => {
            if (variable.secret && !secret) {
              setValue('');
              setReplacing(false);
            } else if (!variable.secret && secret) put.mutate({ name: variable.name, value, secret: true });
            else setReplacing(null);
          }}
        />
        {variable.secret && replacing === null ? (
          <Button
            className={SMALL}
            disabled={busy}
            onClick={() => {
              setValue('');
              setReplacing(true);
            }}
          >
            Replace
          </Button>
        ) : (
          <Button
            variant="primary"
            className={SMALL}
            disabled={busy || value === '' || (replacing === null && value === variable.value)}
            onClick={() => send(replacing ?? false)}
          >
            Save
          </Button>
        )}
        {lockedBy === null ? (
          <Button className={SMALL} disabled={busy} onClick={() => remove.mutate(variable.name)}>
            Delete
          </Button>
        ) : (
          <ManagedNote organization={lockedBy} />
        )}
      </div>
    </li>
  );
}

/** Environment: variables every process of this account gets, after the daemon's own. */
function EnvironmentPart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const variables = account.settings.variables;
  const put = settings.variable;
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [secret, setSecret] = useState(true);
  const typed = name.trim();
  const shaped = typed === '' || ACCOUNT_VARIABLE_NAME.test(typed);
  const taken = variables.some((one) => one.name === typed);
  return (
    <Part
      title="Environment"
      sub="Variables every process of this account gets: its runs, sign-in, sign-out and checks. A secret goes to the Keychain and is masked wherever it would show."
      error={put.error ?? settings.deleteVariable.error}
    >
      {variables.length === 0 ? (
        <p className="m-0 text-xs text-neutral-700">{NONE}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {variables.map((variable) => (
            <VariableRow key={variable.name} account={account} variable={variable} settings={settings} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Variable name"
          className={`${FIELD} w-40 font-mono`}
          spellCheck={false}
          placeholder="NAME"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <input
          aria-label="Variable value"
          type={secret ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          className={`${FIELD} flex-1 font-mono`}
          placeholder="Value"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Toggle
          label="New variable secret"
          title="Keep the value in the Keychain"
          checked={secret}
          onChange={setSecret}
        />
        <Button
          className={SMALL}
          disabled={put.isPending || typed === '' || value === '' || !shaped || taken}
          onClick={() =>
            put.mutate(
              { name: typed, value, secret },
              {
                onSuccess: () => {
                  setName('');
                  setValue('');
                },
              },
            )
          }
        >
          Add variable
        </Button>
      </div>
      {!shaped && <p className="m-0 text-xs text-accent-700">Letters, digits and _, not starting with a digit.</p>}
      {taken && <p className="m-0 text-xs text-accent-700">{typed} is set already: change it in its row.</p>}
    </Part>
  );
}

/** Read usage: off, the console never asks Anthropic for this account's usage; its runs still report theirs. */
function UsagePart({ account, settings }: { account: ClaudeAccount; settings: Settings }) {
  const save = settings.readUsage;
  const on = save.isPending ? save.variables : account.read_usage;
  return (
    <Part
      title="Usage"
      sub="The console reads this account's 5-hour and weekly usage from Anthropic every few minutes, for the bars, Auto-switch and Smart usage. Off, it never asks; the numbers then come only from the account's own runs."
      error={save.error}
    >
      <div className="flex items-center gap-2 text-[13px]">
        <Toggle label="Read usage from Anthropic" checked={on} onChange={(next) => save.mutate(next)} />
        <span>Read usage from Anthropic</span>
      </div>
    </Part>
  );
}

/** Reset to defaults: every setting in the panel back to none, after asking. The sign-in stays. */
function ResetPart({
  account,
  settings,
  onReset,
}: {
  account: ClaudeAccount;
  settings: Settings;
  /** The parts above drop what was typed in them, to show the cleared settings. */
  onReset: () => void;
}) {
  const reset = settings.reset;
  const [asking, setAsking] = useState(false);
  const saved = account.settings;
  const anything =
    saved.display_name !== null ||
    saved.accent_color !== null ||
    saved.program !== null ||
    saved.launch_args !== null ||
    saved.endpoint !== null ||
    saved.check_timeout_s !== null ||
    saved.variables.length > 0 ||
    saved.models.length > 0;
  return (
    <Part
      title="Reset to defaults"
      sub="Clears every setting above: name and colour, Custom endpoint, Program, Launch arguments, Check timeout, Custom models and Environment. The sign-in stays."
      error={reset.error}
    >
      <Button className={`${SMALL} self-start`} disabled={!anything || reset.isPending} onClick={() => setAsking(true)}>
        Reset to defaults
      </Button>
      {asking && (
        <ConfirmDialog
          title={`Reset ${accountName(account)} to defaults?`}
          action="Reset"
          pending={reset.isPending}
          onCancel={() => setAsking(false)}
          onConfirm={() =>
            reset.mutate(undefined, {
              onSuccess: onReset,
              onSettled: () => setAsking(false),
            })
          }
        >
          Every setting of this account goes back to none. Secret values and the endpoint key leave the Keychain.
        </ConfirmDialog>
      )}
    </Part>
  );
}

/**
 * An Agent account's Account settings, in a sheet over Settings › Accounts: Name and colour, Custom endpoint (for
 * agents whose API it can stand in for), Program, Launch arguments, Check timeout, Custom models and Environment. Each section saves on its own. Escape, Close and the dimmed page close it.
 */
export function AccountSettingsPanel({ account, onClose }: { account: ClaudeAccount; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const settings = useAccountSettings(account.id);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-labelledby="account-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="ms-auto me-0 my-0 h-full max-h-none w-[min(560px,100vw)] overflow-y-auto border-l border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <header className="flex items-center gap-2 border-b border-line px-5 py-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="account-settings-title" className="m-0 font-heading text-base">
            Account settings
          </h2>
          <div className="flex items-center gap-2">
            <AccountBadge account={account} />
            <span className="truncate font-mono text-xs">{accountName(account)}</span>
            <AgentBadge agent={account.agent} />
          </div>
        </div>
        <Button icon aria-label="Close" title="Close" className="size-7" onClick={onClose}>
          <CloseIcon />
        </Button>
      </header>
      <div key={generation} className="contents">
        <IdentityPart account={account} settings={settings} />
        {ENDPOINT_AGENTS.includes(account.agent) && <EndpointPart account={account} settings={settings} />}
        {PROGRAM_AGENTS.includes(account.agent) && <ProgramPart account={account} settings={settings} />}
        <LaunchArgsPart account={account} settings={settings} />
        <TimeoutPart account={account} settings={settings} />
        <ModelsPart account={account} settings={settings} />
        <EnvironmentPart account={account} settings={settings} />
        {account.agent === Agent.Claude && <UsagePart account={account} settings={settings} />}
      </div>
      <ResetPart account={account} settings={settings} onReset={() => setGeneration((now) => now + 1)} />
      <p className="m-0 px-5 py-4 text-xs text-neutral-700">
        A change applies from the account's next run, sign-in or check: one going now keeps what it started with.
      </p>
    </dialog>
  );
}
