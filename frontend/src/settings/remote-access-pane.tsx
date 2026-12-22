import {
  desktopPairingLink,
  ErrorCode,
  type PairedDevice,
  PairedDeviceState,
  type PairingCode,
  policyDeniedMessage,
  type RemoteAccess,
  RemoteAccessMode,
  Scope,
  TAILSCALE_HTTPS_PORT_DEFAULT,
  TailscaleState,
  tailscaleUrl,
} from '@ops-console/shared';
import qrcode from 'qrcode-generator';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { ManagedNote } from '../components/ui/managed-note';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { ApiError } from '../lib/api';
import { copyLabel, useCopy } from '../lib/clipboard';
import { usePolicy } from '../lib/queries';
import {
  useForgetThisConsole,
  useMakePairingCode,
  usePairedDeviceAction,
  usePairedDevices,
  useRemoteAccess,
  useSetRemoteAccess,
  useSetRequireApproval,
  useTailscaleCheck,
} from '../lib/remote-queries';
import { remoteOrigin } from '../lib/session';
import { PendingDeviceRow } from '../remote/device-approval';
import {
  INPUT,
  ScopePicker,
  ScriptTokensSection,
  SignInsSection,
  SignOutOthers,
  SMALL,
  UnusedCodes,
} from './remote-access-sign-ins';
import { TailscaleSetup } from './tailscale-setup';

const MODES: { value: RemoteAccessMode; label: string; title: string; disabled?: boolean }[] = [
  { value: RemoteAccessMode.Off, label: 'Off', title: 'Only this machine reaches the console' },
  { value: RemoteAccessMode.Lan, label: 'This network', title: 'Devices on the same network, over plain HTTP' },
  { value: RemoteAccessMode.Tailscale, label: 'Tailscale', title: "Devices on your tailnet, over Tailscale's HTTPS" },
];

const MODE_LINES: Record<RemoteAccessMode, string> = {
  [RemoteAccessMode.Off]: 'Only browsers on this machine reach the console.',
  [RemoteAccessMode.Lan]:
    'Anyone on this network can reach the Remote port. Pairing codes and device tokens cross the network unencrypted; Tailscale is safer.',
  [RemoteAccessMode.Tailscale]: 'Only devices on your tailnet reach it, over HTTPS with a certificate from Tailscale.',
};

const STATE_LABEL: Record<PairedDeviceState, string> = {
  [PairedDeviceState.Pending]: 'Waiting for approval',
  [PairedDeviceState.Active]: 'Active',
  [PairedDeviceState.Expired]: 'Expired',
  [PairedDeviceState.Revoked]: 'Revoked',
};

const when = (iso: string) => new Date(iso).toLocaleString();

/** Settings › Remote access: who other than this machine reaches the console, and the devices paired with it (ADR 0003). */
export function RemoteAccessPane() {
  const query = useRemoteAccess();
  if (query.isPending) return <Empty>Loading Remote access…</Empty>;
  if (query.isError) return <Empty>Could not read Remote access: {query.error.message}</Empty>;
  const access = query.data;
  if (remoteOrigin() || access.device !== null) return <ThisDevice access={access} />;
  return (
    <div>
      <ModeSection access={access} />
      {access.mode !== RemoteAccessMode.Off && <PairSection access={access} />}
      <DevicesSection requireApproval={access.require_approval} />
      <SignInsSection />
      <ScriptTokensSection />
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

/** The name other devices see this console by: on the sidebar, the Pair page and here. Empty goes back to the host name. */
function MachineNameRow({ access }: { access: RemoteAccess }) {
  const save = useSetRequireApproval();
  const [name, setName] = useState(access.machine_name ?? '');
  useEffect(() => setName(access.machine_name ?? ''), [access.machine_name]);
  const typed = name.trim();
  const changed = typed !== (access.machine_name ?? '');
  const id = useId();
  return (
    <Row
      title="Machine name"
      text={
        save.error?.message ??
        (access.machine_name === null
          ? `Named ${access.machine}, its host name, on every device. Name it something you will recognise.`
          : `Every device names this console ${access.machine}.`)
      }
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed) save.mutate({ machine_name: typed === '' ? null : typed });
        }}
      >
        <label htmlFor={id} className="sr-only">
          Machine name
        </label>
        <input
          id={id}
          value={name}
          maxLength={64}
          placeholder={access.machine}
          onChange={(event) => setName(event.target.value)}
          className={`${INPUT} w-48`}
        />
        <Button type="submit" className={SMALL} disabled={!changed || save.isPending}>
          {save.isPending && <Spinner />}
          Save
        </Button>
        {access.machine_name !== null && (
          <Button
            className={SMALL}
            disabled={save.isPending}
            title="Name it by its host name again"
            onClick={() => save.mutate({ machine_name: null })}
          >
            Use host name
          </Button>
        )}
      </form>
    </Row>
  );
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, copy] = useCopy();
  return (
    <Button className={SMALL} onClick={() => copy(text)}>
      {copyLabel(state, label)}
    </Button>
  );
}

function Addresses({ addresses }: { addresses: string[] }) {
  if (addresses.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0 px-5 py-4">
      {addresses.map((address) => (
        <li key={address} className="flex items-center gap-3">
          <code className="min-w-0 flex-1 truncate text-xs">{address}</code>
          <CopyButton text={address} />
        </li>
      ))}
    </ul>
  );
}

/**
 * What Tailscale on this machine changes about who reaches it: an exit node can cut this network's addresses off, and
 * Tailscale SSH lets the tailnet's policy, not the console, hand out shells here.
 */
export function TailnetNotes({ tailnet }: { tailnet: RemoteAccess['tailnet'] }) {
  if (!tailnet || (!tailnet.exit_node && !tailnet.ssh)) return null;
  const exit = tailnet.exit_node;
  return (
    <ul aria-label="Tailscale warnings" className="m-0 flex list-none flex-col gap-2 p-0 px-5 py-3">
      {exit && (
        <li className="text-xs text-accent-700">
          This machine sends its traffic through the exit node {exit.name ?? '(name unknown)'}
          {exit.online ? '' : ', which is offline'}. Devices on this network may not reach the console by its LAN
          address; use its tailnet address.
        </li>
      )}
      {tailnet.ssh && (
        <li className="text-xs text-neutral-700">
          Tailscale SSH is on: your tailnet's access policy, not the console, decides who gets a shell on this machine.
        </li>
      )}
    </ul>
  );
}

/** The mode, the Remote port, its addresses and the last failure. */
function ModeSection({ access }: { access: RemoteAccess }) {
  const set = useSetRemoteAccess();
  const [port, setPort] = useState(String(access.port));
  const portId = useId();
  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  const approval = useSetRequireApproval();
  // The choice shows at once; turning on Tailscale can take seconds, and a failure puts the old mode back. It is held
  // here, as the mutation reads pending only on its next tick and the radio would show the old mode until then.
  const [picked, setPicked] = useState<RemoteAccessMode | null>(null);
  // Picked Tailscale, which could not serve: the mode went back, and the setup card walks through installing it,
  // starting it and signing in.
  const [wantsTailscale, setWantsTailscale] = useState(false);
  const { mutate } = set;
  // Tailscale HTTPS asks first, for its port with the address it gives; leaving it asks too.
  const [settingUp, setSettingUp] = useState(false);
  const [leavingTo, setLeavingTo] = useState<RemoteAccessMode | null>(null);
  const apply = useCallback(
    (mode: RemoteAccessMode, tailscalePort?: number) => {
      setPicked(mode);
      if (mode !== RemoteAccessMode.Tailscale) setWantsTailscale(false);
      const input = {
        mode,
        ...(portValid && portNumber !== access.port ? { port: portNumber } : {}),
        ...(tailscalePort === undefined ? {} : { tailscale_port: tailscalePort }),
      };
      mutate(input, {
        onError: (failure) => {
          if (failure instanceof ApiError && failure.code === ErrorCode.TailscaleUnavailable) {
            setWantsTailscale(mode === RemoteAccessMode.Tailscale);
          }
        },
        onSettled: () => setPicked(null),
      });
    },
    [mutate, portValid, portNumber, access.port],
  );
  const tailscaleTrouble =
    wantsTailscale || (access.mode === RemoteAccessMode.Tailscale && access.error !== null && !set.isPending);
  const check = useTailscaleCheck(tailscaleTrouble);
  const { refetch } = check;
  const checkAgain = useCallback(() => {
    void refetch().then((result) => {
      if (result.data?.state === TailscaleState.Running) apply(RemoteAccessMode.Tailscale);
    });
  }, [refetch, apply]);
  const setupShown = tailscaleTrouble && check.data?.state !== TailscaleState.Running;
  const pick = (next: RemoteAccessMode) => {
    if (next === access.mode && next !== RemoteAccessMode.Tailscale) return;
    if (next === RemoteAccessMode.Tailscale) setSettingUp(true);
    else if (access.mode === RemoteAccessMode.Tailscale) setLeavingTo(next);
    else apply(next);
  };
  const error = set.error?.message ?? approval.error?.message ?? access.error;
  const retryMode = wantsTailscale ? RemoteAccessMode.Tailscale : access.mode;
  const mode = picked ?? access.mode;
  const requireApproval =
    (approval.isPending ? approval.variables.require_approval : undefined) ?? access.require_approval;
  const policy = usePolicy().data;
  const organization = policy?.organization ?? null;
  const allowedModes = policy?.limits.remote_access_modes ?? null;
  const modeOptions = MODES.map((one) =>
    allowedModes === null || allowedModes.includes(one.value) || organization === null
      ? one
      : {
          ...one,
          disabled: true,
          title: policyDeniedMessage(
            organization,
            one.value === RemoteAccessMode.Lan ? 'Remote access on this network' : 'Remote access through Tailscale',
          ),
        },
  );
  const modesLimited = organization !== null && allowedModes !== null && modeOptions.some((one) => one.disabled);
  const approvalLocked = organization !== null && policy?.limits.require_approval === true;
  return (
    <Section
      title="Remote access"
      sub="Follow and answer runs from your other devices. Each device pairs once with a one-time code made here."
    >
      <div className="divide-y divide-line">
        <Row title="Who can reach the console" text={MODE_LINES[mode]}>
          <div className="flex items-center gap-2">
            {set.isPending && <Spinner />}
            {modesLimited && organization !== null && <ManagedNote organization={organization} />}
            <Segmented label="Remote access" hideLabel value={mode} options={modeOptions} onChange={pick} />
          </div>
        </Row>
        <Row
          title="Require approval for new devices"
          text={
            requireApproval
              ? `A device that pairs waits up to 10 minutes until you approve it on ${access.machine}, after checking it shows the same code.`
              : 'A Pairing code alone lets a device in.'
          }
        >
          <div className="flex items-center gap-2">
            {approval.isPending && <Spinner />}
            {approvalLocked && organization !== null && (
              <ManagedNote
                organization={organization}
                reason={`${organization} requires approval for every new device.`}
              />
            )}
            <Toggle
              label="Require approval for new devices"
              checked={requireApproval}
              disabled={approvalLocked}
              onChange={(on) => approval.mutate({ require_approval: on })}
            />
          </div>
        </Row>
        {access.device === null && <MachineNameRow access={access} />}
        <Row
          title="Remote port"
          text="The second port other devices reach. This console's own port stays on this machine."
        >
          <label htmlFor={portId} className="sr-only">
            Remote port
          </label>
          <input
            id={portId}
            inputMode="numeric"
            value={port}
            onChange={(event) => setPort(event.target.value)}
            aria-invalid={!portValid}
            className={`${INPUT} w-24`}
          />
          {access.mode !== RemoteAccessMode.Off && portValid && portNumber !== access.port && (
            <Button className={SMALL} onClick={() => apply(access.mode)} disabled={set.isPending}>
              Use port {portNumber}
            </Button>
          )}
        </Row>
        {access.mode === RemoteAccessMode.Tailscale && (
          <Row
            title="Tailscale HTTPS port"
            text={`Tailscale Serve answers on port ${access.tailscale_port} of this machine's tailnet name.`}
          >
            <Button className={SMALL} disabled={set.isPending} onClick={() => setSettingUp(true)}>
              Change
            </Button>
          </Row>
        )}
        <Addresses addresses={access.addresses} />
        <TailnetNotes tailnet={access.tailnet} />
        {settingUp && (
          <TailscaleHttpsDialog
            port={access.tailscale_port}
            onCancel={() => setSettingUp(false)}
            onConfirm={(tailscalePort) => {
              setSettingUp(false);
              apply(RemoteAccessMode.Tailscale, tailscalePort);
            }}
          />
        )}
        {leavingTo !== null && (
          <ConfirmDialog
            title="Turn off Tailscale HTTPS?"
            action="Turn off"
            onCancel={() => setLeavingTo(null)}
            onConfirm={() => {
              apply(leavingTo);
              setLeavingTo(null);
            }}
          >
            The console removes its Tailscale Serve route on port {access.tailscale_port}. Devices paired over Tailscale
            can't reach it until you turn Tailscale back on.
          </ConfirmDialog>
        )}
        {setupShown && (
          <TailscaleSetup
            check={check.data}
            checking={check.isFetching || set.isPending}
            error={check.error?.message ?? null}
            onCheckAgain={checkAgain}
          />
        )}
        {error && !setupShown && (
          <div className="flex flex-wrap items-center gap-3 px-5 py-3">
            <p role="alert" className="m-0 min-w-0 flex-1 text-xs text-accent-700">
              {error}
            </p>
            {retryMode !== RemoteAccessMode.Off && (
              <Button className={SMALL} onClick={() => apply(retryMode)} disabled={set.isPending}>
                Try again
              </Button>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

/**
 * Set up Tailscale HTTPS: the HTTPS port Tailscale Serve answers on, and the address it gives. A machine where
 * Tailscale is not running shows no address yet; turning on then says why and shows the setup card.
 */
function TailscaleHttpsDialog({
  port,
  onCancel,
  onConfirm,
}: {
  port: number;
  onCancel: () => void;
  onConfirm: (port: number) => void;
}) {
  const check = useTailscaleCheck(true);
  const [typed, setTyped] = useState(String(port || TAILSCALE_HTTPS_PORT_DEFAULT));
  const field = useRef<HTMLInputElement>(null);
  const portId = useId();
  const value = Number(typed);
  const valid = /^\d+$/.test(typed.trim()) && Number.isInteger(value) && value >= 1 && value <= 65535;
  const dnsName = check.data?.dns_name ?? null;
  return (
    <ConfirmDialog
      title="Set up Tailscale HTTPS?"
      action="Turn on"
      disabled={!valid}
      initialFocus={field}
      onCancel={onCancel}
      onConfirm={() => onConfirm(value)}
    >
      <div className="flex flex-col gap-3">
        <span>
          Tailscale Serve sends HTTPS on your tailnet to this console's Remote port, with Tailscale's certificate.
        </span>
        <label htmlFor={portId} className="flex flex-col gap-1 text-xs font-semibold text-text">
          HTTPS port
          <input
            id={portId}
            ref={field}
            inputMode="numeric"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-invalid={!valid}
            className={`${INPUT} w-24`}
          />
        </label>
        {!valid && <span className="text-xs text-accent-700">Enter a port from 1 to 65535.</span>}
        <div className="rounded-md border border-line px-3 py-2">
          <div className="text-xs font-semibold text-neutral-700">HTTPS address</div>
          <code data-testid="tailscale-preview" className="block truncate text-xs text-text">
            {check.isPending
              ? 'Reading Tailscale…'
              : dnsName && valid
                ? tailscaleUrl(dnsName, value)
                : 'No MagicDNS name yet: Tailscale is not running here.'}
          </code>
        </div>
      </div>
    </ConfirmDialog>
  );
}

/** A QR code of the pairing link, drawn as SVG squares. */
function Qr({ text }: { text: string }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  const cells: ReactNode[] = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (code.isDark(row, col)) cells.push(<rect key={`${row}:${col}`} x={col} y={row} width={1} height={1} />);
    }
  }
  return (
    <svg
      role="img"
      aria-label="QR code of the pairing link"
      viewBox={`-2 -2 ${count + 4} ${count + 4}`}
      className="size-48 flex-none rounded-md bg-white fill-black"
      shapeRendering="crispEdges"
    >
      {cells}
    </svg>
  );
}

function Countdown({ until }: { until: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  if (left === 0) return <span className="text-accent-700">Expired. Make a new code.</span>;
  return (
    <span>
      Valid for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}, once.
    </span>
  );
}

/** Pair a device: pick Scopes and the Pairing address, then the QR, the link and the typed code; then unused codes. */
function PairSection({ access }: { access: RemoteAccess }) {
  const machine = access.machine;
  const make = useMakePairingCode();
  const policy = usePolicy().data;
  const allowedScopes = policy?.limits.pairing_scopes ?? null;
  const scopeDenied = (scope: Scope): string | null =>
    scope === Scope.Read || allowedScopes === null || allowedScopes.includes(scope) || !policy?.organization
      ? null
      : policyDeniedMessage(policy.organization, `pairing a device with the ${scope} Scope`);
  const setAddress = useSetRequireApproval();
  const [open, setOpen] = useState(false);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [label, setLabel] = useState('');
  const [made, setMade] = useState<PairingCode | null>(null);
  const labelId = useId();
  const reset = () => {
    setOpen(false);
    setMade(null);
    setScopes([]);
    setLabel('');
    make.reset();
  };
  return (
    <Section
      title="Pair a device"
      sub="A code works once, for 10 minutes. Changing a device's scopes later means revoking it and pairing again."
      aside={
        !open && (
          <Button className={SMALL} onClick={() => setOpen(true)}>
            Pair a device
          </Button>
        )
      }
    >
      {open && made === null && (
        <div className="flex flex-col gap-3 px-5 py-4">
          <ScopePicker
            scopes={scopes}
            onChange={setScopes}
            denied={scopeDenied}
            deniedNote={(_, reason) =>
              policy?.organization && (
                <span className="ml-1">
                  <ManagedNote organization={policy.organization} reason={reason} />
                </span>
              )
            }
            note={(scope) =>
              scope === Scope.Sessions && (
                <span className="block text-xs text-accent-700">
                  The agent can run commands on {machine} for this device.
                </span>
              )
            }
          />
          {access.addresses.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 text-xs">
                <div className="font-semibold">Pairing address</div>
                <div className="text-neutral-700">The address the link and QR code use. Kept for the next code.</div>
              </div>
              {setAddress.isPending && <Spinner />}
              <Dropdown
                label="Pairing address"
                compact
                listClassName="w-80"
                value={access.pairing_address ?? access.addresses[0] ?? ''}
                options={access.addresses.map((address) => ({ value: address, label: address }))}
                onChange={(address) => setAddress.mutate({ pairing_address: address })}
              />
            </div>
          )}
          <label htmlFor={labelId} className="flex flex-col gap-1 text-xs font-semibold">
            Name (optional; the device names itself otherwise)
            <input
              id={labelId}
              value={label}
              maxLength={100}
              onChange={(event) => setLabel(event.target.value)}
              className={`${INPUT} w-60 font-body`}
            />
          </label>
          {make.error && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              {make.error.message}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="primary"
              className={SMALL}
              disabled={make.isPending}
              onClick={() =>
                make.mutate(
                  { scopes, ...(label.trim() ? { label: label.trim() } : {}) },
                  { onSuccess: (code) => setMade(code) },
                )
              }
            >
              {make.isPending && <Spinner />}
              Make code
            </Button>
            <Button className={SMALL} onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {made !== null && (
        <div className="flex flex-wrap items-start gap-5 px-5 py-4">
          <Qr text={made.link} />
          <div className="flex min-w-0 flex-1 flex-col gap-3 text-[13px]">
            <div className="text-xs text-neutral-700">
              Scan the code, open the link, or type the code on the other device's Pair page.{' '}
              <Countdown until={made.expires_at} />
            </div>
            <div className="flex items-center gap-3">
              <code className="min-w-0 flex-1 truncate text-xs">{made.link}</code>
              <CopyButton text={made.link} label="Copy link" />
            </div>
            <div className="flex items-center gap-3 text-xs text-neutral-700">
              <span className="min-w-0 flex-1">On a machine with the Ops Console desktop app, this link pairs it.</span>
              <CopyButton text={desktopPairingLink(made.link)} label="Copy desktop link" />
            </div>
            <div className="flex items-center gap-3">
              <code className="font-mono text-[17px] tracking-[0.12em]">{made.code}</code>
              <CopyButton text={made.code} />
            </div>
            <div className="text-xs text-neutral-700">Scopes: {made.scopes.join(', ')}</div>
            <div>
              <Button className={SMALL} onClick={reset}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}
      <UnusedCodes />
    </Section>
  );
}

/** Devices waiting for approval, then every Paired device with Rename, Revoke and Remove. */
function DevicesSection({ requireApproval }: { requireApproval: boolean }) {
  const query = usePairedDevices();
  const waiting = query.data?.filter((device) => device.state === PairedDeviceState.Pending) ?? [];
  const active = query.data?.filter((device) => device.state === PairedDeviceState.Active) ?? [];
  const ended =
    query.data?.filter(
      (device) => device.state === PairedDeviceState.Expired || device.state === PairedDeviceState.Revoked,
    ) ?? [];
  const [showEnded, setShowEnded] = useState(false);
  return (
    <>
      {waiting.length > 0 && (
        <Section
          title="Waiting for approval"
          sub="Approve a device only if the device in front of you shows the same code. A wait ends after 10 minutes."
        >
          <ul className="m-0 list-none divide-y divide-line p-0">
            {waiting.map((device) => (
              <PendingDeviceRow key={device.id} device={device} />
            ))}
          </ul>
        </Section>
      )}
      <Section
        title="Paired devices"
        sub={
          <>
            A device unused for 30 days expires. Revoke ends a device at once.{' '}
            {query.data && (
              <span data-testid="devices-summary">
                {active.length} active{ended.length > 0 && `, ${ended.length} ended`}.
              </span>
            )}
          </>
        }
      >
        {query.isPending ? (
          <Empty>Loading devices…</Empty>
        ) : query.isError ? (
          <Empty>Could not read the devices: {query.error.message}</Empty>
        ) : active.length + ended.length === 0 ? (
          <Empty>No devices paired.</Empty>
        ) : (
          <>
            {active.length > 0 && (
              <ul className="m-0 list-none divide-y divide-line p-0">
                {active.map((device) => (
                  <DeviceRow key={device.id} device={device} requireApproval={requireApproval} />
                ))}
              </ul>
            )}
            {ended.length > 0 && (
              <div className="border-t border-line px-5 py-3">
                <Button className={SMALL} aria-expanded={showEnded} onClick={() => setShowEnded((now) => !now)}>
                  {showEnded
                    ? 'Hide ended devices'
                    : `Show ${ended.length} ended ${ended.length === 1 ? 'device' : 'devices'}`}
                </Button>
              </div>
            )}
            {showEnded && (
              <ul aria-label="Ended devices" className="m-0 list-none divide-y divide-line border-t border-line p-0">
                {ended.map((device) => (
                  <DeviceRow key={device.id} device={device} requireApproval={requireApproval} />
                ))}
              </ul>
            )}
          </>
        )}
        <SignOutOthers />
      </Section>
    </>
  );
}

function DeviceRow({ device, requireApproval }: { device: PairedDevice; requireApproval: boolean }) {
  const action = usePairedDeviceAction();
  const approval = useSetRequireApproval();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [alsoRequire, setAlsoRequire] = useState(false);
  const active = device.state === PairedDeviceState.Active;
  return (
    <li className="flex flex-wrap items-center gap-4 px-5 py-3">
      <div className="min-w-0 flex-1">
        {renaming === null ? (
          <div className="font-semibold">{device.name}</div>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (renaming.trim() === '') return;
              action.mutate({ kind: 'rename', id: device.id, name: renaming.trim() });
              setRenaming(null);
            }}
          >
            <input
              aria-label="Device name"
              value={renaming}
              maxLength={100}
              onChange={(event) => setRenaming(event.target.value)}
              className={`${INPUT} w-60 font-body`}
            />
            <Button type="submit" className={SMALL}>
              Save
            </Button>
            <Button className={SMALL} onClick={() => setRenaming(null)}>
              Cancel
            </Button>
          </form>
        )}
        <div className="text-xs text-neutral-700">
          <span className={active ? '' : 'font-semibold text-accent-700'}>{STATE_LABEL[device.state]}</span>
          {' · '}
          {device.scopes.join(', ')} · {device.route === 'tailscale' ? 'Tailscale' : 'this network'} ·{' '}
          <span className="font-mono">{device.verification_code}</span> · paired {when(device.created_at)}
          {/* A device let in by its code alone was approved as it paired; only a later approval is worth a word. */}
          {device.approved_at !== null &&
            when(device.approved_at) !== when(device.created_at) &&
            ` · approved ${when(device.approved_at)}`}{' '}
          · last seen {when(device.last_seen_at)}
          {device.last_address && ` from ${device.last_address}`}
        </div>
      </div>
      {renaming === null && (
        <div className="flex gap-2">
          <Button className={SMALL} onClick={() => setRenaming(device.name)}>
            Rename
          </Button>
          <Button
            className={SMALL}
            disabled={action.isPending}
            onClick={() => (active ? setRevoking(true) : action.mutate({ kind: 'end', id: device.id }))}
          >
            {active ? 'Revoke' : 'Remove'}
          </Button>
        </div>
      )}
      {revoking && (
        <ConfirmDialog
          title={`Revoke ${device.name}?`}
          action="Revoke"
          pending={action.isPending}
          onCancel={() => setRevoking(false)}
          onConfirm={() =>
            action.mutate(
              { kind: 'end', id: device.id },
              {
                onSuccess: () => {
                  if (alsoRequire) approval.mutate({ require_approval: true });
                  setRevoking(false);
                },
              },
            )
          }
        >
          <div className="flex flex-col gap-3">
            <span>It is signed out at once. To use the console again it has to pair with a new code.</span>
            {!requireApproval && (
              <label className="flex items-start gap-2 text-text">
                <Checkbox checked={alsoRequire} onChange={setAlsoRequire} className="mt-0.5" />
                <span>
                  Also require approval for new devices, so a code that got out can't let a device in without you.
                </span>
              </label>
            )}
          </div>
        </ConfirmDialog>
      )}
    </li>
  );
}

/** The tab on a Paired device: the mode and address, read-only, its own Scopes, and Forget this console. */
function ThisDevice({ access }: { access: RemoteAccess }) {
  const forget = useForgetThisConsole();
  const device = access.device;
  return (
    <Section title="Remote access" sub={`This device reaches ${access.machine} remotely.`}>
      <div className="divide-y divide-line">
        <Row title="Mode" text={MODES.find((one) => one.value === access.mode)?.title ?? access.mode} />
        <Addresses addresses={access.addresses} />
        {device && (
          <Row title={device.name} text={`Scopes: ${device.scopes.join(', ')}. Changing them means pairing again.`}>
            <Button className={SMALL} disabled={forget.isPending} onClick={() => forget.mutate(device.id)}>
              Forget this console
            </Button>
          </Row>
        )}
      </div>
    </Section>
  );
}
