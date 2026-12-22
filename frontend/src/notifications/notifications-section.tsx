import type { StartAtLogin } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import {
  type AlertPermission,
  PERMISSION_ASKED,
  sendTestAlert,
  type TestAlertResult,
  useAlertPermission,
  useHealthAlert,
} from '../agent-runs/alerts';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Slider } from '../components/ui/slider';
import { Toggle } from '../components/ui/toggle';
import { DEFAULT_VOLUME, playChime, unlockChime, VOLUME_KEY, volumeSchema } from '../lib/chime';
import { useStartAtLogin } from '../lib/queries';
import { useStored } from '../lib/remember';
import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  NOTIFICATION_MODES,
  type NotificationMode,
  SCREEN_READER_LABELS,
  SCREEN_READER_LEVELS,
  useDeviceRequestAlerts,
  useDeviceRequestsMutedUntil,
  useInAppNotifications,
  useNotificationMode,
  useOnlyNeedsYou,
  useScreenReaderLevel,
  useScreenReaderWindowTitle,
} from './settings';

type DaemonOs = StartAtLogin['os'];

/** Where each OS lets the operator allow a browser's notifications, and what it calls holding them back. */
const OS_NOTIFICATIONS: Record<DaemonOs, { settings: string; quiet: string; system: string }> = {
  darwin: { settings: "your Mac's System Settings › Notifications", quiet: 'Focus', system: 'your Mac' },
  linux: {
    settings:
      "your desktop's notification settings (Settings › Notifications in GNOME, System Settings › Notifications in KDE)",
    quiet: 'Do Not Disturb',
    system: 'your desktop',
  },
  win32: { settings: 'Windows Settings › System › Notifications', quiet: 'Do not disturb', system: 'Windows' },
};

/** What the browser's permission means for the alerts, in a line. It is kept per address, so the dev copy has its own. */
function permissionText(permission: AlertPermission, os: DaemonOs): string {
  const { settings, quiet } = OS_NOTIFICATIONS[os];
  switch (permission) {
    case 'allowed':
      return `Allowed for ${location.host}. A notification shows while this console is open and you are not looking at it, so none shows while you are on this page. If a test shows nothing, check ${settings} for this browser, and ${quiet}.`;
    case 'blocked':
      return `Blocked in this browser for ${location.host}, so no notification can show. Allow notifications for this site in the browser's site settings.`;
    case 'not-asked':
      return `Not asked yet for ${location.host}. Choosing notifications, or sending a test, asks the browser once.`;
    case 'unsupported':
      return 'This browser has no desktop alerts.';
  }
}

function testedText(result: TestAlertResult, os: DaemonOs): string {
  const { settings, quiet, system } = OS_NOTIFICATIONS[os];
  switch (result) {
    case 'sent':
      return `Sent. If nothing appeared, ${system} is holding it back: open ${settings}, allow this browser, and check that ${quiet} is off.`;
    case 'blocked':
      return 'The browser did not allow the alert. Allow notifications for this site in the browser, then send a test again.';
    case 'unsupported':
      return 'This browser has no desktop alerts.';
    case 'failed':
      return 'The browser refused to show the alert.';
  }
}

/** One row: what it does, and the control that sets it. */
function Row({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/** Why the browser cannot show notifications for the mode picked; null when it can. Asks it once when not asked. */
async function notificationsRefusal(): Promise<string | null> {
  if (typeof Notification === 'undefined' || !window.isSecureContext) {
    return 'Notifications need a supported browser over HTTPS or on this machine, or the desktop app. Sound only is still available.';
  }
  try {
    const answer = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    window.dispatchEvent(new Event(PERMISSION_ASKED));
    if (answer !== 'granted') {
      return 'Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.';
    }
    return null;
  } catch {
    return 'Notifications are unavailable in this browser. Sound only is still available.';
  }
}

/**
 * Settings › Notifications: what a Session's events do in this browser, as t3code's single mode, the in-app
 * toasts, how loud the sounds are, the health alert, and whether this browser lets a notification through. Every choice
 * is kept per browser.
 */
export function NotificationsSection() {
  const [mode, setMode] = useNotificationMode();
  const [inApp, setInApp] = useInAppNotifications();
  const [onlyNeedsYou, setOnlyNeedsYou] = useOnlyNeedsYou();
  const [deviceRequests, setDeviceRequests] = useDeviceRequestAlerts();
  const [mutedUntil, setMutedUntil] = useDeviceRequestsMutedUntil();
  const muted = mutedUntil !== null && Date.parse(mutedUntil) > Date.now() ? new Date(mutedUntil) : null;
  const [volume, setVolume] = useStored(VOLUME_KEY, volumeSchema, DEFAULT_VOLUME);
  const health = useHealthAlert();
  const permission = useAlertPermission();
  // The browser runs on the daemon's machine (ADR 0003); macOS until it is read.
  const os = useStartAtLogin().data?.os ?? 'darwin';
  const [tested, setTested] = useState<TestAlertResult | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const sound = hasNotificationSound(mode);
  const choose = async (next: NotificationMode) => {
    setRefusal(null);
    if (hasNotificationSound(next)) unlockChime();
    if (hasDesktopNotifications(next)) {
      setAsking(true);
      const why = await notificationsRefusal();
      setAsking(false);
      if (why !== null) return setRefusal(why);
    }
    setMode(next);
  };
  const hear = () => {
    unlockChime();
    playChime('completion', true);
  };
  return (
    <div id="notifications" className="mb-8 scroll-mt-6">
      <Section title="Notifications" sub="What this browser does when a Session finishes, fails, or needs you.">
        <div className="divide-y divide-line">
          <Row
            title="Session notifications"
            text={
              refusal ??
              'System alerts when a Session finishes, fails, or needs input or approval. Applies to this browser while the console is open.'
            }
          >
            <Dropdown
              label="Session notifications"
              className="min-w-40"
              value={mode}
              disabled={asking}
              onChange={(next) => void choose(next)}
              options={NOTIFICATION_MODES.map((one) => ({ value: one, label: NOTIFICATION_MODE_LABELS[one] }))}
            />
          </Row>
          <Row
            title="In-app notifications"
            text="Show a toast when another Session finishes, fails, or needs input or approval while this console has focus."
          >
            <Toggle label="In-app notifications" checked={inApp} onChange={setInApp} />
          </Row>
          <Row
            title="Only when a Session needs you"
            text="Skip finished turns: no sound, toast or notification when a turn completes. Approvals, questions, failures and usage limits still notify."
          >
            <Toggle label="Only when a Session needs you" checked={onlyNeedsYou} onChange={setOnlyNeedsYou} />
          </Row>
          <Row
            title="Device join requests"
            text={
              muted && deviceRequests ? (
                <>
                  Muted until{' '}
                  {muted.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}, after you
                  denied a request or chose Not now.{' '}
                  <button
                    type="button"
                    onClick={() => setMutedUntil(null)}
                    className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
                  >
                    Unmute
                  </button>
                </>
              ) : (
                'A system notification when a device asks to connect. The request card in the console shows either way.'
              )
            }
          >
            <Toggle label="Device join requests" checked={deviceRequests} onChange={setDeviceRequests} />
          </Row>
          <Row
            title="Volume"
            text="How loud the sounds are: a rising chime when a turn completes, a repeated note when a Session needs you. Release the slider to hear it."
          >
            <Button className="px-3 py-1.25 text-xs" title="Hear the sound" onClick={hear}>
              Play
            </Button>
            <Slider
              label="Volume"
              className="w-44"
              step={5}
              value={volume}
              disabled={!sound}
              title={sound ? `${volume}%` : 'Choose a mode with sound to set the volume'}
              onChange={setVolume}
              onRelease={hear}
            />
            <span className={`w-10 text-right font-mono text-xs ${sound ? '' : 'opacity-40'}`}>{volume}%</span>
          </Row>
          <Row
            title="Alert when a connection or integration breaks"
            text="A desktop alert when a Connection, Connector or MCP server stops working, and when it recovers."
          >
            <Toggle
              label="Alert when a connection or integration breaks"
              checked={health.health}
              onChange={health.setHealth}
            />
          </Row>
        </div>
        <Row title="Alert status" text={permissionText(permission, os)}>
          <Button
            className="px-3 py-1.25 text-xs"
            title="Show one alert now, to see that this browser and your system let it through"
            onClick={() => void sendTestAlert().then(setTested)}
          >
            Send a test alert
          </Button>
        </Row>
        {(hasDesktopNotifications(mode) || health.health) && permission !== 'allowed' && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            Notifications are on, but this browser has not allowed them for {location.host}, so none will show.
            {permission === 'blocked'
              ? ' Allow notifications for this site in the browser, then send a test.'
              : ' Send a test alert to be asked.'}
          </p>
        )}
        {tested !== null && (
          <p role="status" className="m-0 border-t border-line px-5 py-3 text-xs text-neutral-700">
            {testedText(tested, os)}
          </p>
        )}
        {health.refused && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            The browser did not allow alerts. Allow notifications for this site in the browser, then turn this on again.
          </p>
        )}
      </Section>
    </div>
  );
}

/** Settings › Notifications › Screen reader: what the open Session says aloud, and whether the window title leads with status. */
export function ScreenReaderSection() {
  const [level, setLevel] = useScreenReaderLevel();
  const [windowTitle, setWindowTitle] = useScreenReaderWindowTitle();
  return (
    <div id="screen-reader" className="mb-8 scroll-mt-6">
      <Section title="Screen reader" sub="What a screen reader hears from this browser.">
        <div className="divide-y divide-line">
          <Row
            title="Screen reader announcements"
            text="What a screen reader hears from the open Session: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step."
          >
            <Dropdown
              label="Screen reader announcements"
              className="min-w-40"
              value={level}
              onChange={setLevel}
              options={SCREEN_READER_LEVELS.map((one) => ({ value: one, label: SCREEN_READER_LABELS[one] }))}
            />
          </Row>
          <Row
            title="Screen reader window title"
            text="Start the window title with the Session's status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens and time trackers see it too."
          >
            <Toggle label="Screen reader window title" checked={windowTitle} onChange={setWindowTitle} />
          </Row>
        </div>
      </Section>
    </div>
  );
}
