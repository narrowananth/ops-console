// Development counterpart of `ops-console open`: Vite serves the UI on 4555, the backend writes its token
// to backend/.data/runtime.json. As there, a private page carries the token, so it is on no command line.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(import.meta.dirname, '../backend/.data');
const runtimeFile = path.join(dataDir, 'runtime.json');
let token;
try {
  token = JSON.parse(readFileSync(runtimeFile, 'utf8')).token;
} catch {
  console.error('The backend is not running. Run `pnpm dev` first.');
  process.exit(1);
}
const address = `http://127.0.0.1:4555/#token=${token}`;
// The backend removes this folder when it starts.
const pages = path.join(dataDir, 'open-pages');
mkdirSync(pages, { recursive: true, mode: 0o700 });
const page = path.join(pages, `${randomBytes(16).toString('hex')}.html`);
writeFileSync(
  page,
  `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><script>location.replace(${JSON.stringify(address)})</script>\n`,
  { mode: 0o600, flag: 'wx' },
);
const remove = "setTimeout(() => require('node:fs').rmSync(process.argv[1], { force: true }), 60_000)";
spawn(process.execPath, ['-e', remove, page], { detached: true, stdio: 'ignore' }).unref();
// A bare `open` would give the page to the app for .html files, which may be an editor.
const browser = `ObjC.import('AppKit');
$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('http://127.0.0.1')).path.js`;
try {
  const app = execFileSync('osascript', ['-l', 'JavaScript', '-e', browser], { encoding: 'utf8' }).trim();
  execFileSync('open', ['-a', app, page], { stdio: ['ignore', 'ignore', 'pipe'] });
} catch (error) {
  // macOS's -600 means the default browser could not take the address, as while it relaunches to update.
  const reason = String(error.stderr ?? '').match(/error (-?\d+)/)?.[1];
  console.error(`The browser did not open${reason ? ` (macOS error ${reason})` : ''}. Open this address yourself:`);
  console.error(address);
  process.exit(1);
}
