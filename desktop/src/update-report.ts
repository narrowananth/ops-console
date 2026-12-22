import {
  DESKTOP_APP_REPORT_MS,
  type DesktopAppAction,
  type DesktopUpdateState,
  desktopAppRequestsSchema,
} from '@ops-console/shared';

/** The daemon the app reports to: its own port and the session token from `runtime.json`. */
export type ReportTarget = { url: string; token: string };

export type ReportDeps = {
  target: () => ReportTarget | null;
  state: () => DesktopUpdateState | null;
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<Response>;
  /** Runs what another device asked: check, download or restart to update. */
  act: (action: DesktopAppAction) => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  log: (line: string) => void;
};

/**
 * Tells the daemon the Desktop app's update state every 5 seconds and on each change, so another device sees it under
 * Settings › About and can ask for Check, Download or Restart; each answer carries what was asked since.
 */
export class UpdateReporter {
  private timer: unknown = null;
  private sending: Promise<void> | null = null;
  private again = false;
  private failing = false;

  constructor(private readonly deps: ReportDeps) {}

  start(): void {
    this.schedule();
    void this.send();
  }

  /** The state changed: report it now. */
  changed(): void {
    void this.send();
  }

  stop(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.timer = this.deps.setTimer(() => {
      this.schedule();
      void this.send();
    }, DESKTOP_APP_REPORT_MS);
  }

  /** One report at a time; a change during one sends another right after it. */
  send(): Promise<void> {
    if (this.sending !== null) {
      this.again = true;
      return this.sending;
    }
    this.sending = this.report().finally(() => {
      this.sending = null;
      if (this.again) {
        this.again = false;
        void this.send();
      }
    });
    return this.sending;
  }

  private async report(): Promise<void> {
    const target = this.deps.target();
    const state = this.deps.state();
    if (target === null || state === null) return;
    try {
      const response = await this.deps.fetch(`${target.url}/api/desktop-app`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const answer = desktopAppRequestsSchema.parse(((await response.json()) as { data: unknown }).data);
      this.failing = false;
      for (const action of new Set(answer.actions)) this.deps.act(action);
    } catch (error) {
      // An older daemon, or one restarting: log once until a report gets through.
      if (!this.failing) this.deps.log(`desktop update report failed: ${(error as Error).message}`);
      this.failing = true;
    }
  }
}
