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
import {
  type Confirmations,
  HIDEABLE_PAGES,
  type RepoOrder,
  type UsageBarMode,
  useConfirmations,
  useHiddenPages,
  useRepoOrder,
  useUsageBarMode,
} from './general-preferences';
import { LanguageSection } from './language-section';
import { BackgroundSection } from './maintenance-section';
import { SettingRow } from './setting-row';

/** The sections a link may name after `#`, with their titles, for the command palette's Settings rows. */
export const GENERAL_SECTION_LABELS: Record<string, string> = {
  '#language': 'Language and time',
  '#confirmations': 'Confirmations',
  '#snapshot': 'SnapShot',
  '#sidebar': 'Sidebar and lists',
  '#background': 'Background work',
  '#on-this-machine': 'On this machine',
};

/**
 * Settings › General: the interface language and time format, what this browser asks before it acts, its sidebar, what the console
 * does in the background, and what this machine lets it do.
 */
export function GeneralPane() {
  return (
    <div>
      <LanguageSection />
      <ConfirmationsSection />
      <SnapShotSection />
      <SidebarSection />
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

const CONFIRM_ROWS: { key: keyof Confirmations; title: string; text: string }[] = [
  { key: 'unpin', title: 'Confirm unpin', text: 'Ask before a Session leaves Pinned. Off, it goes at once with Undo.' },
  {
    key: 'archive',
    title: 'Confirm archive',
    text: 'Ask before a Session goes to the Archive. Off, it goes at once with Undo.',
  },
  {
    key: 'delete',
    title: 'Confirm delete',
    text: 'Ask before a Session is deleted. Off, it goes at once, unless its worktree needs a choice.',
  },
  {
    key: 'terminal_close',
    title: 'Confirm terminal close',
    text: 'Ask before deleting a terminal whose command still runs.',
  },
];

/**
 * What this browser asks before it acts, and, in the desktop app, what the quit keys do. The desktop app keeps the
 * quit choice; a browser tab's quit keys belong to the browser.
 */
function ConfirmationsSection() {
  const [confirmations, setConfirmations] = useConfirmations();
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
  const quitKeys = /mac/i.test(navigator.platform) ? 'Cmd+Q' : 'Ctrl+Q';
  const choose = (next: QuitShortcutMode) => {
    if (!bridge || mode === null) return;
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
      <Section title="Confirmations" sub="What this browser asks before it acts.">
        <div className="divide-y divide-line">
          {CONFIRM_ROWS.map((row) => (
            <NotifyRow key={row.key} title={row.title} text={row.text}>
              <Toggle
                label={row.title}
                checked={confirmations[row.key]}
                onChange={(on) => setConfirmations((now) => ({ ...now, [row.key]: on }))}
              />
            </NotifyRow>
          ))}
          {bridge && mode !== null && (
            <NotifyRow
              setting="quit-shortcut"
              title="Quit shortcut"
              text={`What ${quitKeys} does. Hold quits once the keys are held for 1.2 seconds, Double press on a second press within half a second, Direct at once. Quit in the app's menu always quits at once.${error ? ` ${error}` : ''}`}
            >
              <Segmented label="Quit shortcut" hideLabel value={mode} onChange={choose} options={QUIT_SHORTCUTS} />
            </NotifyRow>
          )}
        </div>
      </Section>
    </div>
  );
}

const PAGE_LABELS: Record<(typeof HIDEABLE_PAGES)[number], string> = {
  '/pull-requests': 'Pull requests',
  '/monitor': 'Monitor',
  '/repos': 'Repos',
  '/integrations': 'Integrations',
  '/skills': 'Skills',
};

const REPO_ORDERS: { value: RepoOrder; label: string; title: string }[] = [
  { value: 'name', label: 'Name', title: 'A to Z' },
  { value: 'added', label: 'Newest', title: 'The Repo imported last first' },
  { value: 'sessions', label: 'Most Sessions', title: 'The Repo with the most Sessions first' },
];

const USAGE_BARS: { value: UsageBarMode; label: string; title: string }[] = [
  { value: 'used', label: 'Used', title: 'The bar fills as the window is used' },
  { value: 'remaining', label: 'Remaining', title: 'The bar shows what is left of the window' },
];

/** This browser's sidebar links, the order Repos list in, and which way usage bars fill. */
function SidebarSection() {
  const [hidden, setHidden] = useHiddenPages();
  const [order, setOrder] = useRepoOrder();
  const [bars, setBars] = useUsageBarMode();
  return (
    <div id="sidebar" className="mb-8 scroll-mt-6">
      <Section title="Sidebar and lists" sub="Kept in this browser.">
        <div className="divide-y divide-line">
          <div className="px-5 py-4">
            <div className="font-semibold">Sidebar pages</div>
            <div className="text-xs text-neutral-700">
              The pages the sidebar links. A hidden page still opens from its address and the command palette.
            </div>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
              {HIDEABLE_PAGES.map((path) => (
                <span key={path} className="flex items-center gap-2 text-xs">
                  <Toggle
                    label={`Show ${PAGE_LABELS[path]}`}
                    checked={!hidden.includes(path)}
                    onChange={(on) => setHidden((now) => (on ? now.filter((one) => one !== path) : [...now, path]))}
                  />
                  {PAGE_LABELS[path]}
                </span>
              ))}
            </div>
          </div>
          <NotifyRow title="Repo order" text="How Repos list on the Repos page and in the command palette.">
            <Segmented label="Repo order" hideLabel value={order} onChange={setOrder} options={REPO_ORDERS} />
          </NotifyRow>
          <NotifyRow
            title="Usage bars"
            text="Whether an account's usage bars fill with what is used or show what is left."
          >
            <Segmented label="Usage bars" hideLabel value={bars} onChange={setBars} options={USAGE_BARS} />
          </NotifyRow>
        </div>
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
export const NotifyRow = SettingRow;
