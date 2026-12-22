import type { AttachProblem } from './attach';
import { type DesktopStrings, desktopStrings } from './strings';

const INSTALL_COMMAND = {
  posix: 'curl -fsSL https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh | sh',
  win32: 'irm https://raw.githubusercontent.com/narrowananth/ops-console/main/install.ps1 | iex',
};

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
): { title: string; body: string; code?: string; retry: boolean; tryAgain: string } {
  const tryAgain = text.tryAgain;
  switch (state.kind) {
    case 'starting':
      return { title: text.startingTitle, body: text.startingBody, retry: false, tryAgain };
    case 'not_installed':
      return {
        title: text.notInstalledTitle,
        body: text.notInstalledBody,
        code: platform === 'win32' ? INSTALL_COMMAND.win32 : INSTALL_COMMAND.posix,
        retry: true,
        tryAgain,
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

/** The status as a page of its own, loaded as a `data:` URL; Try again asks the app through its bridge. */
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
    background: color-mix(in srgb, currentColor 8%, transparent); }
  button { font: inherit; padding: .35rem .9rem; border-radius: 8px; cursor: pointer; }
</style></head><body><div class="bar"></div><main role="status">
<h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(text.body)}</p>
${text.code === undefined ? '' : `<pre>${escapeHtml(text.code)}</pre>`}
${text.retry ? `<button id="retry" type="button">${escapeHtml(text.tryAgain)}</button>` : ''}
</main>
<script>document.getElementById('retry')?.addEventListener('click', () => window.opsConsoleDesktop?.retry());</script>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
