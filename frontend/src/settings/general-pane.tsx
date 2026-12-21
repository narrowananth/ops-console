import {
  DEFAULT_QUIT_SHORTCUT_MODE,
  FollowUpBehavior,
  QuitShortcutMode,
  quitShortcutModeSchema,
  type StartAtLogin,
} from '@ops-console/shared';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  type AlertPermission,
  sendTestAlert,
  type TestAlertResult,
  useAlertPermission,
  useDesktopAlerts,
} from '../agent-runs/alerts';
import { MachineSection } from '../agents/machine-section';
import { Section } from '../app/page';
import { type DisplaySize, useUi } from '../app/ui-store';
import { Button } from '../components/ui/button';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { CHIME_KEY, chimeSchema, DEFAULT_VOLUME, playChime, unlockChime, VOLUME_KEY, volumeSchema } from '../lib/chime';
import { useFollowUpBehavior } from '../lib/follow-up';
import { useAgentSettings, usePatchSettings, useStartAtLogin } from '../lib/queries';
import { useStored } from '../lib/remember';
import { SideChatOpenIn, useSideChatOpenIn } from '../workspace/side-chats';
import { LanguageSection } from './language-section';
import { MaintenanceSection } from './maintenance-section';

/** The sections a link may name after `#`: the page scrolls to it once drawn. */
export const GENERAL_SECTIONS = [
  '#display',
  '#language',
  '#handoff',
  '#chat',
  '#confirmations',
  '#notifications',
  '#on-this-machine',
  '#maintenance',
];

/** Settings › General: how this browser draws the console, what it does when the agent is done, this machine and its upkeep. */
export function GeneralPane() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!GENERAL_SECTIONS.includes(hash)) return;
    const frame = requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [hash]);
  return (
    <div>
      <DisplaySection />
      <LanguageSection />
      <HandoffSection />
      <ChatSection />
      <ConfirmationsSection />
      <NotificationsSection />
      <MachineSection />
      <MaintenanceSection />
    </div>
  );
}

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
      return `Allowed for ${location.host}. An alert shows while this console is open in a tab you are not looking at, so none shows while you are on this page. If a test shows nothing, check ${settings} for this browser, and ${quiet}.`;
    case 'blocked':
      return `Blocked in this browser for ${location.host}, so no alert below can show. Allow notifications for this site in the browser's site settings.`;
    case 'not-asked':
      return `Not asked yet for ${location.host}. Turning an alert on, or sending a test, asks the browser once.`;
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

const DISPLAY_SIZES: { value: DisplaySize; label: string; title: string }[] = [
  { value: 'small', label: 'Small', title: '80%, as the browser zoomed to 80%' },
  { value: 'medium', label: 'Medium', title: '90%, as the browser zoomed to 90%' },
  { value: 'large', label: 'Large', title: "100%, the browser's own size" },
];

/** How large this browser draws the console. The browser keeps the choice; Medium until one is made. */
function DisplaySection() {
  const size = useUi((state) => state.displaySize);
  const setSize = useUi((state) => state.setDisplaySize);
  return (
    <div id="display" className="mb-8 scroll-mt-6">
      <Section title="Display" sub="How large this browser draws the console.">
        <NotifyRow
          title="Display size"
          text="Small is 80%, Medium 90% and Large 100%, as the browser's own zoom. Text, buttons and panels all scale."
        >
          <Segmented label="Display size" hideLabel value={size} onChange={setSize} options={DISPLAY_SIZES} />
        </NotifyRow>
      </Section>
    </div>
  );
}

const FOLLOW_UPS: { value: FollowUpBehavior; label: string; title: string }[] = [
  {
    value: FollowUpBehavior.Steer,
    label: 'Steer',
    title: 'Enter puts the message into the turn the agent is running; it reads it at its next step.',
  },
  {
    value: FollowUpBehavior.Queue,
    label: 'Queue',
    title: 'Enter queues the message; it goes out when the turn ends.',
  },
];

const SIDE_CHAT_PLACES: { value: SideChatOpenIn; label: string; title: string }[] = [
  {
    value: SideChatOpenIn.Panel,
    label: 'Right panel',
    title: 'A side chat opens as a tab beside its Session, which stays in view. Cmd or Ctrl click opens the main view.',
  },
  { value: SideChatOpenIn.Main, label: 'Main view', title: 'A side chat opens in place of its Session.' },
];

/**
 * What Enter does in the composer while the agent works, and where side chats open. This browser keeps both choices.
 */
function ChatSection() {
  const [followUp, setFollowUp] = useFollowUpBehavior();
  const [sideChatsIn, setSideChatsIn] = useSideChatOpenIn();
  return (
    <div id="chat" className="mb-8 scroll-mt-6">
      <Section title="Chat" sub="How the composer sends while the agent works.">
        <NotifyRow
          title="Follow-up behaviour"
          text="Steer puts a message into the running turn. Queue holds it for when the turn ends. mod+Enter does the other one."
        >
          <Segmented
            label="Follow-up behaviour"
            hideLabel
            value={followUp}
            onChange={setFollowUp}
            options={FOLLOW_UPS}
          />
        </NotifyRow>
        <NotifyRow
          title="Open side chats in"
          text="Side chats ask a side question with the Session's context while it keeps working."
        >
          <Segmented
            label="Open side chats in"
            hideLabel
            value={sideChatsIn}
            onChange={setSideChatsIn}
            options={SIDE_CHAT_PLACES}
          />
        </NotifyRow>
      </Section>
    </div>
  );
}

/** The Quit shortcut setting the desktop app keeps; null in a browser, or a desktop app too old to have it. */
function quitShortcutBridge(): {
  getQuitShortcut: () => Promise<unknown>;
  setQuitShortcut: (mode: QuitShortcutMode) => Promise<unknown>;
} | null {
  const bridge: unknown = (window as { opsConsoleDesktop?: unknown }).opsConsoleDesktop;
  if (typeof bridge !== 'object' || bridge === null) return null;
  const { getQuitShortcut, setQuitShortcut } = bridge as Record<string, unknown>;
  if (typeof getQuitShortcut !== 'function' || typeof setQuitShortcut !== 'function') return null;
  return bridge as ReturnType<typeof quitShortcutBridge>;
}

const QUIT_SHORTCUTS: { value: QuitShortcutMode; label: string; title: string }[] = [
  { value: QuitShortcutMode.Hold, label: 'Hold', title: 'Quit once the keys are held for 1.2 seconds' },
  { value: QuitShortcutMode.DoublePress, label: 'Double press', title: 'Quit on a second press within half a second' },
  { value: QuitShortcutMode.Direct, label: 'Direct', title: 'Quit at the first press' },
];

/**
 * What the quit keys do in the desktop app, which keeps the choice. Only the desktop app shows it: a browser tab's
 * quit keys belong to the browser.
 */
function ConfirmationsSection() {
  const [bridge] = useState(quitShortcutBridge);
  const [mode, setMode] = useState<QuitShortcutMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    bridge.getQuitShortcut().then(
      (read) => setMode(quitShortcutModeSchema.safeParse(read).data ?? DEFAULT_QUIT_SHORTCUT_MODE),
      () => setMode(DEFAULT_QUIT_SHORTCUT_MODE),
    );
  }, [bridge]);
  if (!bridge || mode === null) return null;
  const quitKeys = /mac/i.test(navigator.platform) ? 'Cmd+Q' : 'Ctrl+Q';
  const choose = (next: QuitShortcutMode) => {
    const before = mode;
    setMode(next);
    setError(null);
    bridge.setQuitShortcut(next).catch(() => {
      setMode(before);
      setError('The desktop app could not save the choice.');
    });
  };
  return (
    <div id="confirmations" className="mb-8 scroll-mt-6">
      <Section title="Confirmations" sub="What the desktop app asks before it acts.">
        <NotifyRow
          title="Quit shortcut"
          text={`What ${quitKeys} does. Hold quits once the keys are held for 1.2 seconds, Double press on a second press within half a second, Direct at once. Quit in the app's menu always quits at once.${error ? ` ${error}` : ''}`}
        >
          <Segmented label="Quit shortcut" hideLabel value={mode} onChange={choose} options={QUIT_SHORTCUTS} />
        </NotifyRow>
      </Section>
    </div>
  );
}

const HANDOFF_MIN = 1_024;
const HANDOFF_MAX = 64_000;
const HANDOFF_DEFAULT = 16_000;
const FIELD =
  'w-24 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

/**
 * Handoff size: how much of the earlier conversation a Session carries when it moves to another agent program
 * (docs/specs/handoff-token-budget.md). The daemon keeps it.
 */
function HandoffSection() {
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const saved = settings.data?.data.handoff_tokens ?? HANDOFF_DEFAULT;
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? String(saved);
  const parsed = Number(shown);
  const valid = Number.isInteger(parsed) && parsed >= HANDOFF_MIN && parsed <= HANDOFF_MAX;
  return (
    <div id="handoff" className="mb-8 scroll-mt-6">
      <Section title="Handoff" sub="What a Session carries when it moves to another agent program.">
        <NotifyRow
          title="Handoff size"
          text="How much of the earlier conversation a Session carries when it moves to another agent. The agent can read the rest with read_session."
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              aria-label="Handoff size"
              min={HANDOFF_MIN}
              max={HANDOFF_MAX}
              step={1_024}
              disabled={settings.isLoading}
              value={shown}
              onChange={(event) => setTyped(event.target.value)}
              onBlur={() => {
                if (!valid) return;
                if (parsed !== saved) patch.mutate({ handoff_tokens: parsed });
                setTyped(null);
              }}
              className={FIELD}
            />
            <span className="text-xs text-neutral-700">tokens</span>
          </div>
        </NotifyRow>
        {!valid && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Pick a whole number from {HANDOFF_MIN.toLocaleString()} to {HANDOFF_MAX.toLocaleString()}.
          </p>
        )}
        {settings.isError && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Could not read the setting: {settings.error.message}
          </p>
        )}
        {patch.error && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Not saved: {patch.error.message}
          </p>
        )}
      </Section>
    </div>
  );
}

/** One row of Notifications: what it does, and the control that sets it. */
function NotifyRow({ title, text, children }: { title: string; text: string; children: ReactNode }) {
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

/**
 * What this browser does when the agent is done: the chime and how loud it is, and the desktop alerts. Every choice is
 * kept per browser, like the theme.
 */
function NotificationsSection() {
  const [on, setOn] = useStored(CHIME_KEY, chimeSchema, true);
  const [volume, setVolume] = useStored(VOLUME_KEY, volumeSchema, DEFAULT_VOLUME);
  const alerts = useDesktopAlerts();
  const permission = useAlertPermission();
  // The browser runs on the daemon's machine (ADR 0003); macOS until it is read.
  const os = useStartAtLogin().data?.os ?? 'darwin';
  const [tested, setTested] = useState<TestAlertResult | null>(null);
  const anyOn = alerts.needs || alerts.ends || alerts.health;
  const hear = () => {
    unlockChime();
    playChime('done', true);
  };
  return (
    <div id="notifications" className="mb-8 scroll-mt-6">
      <Section title="Notifications" sub="What this browser does when the agent is done, or needs you.">
        <div className="divide-y divide-line">
          <NotifyRow
            title="Sound when the agent finishes"
            text="A soft two-note chime when a run you started ends: rising when it finished, falling when it failed. Monitor and pull request jobs stay quiet."
          >
            <Button className="px-3 py-1.25 text-xs" title="Hear the chime" onClick={hear}>
              Play
            </Button>
            <Toggle label="Sound when the agent finishes" checked={on} onChange={setOn} />
          </NotifyRow>
          <NotifyRow title="Volume" text="How loud the chime is. Release the slider to hear it.">
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={volume}
              disabled={!on}
              aria-label="Volume"
              title={on ? `${volume}%` : 'Turn the sound on to set the volume'}
              onChange={(event) => setVolume(Number(event.target.value))}
              onPointerUp={hear}
              onKeyUp={hear}
              className="w-44 accent-accent disabled:cursor-default disabled:opacity-40"
            />
            <span className={`w-10 text-right font-mono text-xs ${on ? '' : 'opacity-40'}`}>{volume}%</span>
          </NotifyRow>
          <NotifyRow
            title="Alert when a run needs me"
            text="A desktop alert while this console is open in a tab you are not looking at."
          >
            <Toggle label="Alert when a run needs me" checked={alerts.needs} onChange={alerts.setNeeds} />
          </NotifyRow>
          <NotifyRow
            title="Alert when a run ends"
            text="A desktop alert when a run finishes, fails or stops, in a tab you are not looking at."
          >
            <Toggle label="Alert when a run ends" checked={alerts.ends} onChange={alerts.setEnds} />
          </NotifyRow>
          <NotifyRow
            title="Alert when a connection or integration breaks"
            text="A desktop alert when a Connection, Connector or MCP server stops working, and when it recovers."
          >
            <Toggle
              label="Alert when a connection or integration breaks"
              checked={alerts.health}
              onChange={alerts.setHealth}
            />
          </NotifyRow>
        </div>
        <NotifyRow title="Alert status" text={permissionText(permission, os)}>
          <Button
            className="px-3 py-1.25 text-xs"
            title="Show one alert now, to see that this browser and your Mac let it through"
            onClick={() => void sendTestAlert().then(setTested)}
          >
            Send a test alert
          </Button>
        </NotifyRow>
        {anyOn && permission !== 'allowed' && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            An alert is on, but this browser has not allowed desktop alerts for {location.host}, so none will show.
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
        {alerts.refused && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            The browser did not allow alerts. Allow notifications for this site in the browser, then turn this on again.
          </p>
        )}
      </Section>
    </div>
  );
}
