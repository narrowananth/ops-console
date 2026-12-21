import type { AttachProblem } from './attach';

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
): { title: string; body: string; code?: string; retry: boolean } {
  switch (state.kind) {
    case 'starting':
      return { title: 'Starting Ops Console…', body: 'Waiting for the daemon to answer.', retry: false };
    case 'not_installed':
      return {
        title: 'Ops Console is not installed',
        body: 'The desktop app opens the console this machine runs. Install it, then press Try again.',
        code: platform === 'win32' ? INSTALL_COMMAND.win32 : INSTALL_COMMAND.posix,
        retry: true,
      };
    case 'dev_not_running':
      return {
        title: 'The dev backend is not running',
        body: 'Run pnpm dev in the repo, then press Try again.',
        retry: true,
      };
    case 'start_failed':
      return {
        title: 'The daemon did not start',
        body: 'ops-console start said:',
        code: state.output || '(nothing)',
        retry: true,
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
${text.retry ? '<button id="retry" type="button">Try again</button>' : ''}
</main>
<script>document.getElementById('retry')?.addEventListener('click', () => window.opsConsoleDesktop?.retry());</script>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
