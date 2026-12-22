import {
  ErrorCode,
  type PairedDevice,
  PairedDeviceChange,
  PairedDeviceState,
  type RemoteAccess,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { show } from '../agent-runs/alerts';
import { Button, Spinner } from '../components/ui/button';
import { ApiError } from '../lib/api';
import { useLiveEvent } from '../lib/live';
import { useForgetThisConsole, usePairedDeviceAction, usePairedDevices } from '../lib/remote-queries';
import { forgetDevice } from '../lib/session';
import {
  deviceRequestAlertsOn,
  hasDesktopNotifications,
  muteDeviceRequests,
  readNotificationMode,
} from '../notifications/settings';

const SMALL = 'px-3 py-1.25 text-xs';
const REMOTE_TAB = '/settings?tab=remote';
/** Why the Pair page shows again after a wait: kept across the reload that brings it. */
const PAIR_NOTE_KEY = 'ops-console.pair-note';

function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** `9:41` left of a wait, or null once it ran out. */
export function timeLeft(until: string | null, now: number): string | null {
  if (until === null) return null;
  const left = Math.round((Date.parse(until) - now) / 1000);
  if (left <= 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** A device waiting for approval on the Remote access tab: its code, the time its wait has left, Approve and Deny. */
export function PendingDeviceRow({ device }: { device: PairedDevice }) {
  const action = usePairedDeviceAction();
  const left = timeLeft(device.approval_expires_at, useNow());
  return (
    <li className="flex flex-wrap items-center gap-4 px-5 py-3" aria-label={`${device.name} waits for approval`}>
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{device.name}</div>
        <div className="text-xs text-neutral-700">
          Shows <code className="font-mono text-[13px] tracking-[0.08em] text-text">{device.verification_code}</code>
          {' · '}
          {device.scopes.join(', ')} · {device.route === 'tailscale' ? 'Tailscale' : 'this network'}
          {device.last_address && ` · from ${device.last_address}`}
          {' · '}
          {left === null ? 'the wait ran out' : `${left} left`}
        </div>
        {action.error && (
          <p role="alert" className="m-0 mt-1 text-xs text-accent-700">
            {action.error.message}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={action.isPending || left === null}
          onClick={() => action.mutate({ kind: 'approve', id: device.id })}
        >
          {action.isPending && action.variables.kind === 'approve' && <Spinner />}
          Approve
        </Button>
        <Button
          className={SMALL}
          disabled={action.isPending}
          onClick={() => {
            muteDeviceRequests();
            action.mutate({ kind: 'end', id: device.id });
          }}
        >
          Deny
        </Button>
      </div>
    </li>
  );
}

/**
 * On the console's own machine, any page: a card for each device waiting for approval, with Approve, Deny, Review and
 * Not now, so a request is answered without opening Settings. Deny and Not now mute join request notifications for a
 * day. The Remote access tab lists them itself.
 */
export function DeviceRequests() {
  const location = useLocation();
  const navigate = useNavigate();
  const onRemoteTab = location.pathname === '/settings' && location.search.includes('tab=remote');
  // Cards closed with Not now, in this window: the request still waits on the Remote access tab.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const waiting = (usePairedDevices().data ?? []).filter(
    (device) => device.state === PairedDeviceState.Pending && !closed.has(device.id),
  );
  if (onRemoteTab || waiting.length === 0) return null;
  return (
    <section aria-label="Devices waiting for approval" className="fixed right-4 bottom-4 z-40 flex w-88 flex-col gap-2">
      {waiting.map((device) => (
        <RequestCard
          key={device.id}
          device={device}
          review={() => navigate(REMOTE_TAB)}
          notNow={() => {
            muteDeviceRequests();
            setClosed((before) => new Set(before).add(device.id));
          }}
        />
      ))}
    </section>
  );
}

function RequestCard({ device, review, notNow }: { device: PairedDevice; review: () => void; notNow: () => void }) {
  const action = usePairedDeviceAction();
  const left = timeLeft(device.approval_expires_at, useNow());
  return (
    <div
      role="alertdialog"
      aria-label={`${device.name} wants to connect`}
      className="rounded-lg border border-line bg-card px-4 py-3 shadow-lg"
    >
      <div className="font-semibold">A device wants to connect</div>
      <div className="mt-0.5 text-xs text-neutral-700">
        {device.name} · {device.scopes.join(', ')}
        {left !== null && ` · ${left} left`}
      </div>
      <div className="mt-2 text-xs">
        Approve only if it shows{' '}
        <code className="font-mono text-[15px] tracking-[0.1em] text-text">{device.verification_code}</code>
      </div>
      {action.error && (
        <p role="alert" className="m-0 mt-1 text-xs text-accent-700">
          {action.error.message}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button
          variant="primary"
          className={SMALL}
          disabled={action.isPending || left === null}
          onClick={() => action.mutate({ kind: 'approve', id: device.id })}
        >
          Approve
        </Button>
        <Button
          className={SMALL}
          disabled={action.isPending}
          onClick={() => {
            muteDeviceRequests();
            action.mutate({ kind: 'end', id: device.id });
          }}
        >
          Deny
        </Button>
        <Button variant="plain" className={SMALL} onClick={review}>
          Review
        </Button>
        <Button variant="plain" className={SMALL} onClick={notNow}>
          Not now
        </Button>
      </div>
    </div>
  );
}

/**
 * Desktop alerts, when Session notifications show notifications, when a device asks to be let in or pairs with its code alone. A click
 * opens the Remote access tab.
 */
export function usePairingAlerts(): void {
  const navigate = useNavigate();
  useLiveEvent((event) => {
    if (event.event !== 'paired_device.changed') return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!hasDesktopNotifications(readNotificationMode())) return;
    if (event.data.change === PairedDeviceChange.Requested) {
      if (!deviceRequestAlertsOn()) return;
      show(navigate, REMOTE_TAB, `${event.data.name} wants to connect`, 'Approve it if it shows the same code.');
    } else if (event.data.change === PairedDeviceChange.Paired) {
      show(navigate, REMOTE_TAB, `${event.data.name} paired with Remote access`, 'Revoke it on the Remote access tab.');
    }
  });
}

/** What the Pair page says when a wait for approval ended there; read once. */
export function takePairNote(): string | null {
  const note = sessionStorage.getItem(PAIR_NOTE_KEY);
  sessionStorage.removeItem(PAIR_NOTE_KEY);
  return note;
}

/**
 * On the device, after pairing while approval is required: the code to match on the console's machine, the time the
 * wait has left and Cancel. The access it reads polls; once approved the console opens, and a denial or a wait that ran
 * out (the token then gets 401) brings the Pair page back with a note.
 */
export function WaitingForApproval({ access, error }: { access: RemoteAccess; error: Error | null }) {
  const cancel = useForgetThisConsole();
  const device = access.device;
  const left = timeLeft(device?.approval_expires_at ?? null, useNow());
  const ended = error instanceof ApiError && error.code === ErrorCode.Unauthorized;
  useEffect(() => {
    if (!ended && left !== null) return;
    sessionStorage.setItem(
      PAIR_NOTE_KEY,
      `${access.machine} did not let this device in, or the 10 minutes ran out. Make a new code there.`,
    );
    forgetDevice();
    window.location.assign('/pair');
  }, [ended, left, access.machine]);
  if (device === null) return null;
  return (
    <div className="flex flex-1 items-center justify-center p-4">
      <section
        aria-label="Waiting for approval"
        className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-line bg-card px-6 py-5 shadow-sm"
      >
        <div>
          <h1 className="m-0 text-[17px]">Waiting for approval on {access.machine}</h1>
          <p className="m-0 mt-1 text-xs text-neutral-700">
            Someone at {access.machine} approves this device under Settings › Remote access, or with{' '}
            <code>ops-console devices approve {device.verification_code}</code>. Check that it shows this code:
          </p>
        </div>
        <code className="self-center font-mono text-[26px] tracking-[0.14em]">{device.verification_code}</code>
        <div role="status" className="flex items-center gap-2 text-xs text-neutral-700">
          <Spinner />
          {left === null ? 'The wait ran out.' : `${left} left`}
        </div>
        <Button disabled={cancel.isPending} onClick={() => cancel.mutate(device.id)}>
          Cancel
        </Button>
      </section>
    </div>
  );
}
