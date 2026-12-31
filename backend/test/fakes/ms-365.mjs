#!/usr/bin/env node
// Softeria's `ms-365-mcp-server` for its `--login`, `--verify-login` and `--logout` commands, over a state file.
//
// MS365_FAKE_STATE: a JSON file { signedIn: { outlook, teams }, email, prompt: "msal" | "reordered" | "none", code, split, gap,
//   finish: null | "ok" | "refuse" | "unsaved" | "npm", verify: "ok" | "crash" | "graph" | "hang",
//   logout: "ok" | "fail", ignoreTerm, runs: [[...args]], tokenFiles: [path], logins: [pid] }. The app is the one
//   `--preset` names, and its sign-in is kept apart from the other's, as the server keeps it in the token file its env names. `--login` prints the device code message,
//   naming `code`, as `prompt` says, in two writes cut at `split` characters and `gap` ms apart, then waits until a
//   test sets `finish`. With `ignoreTerm` the command ignores SIGTERM. Each run's arguments are appended to `runs`, its
//   MS365_MCP_TOKEN_CACHE_PATH to `tokenFiles`, and each `--login`'s process id to `logins`.
import { readFileSync } from 'node:fs';
import { writeWhole } from './whole-file.mjs';

const file = process.env.MS365_FAKE_STATE;
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const write = (patch) => writeWhole(file, JSON.stringify({ ...read(), ...patch }));
const args = process.argv.slice(2);
const app = args[args.indexOf('--preset') + 1];
const signIn = (signedIn) => write({ signedIn: { ...read().signedIn, [app]: signedIn } });
write({
  runs: [...read().runs, args],
  tokenFiles: [...read().tokenFiles, process.env.MS365_MCP_TOKEN_CACHE_PATH ?? ''],
});
if (read().ignoreTerm) process.on('SIGTERM', () => {});

const PROMPTS = {
  // MSAL's own message, as `acquireTokenByDeviceCode` prints it.
  msal: (code) =>
    `\nTo sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ${code} to authenticate.\n\n`,
  // Another wording: the code before the link, and the link on login.microsoft.com.
  reordered: (code) => `Your code: ${code}\nOpen https://login.microsoft.com/device to sign in.\n`,
  none: () => 'Starting...\n',
};
const UNSAVED =
  "Signed in as 'operator@example.com', but the refresh token was not written to the auth cache, so access would stop working when this access token expires.";

const verified = (state) =>
  state.signedIn[app]
    ? {
        success: true,
        message: 'Login successful',
        userData: { displayName: 'Operator', userPrincipalName: state.email },
      }
    : { success: false, message: 'Login failed: No valid token found' };

const fail = (lines) => {
  process.stderr.write(lines.map((line) => `${line}\n`).join(''));
  process.exit(1);
};

if (args.includes('--login')) {
  write({ logins: [...read().logins, process.pid] });
  const state = read();
  // The device code message reaches the console in two writes, as a pipe may split it.
  const prompt = PROMPTS[state.prompt](state.code);
  process.stdout.write(prompt.slice(0, state.split));
  setTimeout(() => process.stdout.write(prompt.slice(state.split)), state.gap);
  const wait = setInterval(() => {
    const now = read();
    if (now.finish === null) return;
    clearInterval(wait);
    if (now.finish === 'refuse') {
      fail([
        'npm warn exec The following package was not found and will be installed',
        "AADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Trace ID: 1f0c Correlation ID: 9d2e Timestamp: 2026-12-12 10:00:00Z",
      ]);
    }
    if (now.finish === 'unsaved') fail([UNSAVED]);
    if (now.finish === 'npm') {
      fail([
        'npm error code ENOTFOUND',
        'npm error A complete log of this run can be found in: /Users/operator/.npm/_logs/2026-12-12-debug-0.log',
      ]);
    }
    write({ finish: null });
    signIn(true);
    process.stdout.write(`${JSON.stringify(verified(read()))}\n`);
    process.exit(0);
  }, 25);
} else if (args.includes('--verify-login')) {
  const state = read();
  if (state.verify === 'crash') fail(['npm error code ENOTFOUND']);
  if (state.verify === 'hang') setInterval(() => {}, 1000);
  else if (state.verify === 'graph') {
    process.stdout.write(
      `${JSON.stringify({ success: false, message: 'Login successful but Graph API access failed: 503' })}\n`,
    );
  } else process.stdout.write(`${JSON.stringify(verified(state))}\n`);
} else if (args.includes('--logout')) {
  if (read().logout === 'fail') fail(['Error during logout: the credential store could not be opened']);
  signIn(false);
  process.stdout.write(`${JSON.stringify({ message: 'Logged out successfully' })}\n`);
} else {
  fail([`ms-365 fake: no command in ${args.join(' ')}`]);
}
