import { type DesktopStrings, desktopStrings } from './strings';

/** The picker's own address: its form goes here and the app catches the navigation. The page runs no script. */
export const PICKER_ORIGIN = 'https://frontend-picker.invalid';
export const GUIDE_URL = 'https://opsconsole.org/docs/install/#custom-frontend';

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** What a picker navigation asks for: use the value, browse for a folder, or cancel. */
export function pickerAction(url: string): { action: 'use' | 'browse' | 'cancel'; value: string } | null {
  if (!url.startsWith(`${PICKER_ORIGIN}/`)) return null;
  const parsed = new URL(url);
  const action = parsed.pathname.slice(1);
  if (action !== 'use' && action !== 'browse' && action !== 'cancel') return null;
  return { action, value: parsed.searchParams.get('value') ?? '' };
}

/** View › Use Custom Frontend…: a development server URL or a build folder, Browse…, and the warning. */
export function pickerPage(value: string, error: string | null, text: DesktopStrings = desktopStrings(null)): string {
  const t = (line: string) => escapeHtml(line);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${t(text.pickerTitle)}</title>
<style>:root{color-scheme:light dark;font:14px/1.45 system-ui,sans-serif}body{margin:0;padding:1.25rem 1.5rem}
h1{font-size:1.05rem;margin:0 0 .25rem}p{margin:.25rem 0}input{width:100%;box-sizing:border-box;font:inherit;padding:.35rem .5rem;border-radius:6px;border:1px solid #8888}
.row{display:flex;gap:.5rem;align-items:center;margin:.5rem 0}.row input{flex:1}button{font:inherit;padding:.3rem .8rem;border-radius:6px;cursor:pointer}
.warn{margin-top:.75rem;padding:.5rem .75rem;border-radius:8px;background:color-mix(in srgb,orange 14%,transparent);font-size:12.5px}
.error{color:#d33;font-size:12.5px}.actions{display:flex;justify-content:flex-end;gap:.5rem;margin-top:.75rem}small{opacity:.75}</style>
</head><body><form method="get" action="${PICKER_ORIGIN}/use">
<h1>${t(text.pickerTitle)}</h1><p>${t(text.pickerIntro)}</p>
<label for="value">${t(text.pickerLabel)} <small>(<code>pnpm --filter @ops-console/frontend dev</code>)</small></label>
<div class="row"><input id="value" name="value" autofocus placeholder="http://127.0.0.1:4555" value="${escapeHtml(value)}">
<button type="submit" formaction="${PICKER_ORIGIN}/browse">${t(text.browse)}</button></div>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<div class="warn"><b>${t(text.pickerWarnTitle)}</b> ${t(text.pickerWarn)} <a href="${GUIDE_URL}">${t(text.guide)}</a></div>
<div class="actions"><button type="submit" formaction="${PICKER_ORIGIN}/cancel">${t(text.cancel)}</button><button type="submit">${t(text.trustAndUse)}</button></div>
</form></body></html>`;
}
