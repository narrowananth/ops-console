#!/usr/bin/env node
// Softeria's `ms-365-mcp-server` for its `--login`, `--verify-login` and `--logout` commands, over a state file.
//
// MS365_FAKE_STATE: a JSON file { signedIn, email, prompt: "msal" | "reordered" | "none", finish: null | "ok" |
//   "refuse", verify: "ok" | "crash", logout: "ok" | "fail", runs: [[...args]] }. `--login` prints the device code
//   message as `prompt` says, then waits until a test sets `finish`. Each run's arguments are appended to `runs`.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.MS365_FAKE_STATE;
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const write = (patch) => writeFileSync(file, JSON.stringify({ ...read(), ...patch }));
const args = process.argv.slice(2);
write({ runs: [...read().runs, args] });

const CODE = 'FX7Q2M9KD';
const PROMPTS = {
  // MSAL's own message, as `acquireTokenByDeviceCode` prints it.
  msal: `\nTo sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ${CODE} to authenticate.\n\n`,
  // Another wording: the code before the link, and the link on login.microsoft.com.
  reordered: `Your code: ${CODE}\nOpen https://login.microsoft.com/device to sign in.\n`,
  none: 'Starting...\n',
};

const verified = (state) =>
  state.signedIn
    ? {
        success: true,
        message: 'Login successful',
        userData: { displayName: 'Operator', userPrincipalName: state.email },
      }
    : { success: false, message: 'Login failed: No valid token found' };

if (args.includes('--login')) {
  const state = read();
  // The device code message reaches the console in two writes, as a pipe may split it.
  const prompt = PROMPTS[state.prompt];
  process.stdout.write(prompt.slice(0, 40));
  setTimeout(() => process.stdout.write(prompt.slice(40)), 20);
  const wait = setInterval(() => {
    const now = read();
    if (now.finish === null) return;
    clearInterval(wait);
    if (now.finish === 'refuse') {
      process.stderr.write('npm warn exec The following package was not found and will be installed\n');
      process.stderr.write(
        "AADSTS65001: The user or administrator has not consented to use the application with ID '084a3e9f-a9f4-43f7-89f9-d229cf97853e' named 'ms-365-mcp-server'. Send an interactive authorization request for this user and resource. Trace ID: 1f0c Correlation ID: 9d2e Timestamp: 2026-12-12 10:00:00Z\n",
      );
      process.exit(1);
    }
    write({ signedIn: true, finish: null });
    process.stdout.write(`${JSON.stringify(verified(read()))}\n`);
    process.exit(0);
  }, 25);
} else if (args.includes('--verify-login')) {
  const state = read();
  if (state.verify === 'crash') {
    process.stderr.write('npm error code ENOTFOUND\n');
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(verified(state))}\n`);
} else if (args.includes('--logout')) {
  if (read().logout === 'fail') {
    process.stderr.write('Error during logout: the credential store could not be opened\n');
    process.exit(1);
  }
  write({ signedIn: false });
  process.stdout.write(`${JSON.stringify({ message: 'Logged out successfully' })}\n`);
} else {
  process.stderr.write(`ms-365 fake: no command in ${args.join(' ')}\n`);
  process.exit(2);
}
