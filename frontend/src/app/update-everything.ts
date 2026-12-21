import {
  AgentCliStatus,
  type AgentClis,
  compareVersions,
  type DesktopUpdateState,
  type UpdateState,
  UpdateStatus,
  UpdateWhen,
} from '@ops-console/shared';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { desktopBridge } from '../lib/desktop';
import { useDesktopUpdates } from '../lib/desktop-state';
import { useAgentClis, useInstallUpdate, useUpdateAgentCli, useUpdates } from '../lib/queries';

/** One thing Update everything updates: the daemon, an agent's CLI, or the Desktop app. */
export type PartStatus = 'waiting' | 'updating' | 'downloading' | 'ready' | 'restarting' | 'done' | 'failed';
export type Part = {
  id: string;
  label: string;
  from: string | null;
  to: string;
  status: PartStatus;
  /** Why it failed, or a step under way. */
  detail: string | null;
  progress: number | null;
};
export type Skip = { label: string; reason: string };
export type Plan = { parts: Part[]; skipped: Skip[]; runsGoing: number; carryOn: boolean };

/**
 * What Update everything would update now, and what it leaves and why, as t3code's dialog lists them: the agent CLIs
 * that are behind, the daemon when a newer release of its track is out, and in the Desktop app the app itself.
 */
export function planUpdate(input: {
  daemon: UpdateState | null | undefined;
  clis: AgentClis | null | undefined;
  desktop: DesktopUpdateState | null;
}): Plan {
  const parts: Part[] = [];
  const skipped: Skip[] = [];
  const part = (id: string, label: string, from: string | null, to: string): Part => ({
    id,
    label,
    from,
    to,
    status: 'waiting',
    detail: null,
    progress: null,
  });
  for (const cli of input.clis?.clis ?? []) {
    if (cli.status !== AgentCliStatus.Behind || cli.latest === null) continue;
    if (cli.command === null)
      skipped.push({ label: cli.name, reason: `needs a manual update: ${cli.manual ?? ''}`.trim() });
    else if (cli.runs_going > 0) skipped.push({ label: cli.name, reason: `${cli.runs_going} running` });
    else if (cli.updating) skipped.push({ label: cli.name, reason: 'already updating' });
    else parts.push(part(`cli:${cli.id}`, `${cli.name} CLI`, cli.version, cli.latest));
  }
  const daemon = input.daemon;
  if (daemon) {
    const latest = daemon.latest;
    const newer = latest !== null && compareVersions(latest.version, daemon.current) > 0;
    if (daemon.status === UpdateStatus.Disabled) {
      if (daemon.policy.message) skipped.push({ label: 'Ops Console daemon', reason: daemon.policy.message });
    } else if (daemon.status === UpdateStatus.Updating) {
      skipped.push({ label: 'Ops Console daemon', reason: 'already updating' });
    } else if (newer && latest) {
      parts.push(part('daemon', 'Ops Console daemon', daemon.current, latest.version));
    }
  }
  const desktop = input.desktop;
  if (desktop?.available_version) {
    if (desktop.status === 'disabled') {
      skipped.push({ label: 'Desktop app', reason: desktop.blocker ?? 'cannot update itself here' });
    } else if (['available', 'downloading', 'downloaded'].includes(desktop.status)) {
      parts.push(part('desktop', 'Desktop app', desktop.version, desktop.available_version));
    }
  }
  return { parts, skipped, runsGoing: daemon?.runs_going ?? 0, carryOn: daemon?.continue_after_restart ?? true };
}

/** The line about running agent runs in the confirm, as t3code's. */
export function runsLine(plan: Plan): string | null {
  if (plan.runsGoing === 0 || !plan.parts.some((one) => one.id === 'daemon')) return null;
  const runs = `${plan.runsGoing} running agent ${plan.runsGoing === 1 ? 'run' : 'runs'}`;
  return plan.carryOn
    ? `${runs} will be interrupted and can resume after the restart.`
    : `${runs} will be interrupted. Carry on runs after a restart is off.`;
}

/** The sidebar button's hover line: what one press updates. */
export function previewLine(plan: Plan): string {
  const names: string[] = [];
  if (plan.parts.some((one) => one.id === 'desktop')) names.push('this app');
  if (plan.parts.some((one) => one.id === 'daemon')) names.push('the daemon');
  const clis = plan.parts.filter((one) => one.id.startsWith('cli:')).length;
  if (clis > 0) names.push(`${clis} agent ${clis === 1 ? 'CLI' : 'CLIs'}`);
  if (names.length === 0) return 'Everything is up to date';
  const last = names.pop();
  return `Update ${names.length > 0 ? `${names.join(', ')} and ${last}` : last}`;
}

/** A run in this browser's storage, so a daemon restart or an app relaunch picks it up again. */
export type Run = {
  started_at: number;
  parts: Part[];
  phase: 'updating' | 'countdown' | 'postponed' | 'installing' | 'finished';
  /** When the Desktop app restarts, during the countdown. */
  restart_at: number | null;
};

const KEY = 'ops-console.update-everything';
/** A finished run shows this long; one waiting on the daemon this long before it counts as failed, as t3code's. */
export const KEEP_MS = 10 * 60_000;
export const DAEMON_BACK_MS = 32 * 60_000;
/** The Desktop app restarts last, after this countdown, which Later stops. */
export const RESTART_COUNTDOWN_MS = 5_000;

const watchers = new Set<() => void>();
let cached: { raw: string | null; run: Run | null } = { raw: null, run: null };

function readRun(): Run | null {
  const raw = localStorage.getItem(KEY);
  if (raw === cached.raw) return cached.run;
  let run: Run | null = null;
  try {
    run = raw ? (JSON.parse(raw) as Run) : null;
  } catch {
    run = null;
  }
  const waitingOnDaemon = run?.parts.some((one) => one.id === 'daemon' && one.status === 'restarting');
  if (run && Date.now() - run.started_at > (waitingOnDaemon ? DAEMON_BACK_MS : KEEP_MS)) run = null;
  cached = { raw, run };
  return run;
}

export function writeRun(run: Run | null): void {
  if (run === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(run));
  for (const notify of watchers) notify();
}

function useRun(): Run | null {
  return useSyncExternalStore((notify) => {
    watchers.add(notify);
    return () => void watchers.delete(notify);
  }, readRun);
}

const settled = (status: PartStatus) => status === 'done' || status === 'failed';

/**
 * Update everything, as t3code's: the agent CLIs and the Desktop app's download start together; the daemon installs
 * once the CLIs are through and restarts; the Desktop app restarts last, after a five-second countdown with Later.
 * Progress per part survives the daemon's restart; Retry runs the failed parts again.
 */
export function useUpdateEverything() {
  const daemon = useUpdates().data?.data;
  const clis = useAgentClis().data;
  const desktop = useDesktopUpdates();
  const run = useRun();
  const updateCli = useUpdateAgentCli();
  const install = useInstallUpdate();
  const plan = planUpdate({ daemon, clis, desktop });
  const latest = useRef({ updateCli, install });
  latest.current = { updateCli, install };

  const patch = useCallback((id: string, change: Partial<Part>) => {
    const now = readRun();
    if (!now) return;
    writeRun({ ...now, parts: now.parts.map((one) => (one.id === id ? { ...one, ...change } : one)) });
  }, []);

  const startParts = useCallback(
    (parts: Part[]) => {
      for (const one of parts) {
        if (one.id.startsWith('cli:')) {
          patch(one.id, { status: 'updating', detail: null });
          latest.current.updateCli.mutate(one.id.slice(4) as never, {
            onError: (error) => patch(one.id, { status: 'failed', detail: error.message }),
          });
        } else if (one.id === 'desktop') {
          patch(one.id, { status: 'downloading', detail: null });
          void desktopBridge()?.updates?.download();
        }
      }
    },
    [patch],
  );

  const start = useCallback(
    (only?: string[]) => {
      const base = only ? (readRun()?.parts ?? []) : plan.parts;
      const parts = base.map((one) =>
        !only || only.includes(one.id) ? { ...one, status: 'waiting' as const, detail: null } : one,
      );
      writeRun({ started_at: Date.now(), parts, phase: 'updating', restart_at: null });
      startParts(parts.filter((one) => !only || only.includes(one.id)));
    },
    [plan.parts, startParts],
  );

  // Each CLI's Update ends with its last outcome.
  useEffect(() => {
    if (!run || !clis) return;
    for (const one of run.parts) {
      if (!one.id.startsWith('cli:') || one.status !== 'updating') continue;
      const cli = clis.clis.find((c) => `cli:${c.id}` === one.id);
      if (!cli || cli.updating || cli.last === null || Date.parse(cli.last.at) < run.started_at) continue;
      patch(
        one.id,
        cli.last.ok ? { status: 'done', detail: cli.last.message } : { status: 'failed', detail: cli.last.message },
      );
    }
  }, [run, clis, patch]);

  // The Desktop app's download.
  useEffect(() => {
    const one = run?.parts.find((p) => p.id === 'desktop');
    if (!run || !one || !desktop || settled(one.status)) return;
    if (desktop.status === 'downloaded' && one.status !== 'ready') patch('desktop', { status: 'ready', progress: 100 });
    else if (desktop.status === 'downloading' && desktop.progress !== one.progress)
      patch('desktop', { progress: desktop.progress });
    else if (desktop.status === 'available' && desktop.error_context === 'download' && one.status === 'downloading') {
      patch('desktop', { status: 'failed', detail: desktop.error });
    }
  }, [run, desktop, patch]);

  // The daemon, once every CLI is through: it installs and restarts; it is done once it answers on the new version.
  useEffect(() => {
    const one = run?.parts.find((p) => p.id === 'daemon');
    if (!run || !one || !daemon) return;
    if (one.status === 'waiting') {
      const clisThrough = run.parts.filter((p) => p.id.startsWith('cli:')).every((p) => settled(p.status));
      if (!clisThrough) return;
      patch('daemon', { status: 'updating' });
      latest.current.install.mutate(
        { when: UpdateWhen.Now, version: one.to },
        {
          onSuccess: () => patch('daemon', { status: 'restarting' }),
          onError: (error) => patch('daemon', { status: 'failed', detail: error.message }),
        },
      );
    } else if (one.status === 'restarting' || one.status === 'updating') {
      if (daemon.current === one.to) patch('daemon', { status: 'done' });
      else if (daemon.status === UpdateStatus.Failed && daemon.error)
        patch('daemon', { status: 'failed', detail: daemon.error });
      else if (Date.now() - run.started_at > DAEMON_BACK_MS)
        patch('daemon', { status: 'failed', detail: 'Not back after 32 minutes' });
    }
  }, [run, daemon, patch]);

  // The Desktop app restarts last: a countdown once everything else is through.
  useEffect(() => {
    if (!run || run.phase !== 'updating') return;
    const others = run.parts.filter((p) => p.id !== 'desktop');
    if (!others.every((p) => settled(p.status))) return;
    const app = run.parts.find((p) => p.id === 'desktop');
    if (app?.status === 'ready')
      writeRun({ ...run, phase: 'countdown', restart_at: Date.now() + RESTART_COUNTDOWN_MS });
    else if (!app || settled(app.status)) writeRun({ ...run, phase: 'finished' });
  }, [run]);
  useEffect(() => {
    if (run?.phase !== 'countdown' || run.restart_at === null) return;
    const timer = setTimeout(
      () => {
        writeRun({
          ...run,
          phase: 'installing',
          parts: run.parts.map((p) => (p.id === 'desktop' ? { ...p, status: 'restarting' } : p)),
        });
        desktopBridge()?.updates?.install();
      },
      Math.max(0, run.restart_at - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [run]);

  const later = useCallback(() => {
    const now = readRun();
    if (now?.phase === 'countdown') writeRun({ ...now, phase: 'postponed', restart_at: null });
  }, []);
  const restartNow = useCallback(() => {
    const now = readRun();
    if (now) writeRun({ ...now, phase: 'installing' });
    desktopBridge()?.updates?.install();
  }, []);
  const retry = useCallback(() => {
    const failed =
      readRun()
        ?.parts.filter((p) => p.status === 'failed')
        .map((p) => p.id) ?? [];
    if (failed.length > 0) start(failed);
  }, [start]);
  const dismiss = useCallback(() => writeRun(null), []);

  return { plan, run, start: () => start(), later, restartNow, retry, dismiss };
}

/** From this long on, the button names the part still going. */
export const SLOW_AFTER_MS = 3 * 60_000;

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The sidebar button's text while a run goes, as t3code's capsule. */
export function runLine(run: Run, now: number): string {
  const failed = run.parts.filter((p) => p.status === 'failed');
  if (failed.length > 0 && run.parts.every((p) => settled(p.status) || p.status === 'ready')) {
    return failed.length === 1 ? `${failed[0]?.label} failed` : `${failed.length} failed`;
  }
  if (run.phase === 'countdown' && run.restart_at !== null) {
    return `Restart in ${Math.max(0, Math.ceil((run.restart_at - now) / 1000))}s`;
  }
  if (run.phase === 'postponed') return 'Restart to update';
  if (run.phase === 'installing') return 'Restarting…';
  const downloading = run.parts.find((p) => p.status === 'downloading' && p.progress !== null);
  const done = run.parts.filter((p) => settled(p.status) || p.status === 'ready').length;
  // After three minutes, the part still going and how long it has taken.
  const elapsed = now - run.started_at;
  const slowest = run.parts.find((p) => !settled(p.status) && p.status !== 'ready');
  if (elapsed > SLOW_AFTER_MS && slowest) return `${slowest.label} · ${duration(elapsed)}`;
  if (downloading && done < run.parts.length) return `Downloading ${downloading.progress}%`;
  return `${done} of ${run.parts.length} updated`;
}
