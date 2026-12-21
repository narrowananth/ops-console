// Development counterpart of `ops-console open`: Vite serves the UI on 4555, the backend writes its token
// to backend/.data/runtime.json.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const runtimeFile = path.resolve(import.meta.dirname, '../backend/.data/runtime.json');
let token;
try {
  token = JSON.parse(readFileSync(runtimeFile, 'utf8')).token;
} catch {
  console.error('The backend is not running. Run `pnpm dev` first.');
  process.exit(1);
}
const address = `http://127.0.0.1:4555/#token=${token}`;
try {
  execFileSync('open', [address], { stdio: ['ignore', 'ignore', 'pipe'] });
} catch (error) {
  // macOS's -600 means the default browser could not take the address, as while it relaunches to update.
  const reason = String(error.stderr ?? '').match(/error (-?\d+)/)?.[1];
  console.error(`The browser did not open${reason ? ` (macOS error ${reason})` : ''}. Open this address yourself:`);
  console.error(address);
  process.exit(1);
}
