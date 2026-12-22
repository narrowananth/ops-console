import {
  DEFAULT_QUIT_SHORTCUT_MODE,
  QuitShortcutMode,
  quitShortcutModeSchema,
  type SnapShotSettings,
} from '@ops-console/shared';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { MachineSection } from '../agents/machine-section';
import { Section } from '../app/page';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { desktopBridge } from '../lib/desktop';
import { LanguageSection } from './language-section';
import { BackgroundSection } from './maintenance-section';

/** The sections a link may name after `#`, with their titles, for the command palette's Settings rows. */
export const GENERAL_SECTION_LABELS: Record<string, string> = {
  '#language': 'Language and time',
  '#confirmations': 'Confirmations',
  '#snapshot': 'SnapShot',
  '#background': 'Background work',
  '#on-this-machine': 'On this machine',
};

/**
 * Settings › General: the interface language and time format, what the desktop app asks before it quits, what the console
 * does in the background, and what this machine lets it do.
 */
export function GeneralPane() {
  return (
    <div>
      <LanguageSection />
      <ConfirmationsSection />
      <SnapShotSection />
      <BackgroundSection />
      <MachineSection />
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

/**
 * The SnapShot shortcut the Desktop app registers: a switch, the keys, and a line when another app owns them. Only the
 * Desktop app shows it.
 */
function SnapShotSection() {
  const [snapshot] = useState(() => desktopBridge()?.snapshot ?? null);
  const [state, setState] = useState<SnapShotSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    snapshot?.state().then(setState, () => setState(null));
  }, [snapshot]);
  if (!snapshot || state === null) return null;
  const toggle = (enabled: boolean) => {
    setError(null);
    snapshot.setEnabled(enabled).then(setState, () => setError('The desktop app could not save the choice.'));
  };
  const taken = state.enabled && !state.registered;
  return (
    <div id="snapshot" className="mb-8 scroll-mt-6">
      <Section title="SnapShot" sub="Capture another app's window or a region into the open Session's Draft.">
        <NotifyRow
          title="SnapShot shortcut"
          text={`${state.shortcut} opens the system's screenshot tool from any app. The capture, with the window's text where the system gives it, goes into the open Session's Draft.${
            taken ? ` Another app owns ${state.shortcut}, so it does nothing here.` : ''
          }${error ? ` ${error}` : ''}`}
        >
          <Toggle label="SnapShot shortcut" checked={state.enabled} onChange={toggle} />
        </NotifyRow>
      </Section>
    </div>
  );
}

/** One row of a section: what it does, and the control that sets it. */
export function NotifyRow({ title, text, children }: { title: string; text: string; children: ReactNode }) {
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
