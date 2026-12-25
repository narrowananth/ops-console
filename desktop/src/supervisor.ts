import type { Runtime } from '@ops-console/shared';

/** t3code's restart backoff: half a second, doubling, at most ten seconds; it never gives up. */
export const INITIAL_RESTART_MS = 500;
export const MAX_RESTART_MS = 10_000;
/** The recovery page shows from this attempt on. */
export const RECOVERY_FROM_ATTEMPT = 3;
/** How often the app asks whether the daemon still answers. */
export const HEALTH_EVERY_MS = 5_000;

export function restartDelay(attempt: number): number {
  return Math.min(INITIAL_RESTART_MS * 2 ** attempt, MAX_RESTART_MS);
}

export type SupervisorDeps = {
  /** The daemon answering health now, or null. */
  running: () => Promise<Runtime | null>;
  /** Runs `ops-console start`, which waits for the daemon. */
  start: () => Promise<{ code: number; output: string }>;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  /** The daemon answers (again): the window loads it signed in. */
  up: (runtime: Runtime) => void;
  /** Starting keeps failing: the recovery page shows `reason` and what `start` printed. */
  failing: (failure: { attempt: number; reason: string; output: string }) => void;
  log: (line: string) => void;
};

/**
 * Keeps the daemon the Desktop app shows running, as t3code's backend manager keeps its server: it watches health, and
 * when the daemon stops answering it starts it through the installed command with a growing delay, for as long as it
 * takes. The Service manager still owns the daemon; the app only asks it to start.
 */
export class DaemonSupervisor {
  private attempt = 0;
  private timer: unknown = null;
  private restarting = false;
  private stopped = false;
  private last: Runtime | null = null;

  constructor(private readonly deps: SupervisorDeps) {}

  /** Watches a daemon that answers now. */
  watch(runtime: Runtime): void {
    this.last = runtime;
    this.attempt = 0;
    this.schedule(HEALTH_EVERY_MS, () => void this.poll());
  }

  /** Starting failed at launch, which the main window shows: keep trying in the background. */
  failedAtLaunch(): void {
    this.attempt = 1;
    this.schedule(restartDelay(this.attempt), () => void this.restart());
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
  }

  private schedule(ms: number, run: () => void): void {
    if (this.stopped) return;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      run();
    }, ms);
  }

  private async poll(): Promise<void> {
    const running = await this.deps.running();
    if (running) {
      // A new token or port (the daemon restarted on its own, as after an update): sign in again.
      if (this.last && (running.token !== this.last.token || running.port !== this.last.port)) this.deps.up(running);
      this.last = running;
      this.schedule(HEALTH_EVERY_MS, () => void this.poll());
      return;
    }
    this.deps.log('the daemon stopped answering; starting it');
    this.schedule(restartDelay(this.attempt), () => void this.restart());
  }

  /** Starts the daemon now: the backoff's own step, and the recovery page's Try again. */
  async restart(): Promise<void> {
    if (this.restarting) return;
    this.restarting = true;
    try {
      const started = await this.deps.start();
      const running = started.code === 0 ? await this.deps.running() : null;
      if (running) {
        this.attempt = 0;
        this.last = running;
        this.deps.up(running);
        this.schedule(HEALTH_EVERY_MS, () => void this.poll());
        return;
      }
      this.attempt += 1;
      const reason =
        started.code === 0 ? 'the daemon did not answer after it started' : `ops-console start exited ${started.code}`;
      this.deps.log(`daemon start attempt ${this.attempt} failed: ${reason}`);
      if (this.attempt >= RECOVERY_FROM_ATTEMPT) {
        this.deps.failing({ attempt: this.attempt, reason, output: started.output });
      }
      this.schedule(restartDelay(this.attempt), () => void this.restart());
    } finally {
      this.restarting = false;
    }
  }
}

/** What the recovery page offers beside Copy details and Quit. */
export type RecoveryOffer =
  | { kind: 'update'; version: string }
  | { kind: 'downloading'; version: string; progress: number }
  | { kind: 'checking' }
  | { kind: 'managed' }
  | { kind: 'releases' };

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** The text Copy details puts on the clipboard. */
export function recoveryDetails(
  version: string,
  platform: string,
  arch: string,
  reason: string,
  output: string,
): string {
  return `Ops Console ${version} (${platform} ${arch}) could not start.\n${reason}\n\n${output}`;
}

/**
 * The recovery page, as t3code's: why the console could not start, what may fix it, what `start` printed, and that
 * the app keeps trying. Its buttons are links the app catches (`https://startup-recovery.invalid/<action>`); the page
 * runs no script. `bar` is for the main window, which has no title bar: a strip to drag it by, and the text in the
 * middle, as the status page has it.
 */
export function recoveryPage(input: {
  reason: string;
  output: string;
  offer: RecoveryOffer;
  version: string;
  logFile: string;
  bar: boolean;
}): string {
  const action = (name: string, label: string) =>
    `<a class="button" href="https://startup-recovery.invalid/${name}">${escapeHtml(label)}</a>`;
  const offer =
    input.offer.kind === 'update'
      ? `<p>Version ${escapeHtml(input.offer.version)} of the desktop app is available. It can contain a fix.</p>${action('update', `Update to ${input.offer.version}`)}`
      : input.offer.kind === 'downloading'
        ? `<p>Downloading ${escapeHtml(input.offer.version)} (${input.offer.progress}%)…</p>`
        : input.offer.kind === 'checking'
          ? '<p>Checking for a newer version…</p>'
          : input.offer.kind === 'managed'
            ? "<p>Your organization's managed policy stopped Ops Console from starting. Send the details below to your IT administrator.</p>"
            : action('releases', 'Open releases');
  return `<!doctype html><html${input.bar ? ' data-window-bar' : ''}><head><meta charset="utf-8"><title>Ops Console could not start</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>:root{color-scheme:light dark;font:14px/1.5 system-ui,sans-serif}body{margin:0;padding:1.5rem}
h1{font-size:1.1rem;margin:0 0 .5rem}pre{white-space:pre-wrap;word-break:break-word;font-size:12px;padding:.75rem;border-radius:8px;
background:color-mix(in srgb,currentColor 8%,transparent);max-height:12rem;overflow:auto}
.button{display:inline-block;margin:.25rem .5rem .25rem 0;padding:.3rem .8rem;border-radius:8px;border:1px solid currentColor;text-decoration:none;color:inherit}
footer{font-size:12px;opacity:.7;margin-top:1rem}
.bar{position:fixed;inset:0 0 auto;height:40px;-webkit-app-region:drag}
[data-window-bar] body{min-height:100vh;box-sizing:border-box;padding:40px 1.5rem;display:grid;place-items:center}
[data-window-bar] main{max-width:34rem}</style></head><body>${input.bar ? '<div class="bar"></div>' : ''}<main role="alert">
<h1>Ops Console could not start</h1><p>${escapeHtml(input.reason)}</p>${offer}
<div>${action('retry', 'Try again')}${action('copy', 'Copy details')}${action('quit', 'Quit')}</div>
<pre>${escapeHtml(input.output.trim() || 'The daemon wrote no output.')}</pre>
<footer>Version ${escapeHtml(input.version)}. Ops Console tries again in the background. Logs: ${escapeHtml(input.logFile)}</footer>
</main></body></html>`;
}
