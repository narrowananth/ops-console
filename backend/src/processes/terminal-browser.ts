import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The variable that names the process a terminal's `$BROWSER` opens its page for. */
export const PROCESS_ID_VAR = 'OPS_CONSOLE_PROCESS_ID';

/**
 * Reads the daemon's port and token from the runtime file and asks it to open the address in the Session's Browser
 * panel. Double quotes only: the script hands it to node in single quotes.
 */
const OPEN_URL = `const fs = require("node:fs");
const [file, id, url] = process.argv.slice(1);
if (!id || !url) { console.error("usage: $BROWSER <url>"); process.exit(2); }
const runtime = JSON.parse(fs.readFileSync(file, "utf8"));
fetch("http://127.0.0.1:" + runtime.port + "/api/processes/" + encodeURIComponent(id) + "/open-url", {
  method: "POST",
  headers: { authorization: "Bearer " + runtime.token, "content-type": "application/json" },
  body: JSON.stringify({ url }),
}).then(
  (response) => { if (!response.ok) { console.error("Ops Console could not open " + url + " (" + response.status + ")"); process.exit(1); } },
  (error) => { console.error("Ops Console could not open " + url + ": " + error.message); process.exit(1); },
);`;

/**
 * Whether terminals get `$BROWSER` on `platform`. Not on macOS, where tools such as Vite hand `$BROWSER` to `open -a`
 * as an app name, nor on Windows, where a `.cmd` script reads the `&` of an address as a new command.
 */
export const offersBrowserVar = (platform: string = process.platform) => platform === 'linux';

/**
 * Writes `bin/ops-console-browser` in the data folder: the program a terminal's `$BROWSER` names, which opens an
 * address in the Session's Browser panel. Null when the path holds a space or a quote, since tools split `$BROWSER`
 * as a shell would.
 */
export async function writeBrowserScript(dataDir: string, runtimeFile: string): Promise<string | null> {
  const script = path.join(dataDir, 'bin', 'ops-console-browser');
  if ([script, runtimeFile, process.execPath].some((one) => /[\s'"\\`$]/.test(one))) return null;
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(
    script,
    `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' -e '${OPEN_URL}' '${runtimeFile}' "$${PROCESS_ID_VAR}" "$@"\n`,
  );
  await chmod(script, 0o755);
  return script;
}
