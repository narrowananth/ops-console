import {
  DESKTOP_APP_REPORT_MS,
  DesktopAppAction,
  type DesktopUpdateState,
  desktopAppRequestsSchema,
} from '@ops-console/shared';

export type AppReportDeps = {
  /** The console the app is signed in to, or null while it is not. */
  console: () => { origin: string; token: string } | null;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  state: () => DesktopUpdateState | null;
  /** Runs what another device asked: a check, a download or an install, as the operator's own. */
  act: (action: DesktopAppAction) => void;
  setInterval: (run: () => void, ms: number) => unknown;
  clearInterval: (timer: unknown) => void;
  log: (line: string) => void;
};

/**
 * The Desktop app report: the app `PUT`s its update state to its daemon every 5 seconds and on each change, and runs
 * the update actions the answer names, so a browser or a Paired device can see and move the update.
 */
export class AppReport {
  private timer: unknown = null;
  private sending = false;
  private again = false;

  constructor(private readonly deps: AppReportDeps) {}

  start(): void {
    this.timer ??= this.deps.setInterval(() => void this.send(), DESKTOP_APP_REPORT_MS);
    void this.send();
  }

  stop(): void {
    if (this.timer !== null) this.deps.clearInterval(this.timer);
    this.timer = null;
  }

  /** Reports now; a report asked for while one is out goes once that one is back. */
  async send(): Promise<void> {
    if (this.sending) {
      this.again = true;
      return;
    }
    const at = this.deps.console();
    const state = this.deps.state();
    if (at === null || state === null) return;
    this.sending = true;
    try {
      const answer = await this.deps.fetch(`${at.origin}/api/desktop-app`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${at.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      if (!answer.ok) return;
      const parsed = desktopAppRequestsSchema.safeParse(((await answer.json()) as { data?: unknown }).data);
      // An install quits the app: it runs last.
      const actions = parsed.success ? parsed.data.actions : [];
      for (const action of actions.filter((one) => one !== DesktopAppAction.Install)) this.deps.act(action);
      if (actions.includes(DesktopAppAction.Install)) this.deps.act(DesktopAppAction.Install);
    } catch (error) {
      // An older daemon has no such route, and a daemon restarting answers nothing: the next report tries again.
      this.deps.log(`desktop app report failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.sending = false;
      if (this.again) {
        this.again = false;
        void this.send();
      }
    }
  }
}
