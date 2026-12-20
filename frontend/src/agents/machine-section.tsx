import { KEYCHAIN_HANDOVER_MESSAGE, KEYCHAIN_WAIT_MESSAGE, type StartAtLogin } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { AdminAnswer, waitsForOperator } from '../app/admin-access';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import {
  useAdminAccess,
  useDiskAccess,
  useKeychainHandover,
  useKeychainWait,
  useOpenDiskAccessSettings,
  useOpenLoginItemsSettings,
  useSetAdminAccess,
  useSetStartAtLogin,
  useStartAtLogin,
} from '../lib/queries';

const PILL = 'rounded-full px-2 py-0.5 font-mono text-xs';

/** One status: its name and pill, what it means, and whatever the operator can do about it. */
function Row({
  name,
  pill,
  children,
}: {
  name: string;
  pill: { glyph: string; className: string; tip: string };
  children?: ReactNode;
}) {
  return (
    <li aria-label={name} className="flex flex-col gap-2 px-5 py-4 text-xs">
      <div className="flex items-center gap-2">
        <strong className="flex-1 text-sm">{name}</strong>
        <span title={pill.tip} className={`${PILL} ${pill.className}`}>
          {pill.glyph}
        </span>
      </div>
      {children}
    </li>
  );
}

/** The OS the daemon runs on, from Start at login; macOS until it is read, as most consoles run there. */
function useDaemonOs(): DaemonOs {
  return useStartAtLogin().data?.os ?? 'darwin';
}

type DaemonOs = StartAtLogin['os'];

/** What each OS calls the service manager and the secret store. */
const SERVICE_MANAGER: Record<DaemonOs, string> = { darwin: 'launchd', linux: 'systemd', win32: 'Task Scheduler' };
const SECRET_STORE: Record<DaemonOs, string> = {
  darwin: 'the login Keychain',
  linux: 'the Secret Service (GNOME Keyring or KWallet)',
  win32: 'Credential Manager',
};

/** What the OS lets the console do: one row each with where it stands. */
export function MachineSection() {
  const os = useDaemonOs();
  const mac = os === 'darwin';
  return (
    <div id="on-this-machine" className="scroll-mt-6">
      <Section
        title="On this machine"
        sub={mac ? 'What macOS lets the console do.' : 'What this machine lets the console do.'}
      >
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          <DiskAccessRow />
          <StartAtLoginRow os={os} />
          <AdminAccessRow />
          <KeychainRow os={os} />
        </ul>
      </Section>
    </div>
  );
}

/** macOS only: nothing here when the daemon cannot read the state. */
function DiskAccessRow() {
  const access = useDiskAccess();
  const openSettings = useOpenDiskAccessSettings();
  const state = access.data;
  if (!state || state.granted === null) return null;
  const pill = state.granted
    ? {
        glyph: '● on',
        className: 'bg-ok/12 text-ok',
        tip: 'The agent can read the folders it needs.',
      }
    : state.app_path
      ? {
          glyph: '✕ off',
          className: 'bg-accent-100 text-accent-700',
          tip: 'The agent cannot read protected folders until you turn this on in System Settings.',
        }
      : {
          glyph: '○ off · dev build',
          className: 'bg-neutral-200 text-neutral-700',
          tip: 'pnpm dev builds no app to grant it to.',
        };
  return (
    <Row name="Full Disk Access" pill={pill}>
      <span className="text-neutral-700">Reads every folder on this Mac.</span>
      {!state.granted && state.app_path && <GrantSteps appPath={state.app_path} />}
      {!state.granted && (
        <div className="flex gap-2">
          {state.app_path && (
            <Button variant="primary" className="px-3 py-1.25 text-xs" onClick={() => openSettings.mutate()}>
              Open System Settings
            </Button>
          )}
          <Button
            className="px-3 py-1.25 text-xs"
            title="Read the permission again after you change it in System Settings"
            disabled={access.isFetching}
            onClick={() => access.refetch()}
          >
            Check again
          </Button>
        </div>
      )}
      {openSettings.error && (
        <div role="alert" className="text-accent-700">
          {openSettings.error.message}
        </div>
      )}
    </Row>
  );
}

/**
 * Whether the service manager starts the daemon at login. On macOS that is launchd, which macOS shows under App
 * Background Activity; only the installed app starts there, as `pnpm dev` runs the console while it runs. Elsewhere it is
 * the systemd unit or the scheduled task `ops-console start` writes, with no settings pane to open.
 */
function StartAtLoginRow({ os }: { os: DaemonOs }) {
  const mac = os === 'darwin';
  const login = useStartAtLogin();
  const openSettings = useOpenLoginItemsSettings();
  const turn = useSetStartAtLogin();
  const state = login.data;
  if (!state || state.on === null) return null;
  const pill = state.dev_build
    ? {
        glyph: '○ off · dev build',
        className: 'bg-neutral-200 text-neutral-700',
        tip: 'pnpm dev runs the console only while it runs. The installed app starts at login.',
      }
    : state.on
      ? {
          glyph: '● on',
          className: 'bg-ok/12 text-ok',
          tip: 'Ops Console starts when you log in, and starts again if it stops.',
        }
      : {
          glyph: '✕ off',
          className: 'bg-accent-100 text-accent-700',
          tip: 'Ops Console does not start when you log in. No scheduled Scan runs while it is stopped.',
        };
  return (
    <Row name="Start at login" pill={pill}>
      <span className="text-neutral-700">
        {mac
          ? 'Runs in the background. macOS lists it under App Background Activity.'
          : `Runs in the background. ${SERVICE_MANAGER[os]} starts it when you log in.`}
      </span>
      {mac && !state.dev_build && !state.on && (
        <span className="text-neutral-700">
          Switch Ops Console on under App Background Activity in Login Items, then run <code>ops-console start</code>.
        </span>
      )}
      {!mac && (
        <div className="flex gap-2">
          <Button
            variant={state.on ? 'secondary' : 'primary'}
            className="px-3 py-1.25 text-xs"
            title={
              state.on
                ? 'The console keeps running now and does not start at your next login'
                : 'The console starts at your next login, and again if it stops'
            }
            disabled={turn.isPending}
            onClick={() => turn.mutate(!state.on)}
          >
            {state.on ? 'Turn off' : 'Turn on'}
          </Button>
        </div>
      )}
      {mac && !state.dev_build && (
        <div className="flex gap-2">
          {mac && (
            <Button
              variant={state.on ? 'secondary' : 'primary'}
              className="px-3 py-1.25 text-xs"
              title="Opens System Settings at Login Items & Extensions"
              onClick={() => openSettings.mutate()}
            >
              Open Login Items
            </Button>
          )}
          {!state.on && (
            <Button
              className="px-3 py-1.25 text-xs"
              title="Read it again after you change it in System Settings"
              disabled={login.isFetching}
              onClick={() => login.refetch()}
            >
              Check again
            </Button>
          )}
        </div>
      )}
      {(openSettings.error ?? turn.error) && (
        <div role="alert" className="text-accent-700">
          {(openSettings.error ?? turn.error)?.message}
        </div>
      )}
    </Row>
  );
}

/**
 * Administrator access: on Linux and macOS a `sudo` that asks nothing for what the console starts, with the operator's
 * password from the secret store; on Windows the daemon itself runs elevated. Turning it on takes the password, or
 * Windows' UAC prompt and a restart.
 */
function AdminAccessRow() {
  const admin = useAdminAccess();
  const turn = useSetAdminAccess();
  const state = admin.data;
  if (admin.isPending) {
    return (
      <Row
        name="Administrator access"
        pill={{ glyph: '… checking', className: 'bg-neutral-200 text-neutral-700', tip: '' }}
      />
    );
  }
  if (!state) {
    return (
      <Row
        name="Administrator access"
        pill={{ glyph: '? unknown', className: 'bg-neutral-200 text-neutral-700', tip: '' }}
      >
        <span role="alert" className="text-accent-700">
          Could not read it: {admin.error?.message}
        </span>
      </Row>
    );
  }
  const sudo = state.mechanism === 'sudo';
  const pill = {
    on: {
      glyph: '● on',
      className: 'bg-ok/12 text-ok',
      tip: 'Commands the console starts can run as the administrator.',
    },
    off: {
      glyph: '○ off',
      className: 'bg-neutral-200 text-neutral-700',
      tip: 'You turned it off: commands run with your own rights only.',
    },
    waiting_for_password: {
      glyph: '◐ needs your password',
      className: 'bg-accent-100 text-accent-700',
      tip: 'On, but sudo still asks: give it your sudo password.',
    },
    waiting_for_approval: {
      glyph: '◐ needs your approval',
      className: 'bg-accent-100 text-accent-700',
      tip: 'On, but Windows has not approved it yet.',
    },
    not_working: {
      glyph: '✕ not working',
      className: 'bg-accent-100 text-accent-700',
      tip: 'sudo no longer accepts the stored password.',
    },
  }[state.state];
  const mechanism = sudo
    ? `What the console starts finds a sudo that asks nothing, with your password from ${SECRET_STORE[state.os]}. Your other programs still ask.`
    : 'The console runs elevated through Task Scheduler, and so does everything it starts.';
  return (
    <Row name="Administrator access" pill={pill}>
      <span className="text-neutral-700">{mechanism}</span>
      {state.state === 'not_working' && (
        <span role="alert" className="text-accent-700">
          sudo no longer accepts the stored password: enter it again.
        </span>
      )}
      {waitsForOperator(state.state) ? (
        <AdminAnswer admin={state} />
      ) : (
        <div className="flex gap-2">
          <Button
            variant={state.on ? 'secondary' : 'primary'}
            className="px-3 py-1.25 text-xs"
            title={
              state.on
                ? sudo
                  ? 'Deletes the stored password'
                  : 'Windows asks to allow it, then the console restarts'
                : 'Administrator access is on unless you turn it off'
            }
            disabled={turn.isPending}
            onClick={() => turn.mutate({ on: !state.on })}
          >
            {state.on ? 'Turn off' : 'Turn on'}
          </Button>
        </div>
      )}
      {turn.error && (
        <div role="alert" className="text-accent-700">
          {turn.error.message}
        </div>
      )}
    </Row>
  );
}

/**
 * macOS asks before each saved password; a question left unanswered holds up the runs that need it. The Secret Service
 * and Credential Manager hand them over without asking.
 */
function KeychainRow({ os }: { os: DaemonOs }) {
  const mac = os === 'darwin';
  const read = useKeychainWait();
  const handover = useKeychainHandover();
  const refused = handover.data?.refused === true;
  const failure = read.error ?? handover.error;
  const wait = read.data;
  const waiting = wait?.waiting === true;
  const since = wait?.since ? new Date(wait.since).toLocaleTimeString([], { timeStyle: 'short' }) : null;
  const pill = {
    glyph: read.isPending ? '… checking' : waiting ? `◐ waiting since ${since}` : mac ? '◐ asks each time' : '● ready',
    className: waiting ? 'bg-accent-100 text-accent-700' : 'bg-neutral-200 text-neutral-700',
    tip: waiting
      ? `${mac ? 'The Mac' : SECRET_STORE[os]} is asking for a password. Runs that need a secret fail if it stays unanswered.`
      : mac
        ? 'macOS asks each time the console reads a saved password.'
        : `The console reads saved passwords from ${SECRET_STORE[os]}.`,
  };
  return (
    <Row name="Keychain" pill={pill}>
      <span className="text-neutral-700">
        {waiting
          ? `${KEYCHAIN_WAIT_MESSAGE}. Answer it on this machine.`
          : mac
            ? 'macOS asks before each saved password.'
            : `Saved passwords live in ${SECRET_STORE[os]}.`}
      </span>
      {refused && (
        <div role="alert" aria-label="Keychain handover" className="flex flex-col gap-0.5 text-accent-700">
          <span>{KEYCHAIN_HANDOVER_MESSAGE}</span>
          <span className="font-mono text-xs">{handover.data?.reason}</span>
        </div>
      )}
      {failure && (
        <span role="alert" className="text-accent-700">
          {failure.message}
        </span>
      )}
    </Row>
  );
}

/** The installed app restarts with `ops-console`; the one `pnpm dev` builds, with `pnpm dev`. */
function GrantSteps({ appPath }: { appPath: string }) {
  const app =
    appPath
      .split('/')
      .pop()
      ?.replace(/\.app$/, '') ?? 'Ops Console';
  return (
    <span className="text-neutral-700">
      Drag {app} from the Finder window into the list and switch it on, then{' '}
      {app.endsWith('(dev)') ? (
        <>
          stop <code>pnpm dev</code> and run it again.
        </>
      ) : (
        <>
          run <code>ops-console stop</code> and <code>ops-console start</code>.
        </>
      )}
    </span>
  );
}
