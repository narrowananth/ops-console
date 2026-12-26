import type { AttachProblem } from './attach';
import { installCommand } from './install-console';
import { type DesktopStrings, desktopStrings } from './strings';

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/** What the window says while it has no console to show, and what fixes it. */
export function statusText(
  state: { kind: 'starting' } | AttachProblem,
  platform: NodeJS.Platform,
  text: DesktopStrings = desktopStrings(null),
): {
  title: string;
  body: string;
  code?: string;
  retry: boolean;
  tryAgain: string;
  /** The Install button and what it says while it runs and after it fails; absent where there is nothing to install. */
  install?: { button: string; running: string; failed: string };
} {
  const tryAgain = text.tryAgain;
  switch (state.kind) {
    case 'starting':
      return { title: text.startingTitle, body: text.startingBody, retry: false, tryAgain };
    case 'not_installed':
      return {
        title: text.notInstalledTitle,
        body: text.notInstalledBody,
        code: installCommand(platform),
        retry: true,
        tryAgain,
        install: { button: text.install, running: text.installing, failed: text.installFailed },
      };
    case 'dev_not_running':
      return {
        title: text.devTitle,
        body: text.devBody,
        retry: true,
        tryAgain,
      };
    case 'start_failed':
      return {
        title: text.startFailedTitle,
        body: text.startFailedBody,
        code: state.output || text.nothing,
        retry: true,
        tryAgain,
      };
  }
}

/** Install: runs it through the bridge, shows its progress and last lines, and on a failure all it printed. */
const INSTALL_SCRIPT = `
const bridge = window.opsConsoleDesktop;
const button = document.getElementById('install');
const retry = document.getElementById('retry');
const state = document.getElementById('install-state');
const bar = document.getElementById('install-bar');
const log = document.getElementById('install-log');
let lines = [];
bridge?.onInstallProgress((progress) => {
  if ('percent' in progress) {
    bar.value = progress.percent;
    state.textContent = button.dataset.running + ' ' + progress.percent + '%';
    return;
  }
  bar.removeAttribute('value');
  state.textContent = button.dataset.running;
  lines = [...lines, progress.line].slice(-6);
  log.hidden = false;
  log.textContent = lines.join('\\n');
});
button?.addEventListener('click', async () => {
  lines = [];
  log.hidden = true;
  button.disabled = retry.disabled = true;
  bar.hidden = false;
  bar.removeAttribute('value');
  state.textContent = button.dataset.running;
  const result = await bridge?.install().catch((error) => ({ code: 1, output: String(error) }));
  if (result?.code === 0) return;
  button.disabled = retry.disabled = false;
  bar.hidden = true;
  state.textContent = button.dataset.failed;
  log.hidden = !result?.output;
  log.textContent = result?.output ?? '';
});`;

const installControls = (install: NonNullable<ReturnType<typeof statusText>['install']>) =>
  `<button id="install" class="primary" type="button" data-running="${escapeHtml(install.running)}" data-failed="${escapeHtml(install.failed)}">${escapeHtml(install.button)}</button>`;

/** The status as a page of its own, loaded as a `data:` URL; its buttons ask the app through its bridge. */
export function statusPage(text: ReturnType<typeof statusText>): string {
  const html = `<!doctype html><html data-window-bar><head><meta charset="utf-8"><title>Ops Console</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
  .bar { position: fixed; inset: 0 0 auto; height: 40px; -webkit-app-region: drag; }
  main { max-width: 34rem; padding: 2rem; }
  h1 { font-size: 1.15rem; margin: 0 0 .5rem; }
  pre { white-space: pre-wrap; word-break: break-word; font-size: 12px; padding: .75rem; border-radius: 8px;
    background: color-mix(in srgb, currentColor 8%, transparent); max-height: 50vh; overflow: auto; }
  button { font: inherit; padding: .35rem .9rem; border-radius: 8px; cursor: pointer; }
  .primary { background: AccentColor; color: AccentColorText; border: 1px solid transparent; margin-right: .4rem; }
  button:disabled { opacity: .5; cursor: default; }
  progress { display: block; width: 100%; margin-top: 1rem; }
  progress[hidden] { display: none; }
</style></head><body><div class="bar"></div><main role="status">
<h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(text.body)}</p>
${text.code === undefined ? '' : `<pre>${escapeHtml(text.code)}</pre>`}
${text.install ? installControls(text.install) : ''}${text.retry ? `<button id="retry" type="button">${escapeHtml(text.tryAgain)}</button>` : ''}
${text.install ? '<progress id="install-bar" max="100" hidden></progress><p id="install-state"></p><pre id="install-log" hidden></pre>' : ''}
</main>
<script>document.getElementById('retry')?.addEventListener('click', () => window.opsConsoleDesktop?.retry());${text.install ? INSTALL_SCRIPT : ''}</script>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
