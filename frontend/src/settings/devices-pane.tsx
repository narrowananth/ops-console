import {
  type Device,
  DevicePlatform,
  type DeviceSource,
  type DeviceSourceConfig,
  type DeviceSourceInput,
  DeviceSourceKind,
  DeviceState,
  type DevicesView,
  deviceSourceConfigSchema,
} from '@ops-console/shared';
import { type ReactNode, useRef, useState } from 'react';
import { Section } from '../app/page';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import {
  useCheckDeviceSources,
  useCheckDeviceTools,
  useDeviceAction,
  useDevices,
  useDevicesSetting,
  useRemoveDeviceSource,
  useSaveDeviceSource,
} from '../lib/devices-queries';
import { NotifyRow } from './general-pane';

const SMALL = 'px-3 py-1.25 text-xs';
const INPUT =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

const KIND_LABEL: Record<DeviceSourceKind, string> = {
  [DeviceSourceKind.Local]: 'This machine',
  [DeviceSourceKind.Ssh]: 'Mac over SSH',
  [DeviceSourceKind.Eas]: 'Expo Simulators',
  [DeviceSourceKind.Simlock]: 'Simlock pool',
};

const PLATFORM_LABEL: Record<DevicePlatform, string> = {
  [DevicePlatform.Ios]: 'iOS',
  [DevicePlatform.Android]: 'Android',
};

/**
 * Settings › Devices: the Device hub (this machine's simulators and emulators), Agent device access, and the Device
 * sources elsewhere: a Mac over SSH, Expo Simulators and a Simlock pool, each checked on save and on Check.
 */
export function DevicesPane() {
  const devices = useDevices();
  if (devices.isPending) return <Empty>Reading the devices…</Empty>;
  if (devices.isError) {
    return (
      <div role="alert" className="flex items-center gap-3 px-1 text-xs text-neutral-700">
        <span className="flex-1">Could not read the devices: {devices.error.message}.</span>
        <Button className={SMALL} onClick={() => void devices.refetch()} disabled={devices.isFetching}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div>
      <HubSection view={devices.data} />
      <LocalSection view={devices.data} />
      <SourcesSection sources={devices.data.sources} />
    </div>
  );
}

function HubSection({ view }: { view: DevicesView }) {
  const setting = useDevicesSetting();
  const tools = useCheckDeviceTools();
  const { enabled, agent_access } = view.setting;
  const versions = view.tools.map((tool) => `${tool.name} ${tool.version ?? 'not found'}`).join(' · ');
  return (
    <Section
      title="Device hub"
      sub="iOS simulators and Android emulators on this machine, for you and, when you allow it, for the agents."
      aside={
        <Button className={SMALL} disabled={tools.isPending} onClick={() => tools.mutate()}>
          {tools.isPending && <Spinner />}
          Check tools
        </Button>
      }
    >
      <div className="divide-y divide-line">
        <NotifyRow title="Device hub" text={`Lists and runs this machine's devices. ${versions}.`}>
          <Toggle
            label="Device hub"
            checked={enabled}
            disabled={setting.isPending}
            onChange={(on) => setting.mutate({ enabled: on })}
          />
        </NotifyRow>
        <NotifyRow
          title="Agent device access"
          text={
            enabled
              ? 'Gives the agent in your chat the device tools: list, start and stop devices, open a link on one and take a picture of its screen. Each step lands in the Action log.'
              : 'Turn the Device hub on first.'
          }
        >
          <Toggle
            label="Agent device access"
            checked={agent_access}
            disabled={!enabled || setting.isPending}
            title={enabled ? undefined : 'Turn the Device hub on first'}
            onChange={(on) => setting.mutate({ agent_access: on })}
          />
        </NotifyRow>
      </div>
      {setting.error && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
          {setting.error.message}
        </p>
      )}
    </Section>
  );
}

function LocalSection({ view }: { view: DevicesView }) {
  const { devices, platforms, error } = view.local;
  const action = useDeviceAction();
  const busy = action.isPending ? action.variables?.id : undefined;
  let body: ReactNode;
  if (devices === null) body = <Empty>Turn the Device hub on to list this machine's devices.</Empty>;
  else if (platforms.length === 0) {
    body = <Empty>No device tool found: install Xcode for iOS simulators, or the Android SDK for emulators.</Empty>;
  } else if (devices.length === 0) body = <Empty>No simulator or emulator on this machine yet.</Empty>;
  else {
    body = (
      <ul aria-label="Devices on this machine" className="m-0 list-none divide-y divide-line p-0">
        {devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            busy={busy === device.id}
            onAct={(next) => action.mutate({ id: device.id, action: next })}
          />
        ))}
      </ul>
    );
  }
  return (
    <Section
      title="On this machine"
      sub={platforms.length > 0 ? platforms.map((one) => PLATFORM_LABEL[one]).join(' and ') : undefined}
    >
      {body}
      {(error || action.error) && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
          {action.error?.message ?? error}
        </p>
      )}
    </Section>
  );
}

function DeviceRow({
  device,
  busy,
  onAct,
}: {
  device: Device;
  busy: boolean;
  onAct: (action: 'boot' | 'shutdown') => void;
}) {
  const running = device.state === DeviceState.Booted;
  return (
    <li aria-label={device.name} className="flex items-center gap-3 px-5 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-[13px] font-semibold">{device.name}</p>
        <p className="m-0 text-[11px] text-neutral-700">
          {PLATFORM_LABEL[device.platform]}
          {device.runtime ? ` · ${device.runtime}` : ''} ·{' '}
          {running ? 'Running' : device.state === DeviceState.Shutdown ? 'Off' : 'Changing'}
        </p>
      </div>
      <Button className={SMALL} disabled={busy} onClick={() => onAct(running ? 'shutdown' : 'boot')}>
        {busy && <Spinner />}
        {running ? 'Stop' : 'Start'}
      </Button>
    </li>
  );
}

type Editing = { id: string | null; config: DeviceSourceConfig; has_token: boolean };

const BLANK: Record<Exclude<DeviceSourceKind, DeviceSourceKind.Local>, DeviceSourceConfig> = {
  [DeviceSourceKind.Ssh]: { kind: DeviceSourceKind.Ssh, label: '', target: '', port: null, identity_file: null },
  [DeviceSourceKind.Eas]: {
    kind: DeviceSourceKind.Eas,
    label: 'Expo Simulators',
    app_id: null,
    max_session_minutes: 30,
    idle_minutes: 10,
    max_sessions: 2,
  },
  [DeviceSourceKind.Simlock]: {
    kind: DeviceSourceKind.Simlock,
    label: 'Simlock',
    gateway_url: '',
    max_leases: 2,
    max_lease_minutes: 60,
  },
};

/** Where a source is: the SSH target, the Expo project, or the gateway. */
function whereOf(config: DeviceSourceConfig): string {
  if (config.kind === DeviceSourceKind.Ssh) return `${config.target}${config.port ? `:${config.port}` : ''}`;
  if (config.kind === DeviceSourceKind.Eas)
    return config.app_id ? `project ${config.app_id}` : "the app config's project";
  return config.gateway_url;
}

function SourcesSection({ sources }: { sources: DeviceSource[] }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<DeviceSource | null>(null);
  const check = useCheckDeviceSources();
  const remove = useRemoveDeviceSource();
  const checking = check.isPending ? check.variables : undefined;
  const add = (kind: keyof typeof BLANK) => setEditing({ id: null, config: BLANK[kind], has_token: false });
  return (
    <Section
      title="Device sources"
      sub="Devices elsewhere: a Mac over SSH, Expo Simulators, or a Simlock pool. Tokens stay in the Keychain."
      aside={
        <div className="flex items-center gap-2">
          {sources.length > 0 && (
            <Button className={SMALL} disabled={check.isPending} onClick={() => check.mutate(null)}>
              {checking === null && <Spinner />}
              Check all
            </Button>
          )}
          <MenuButton
            label="Add source"
            width="w-56"
            menuChildren={(close) =>
              (Object.keys(BLANK) as (keyof typeof BLANK)[]).map((kind) => (
                <MenuItem
                  key={kind}
                  onClick={() => {
                    close();
                    add(kind);
                  }}
                >
                  {KIND_LABEL[kind]}
                </MenuItem>
              ))
            }
          >
            Add source
          </MenuButton>
        </div>
      }
    >
      {sources.length === 0 ? (
        <Empty>No Device source yet. Add a Mac over SSH, Expo Simulators or a Simlock pool.</Empty>
      ) : (
        <ul aria-label="Device sources" className="m-0 list-none divide-y divide-line p-0">
          {sources.map((source) => (
            <li key={source.id} aria-label={source.config.label} className="flex items-center gap-3 px-5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-[13px] font-semibold">
                  {source.config.label}{' '}
                  <span className="font-normal text-neutral-700">{KIND_LABEL[source.config.kind]}</span>
                </p>
                <p className="m-0 truncate text-[11px] text-neutral-700">
                  {whereOf(source.config)} ·{' '}
                  {source.check === null ? (
                    'Not checked yet'
                  ) : (
                    <span className={source.check.ok ? 'text-ok' : 'text-accent-700'}>
                      {source.check.ok ? 'Answers' : 'Failed'}: {source.check.detail}
                    </span>
                  )}
                </p>
              </div>
              <Button className={SMALL} disabled={check.isPending} onClick={() => check.mutate(source.id)}>
                {checking === source.id && <Spinner />}
                Check
              </Button>
              <Button
                className={SMALL}
                onClick={() => setEditing({ id: source.id, config: source.config, has_token: source.has_token })}
              >
                Edit
              </Button>
              <Button className={SMALL} onClick={() => setRemoving(source)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {check.error && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
          {check.error.message}
        </p>
      )}
      {editing && <SourceEditor editing={editing} onClose={() => setEditing(null)} />}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.config.label}?`}
          action="Remove"
          pending={remove.isPending}
          error={remove.error?.message}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
        >
          The console forgets this source{removing.has_token ? ' and takes its token out of the Keychain' : ''}. Its
          devices leave the list.
        </ConfirmDialog>
      )}
    </Section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold text-text">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-neutral-700">{hint}</span>}
    </label>
  );
}

const numberOr = (text: string, fallback: number | null) => {
  const read = Number.parseInt(text, 10);
  return Number.isFinite(read) ? read : fallback;
};

/** Adds or edits a source. Save checks it; a token typed in goes to the Keychain and never comes back. */
function SourceEditor({ editing, onClose }: { editing: Editing; onClose: () => void }) {
  const save = useSaveDeviceSource();
  const [config, setConfig] = useState<DeviceSourceConfig>(editing.config);
  const [token, setToken] = useState('');
  const [dropToken, setDropToken] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<DeviceSourceConfig>) => setConfig((now) => ({ ...now, ...patch }) as DeviceSourceConfig);
  const parsed = deviceSourceConfigSchema.safeParse(config);
  const problem = parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Check the fields');
  const confirm = () => {
    if (!parsed.success) return;
    const input: DeviceSourceInput = {
      source: parsed.data,
      ...(dropToken ? { token: '' } : token.trim() ? { token: token.trim() } : {}),
    };
    save.mutate({ id: editing.id, input }, { onSuccess: onClose });
  };
  const kind = KIND_LABEL[config.kind];
  return (
    <ConfirmDialog
      title={editing.id === null ? `Add ${kind}` : `Edit ${editing.config.label}`}
      action={save.isPending ? 'Checking…' : 'Save and check'}
      pending={save.isPending}
      disabled={problem !== null}
      error={save.error?.message ?? (config.label.trim() || editing.id !== null ? problem : null)}
      initialFocus={first}
      onCancel={onClose}
      onConfirm={confirm}
    >
      <div className="mt-1 flex flex-col gap-3">
        <Field label="Name">
          <input ref={first} className={INPUT} value={config.label} onChange={(e) => set({ label: e.target.value })} />
        </Field>
        {config.kind === DeviceSourceKind.Ssh && (
          <>
            <Field label="SSH target" hint="host or user@host, as ssh takes it. The Mac needs Xcode.">
              <input
                className={INPUT}
                placeholder="ada@mac.example.com"
                value={config.target}
                onChange={(e) => set({ target: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-[96px_1fr] gap-3">
              <Field label="Port">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  placeholder="22"
                  value={config.port ?? ''}
                  onChange={(e) => set({ port: numberOr(e.target.value, null) })}
                />
              </Field>
              <Field label="Identity file">
                <input
                  className={INPUT}
                  placeholder="~/.ssh/id_ed25519"
                  value={config.identity_file ?? ''}
                  onChange={(e) => set({ identity_file: e.target.value.trim() || null })}
                />
              </Field>
            </div>
          </>
        )}
        {config.kind === DeviceSourceKind.Eas && (
          <>
            <Field label="Expo project id" hint="Empty for the project the app config names.">
              <input
                className={INPUT}
                value={config.app_id ?? ''}
                onChange={(e) => set({ app_id: e.target.value.trim() || null })}
              />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Session minutes">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={config.max_session_minutes}
                  onChange={(e) => set({ max_session_minutes: numberOr(e.target.value, 0) ?? 0 })}
                />
              </Field>
              <Field label="Idle minutes">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={config.idle_minutes}
                  onChange={(e) => set({ idle_minutes: numberOr(e.target.value, 0) ?? 0 })}
                />
              </Field>
              <Field label="Sessions at once">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={config.max_sessions}
                  onChange={(e) => set({ max_sessions: numberOr(e.target.value, 0) ?? 0 })}
                />
              </Field>
            </div>
            <p className="m-0 text-[11px] text-neutral-700">
              Expo bills each session until it stops, for at most 115 minutes.
            </p>
          </>
        )}
        {config.kind === DeviceSourceKind.Simlock && (
          <>
            <Field label="Gateway">
              <input
                className={INPUT}
                placeholder="https://gateway.example.com:4700"
                value={config.gateway_url}
                onChange={(e) => set({ gateway_url: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Leases at once">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={config.max_leases}
                  onChange={(e) => set({ max_leases: numberOr(e.target.value, 0) ?? 0 })}
                />
              </Field>
              <Field label="Lease minutes">
                <input
                  className={INPUT}
                  inputMode="numeric"
                  value={config.max_lease_minutes}
                  onChange={(e) => set({ max_lease_minutes: numberOr(e.target.value, 0) ?? 0 })}
                />
              </Field>
            </div>
          </>
        )}
        {config.kind !== DeviceSourceKind.Ssh && (
          <Field
            label={config.kind === DeviceSourceKind.Eas ? 'Expo access token' : 'Agent token'}
            hint={
              editing.has_token && !dropToken
                ? 'A token is saved in the Keychain. Type a new one to replace it.'
                : config.kind === DeviceSourceKind.Eas
                  ? 'Empty uses EXPO_TOKEN from the daemon’s environment.'
                  : undefined
            }
          >
            <div className="flex items-center gap-2">
              <input
                className={INPUT}
                type="password"
                autoComplete="off"
                placeholder={editing.has_token && !dropToken ? '••••••••' : ''}
                value={token}
                disabled={dropToken}
                onChange={(e) => setToken(e.target.value)}
              />
              {editing.has_token && (
                <Button className={SMALL} onClick={() => setDropToken((now) => !now)}>
                  {dropToken ? 'Keep token' : 'Remove token'}
                </Button>
              )}
            </div>
          </Field>
        )}
      </div>
    </ConfirmDialog>
  );
}
