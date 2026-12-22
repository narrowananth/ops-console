import { z } from 'zod';

/** The installer a missing console is installed with, at this console's version. */
export const INSTALL_URL = 'https://raw.githubusercontent.com/narrowananth/ops-console/main/install.sh';

/** The line `ops-console __ssh-helper launch` ends with: its JSON follows the marker. */
export const LAUNCH_MARKER = 'OPS_CONSOLE_LAUNCH ';

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The script `sh -s` runs on the other machine, over SSH or in WSL: it finds `ops-console` (the installer's place, then
 * PATH), installs it at `version` when it is missing and `install` allows, then hands over to `__ssh-helper launch`,
 * which starts the console and prints how to reach it. Every failure ends in a marked line too, so the console can say
 * which step failed.
 */
export function launchScript(input: { version: string; install: boolean; installUrl?: string }): string {
  const fail = (code: string) => `echo '${LAUNCH_MARKER}{"error":"${code}"}'; exit 0`;
  return [
    'set -u',
    'OC=""',
    'for c in "$HOME/.ops-console/current/bin/ops-console" "$(command -v ops-console 2>/dev/null || true)"; do',
    '  if [ -n "$c" ] && [ -x "$c" ]; then OC=$c; break; fi',
    'done',
    'if [ -z "$OC" ]; then',
    `  if [ ${input.install ? 1 : 0} != 1 ]; then ${fail('missing')}; fi`,
    `  command -v curl >/dev/null 2>&1 || { ${fail('no_curl')}; }`,
    `  curl -fsSL --retry 3 ${quote(input.installUrl ?? INSTALL_URL)} | OPS_CONSOLE_VERSION=${quote(input.version)} OPS_CONSOLE_NO_OPEN=1 OPS_CONSOLE_NO_DESKTOP=1 sh >&2 || { ${fail('install_failed')}; }`,
    '  OC="$HOME/.ops-console/current/bin/ops-console"',
    'fi',
    'exec "$OC" __ssh-helper launch',
    '',
  ].join('\n');
}

const launchedSchema = z.union([
  z.object({ port: z.number().int().min(1).max(65535), token: z.string().min(1), version: z.string() }),
  z.object({ error: z.string(), detail: z.string().optional() }),
]);
export type Launched = { port: number; token: string; version: string };

const WHY: Record<string, string> = {
  missing: 'Ops Console is not installed there. Turn on Install Ops Console there, or install it, then reconnect.',
  no_curl: 'Ops Console is not installed there, and curl, which installs it, is missing.',
  install_failed: 'Installing Ops Console there failed. Its log is in the console log.',
  not_started: 'Ops Console is installed there but did not start. Run `ops-console doctor` there.',
  updating: 'Ops Console there is updating; the console tries again in a moment.',
};

/** A launch that did not give a port and token, with the reason the operator reads. */
export class LaunchFailed extends Error {
  constructor(
    message: string,
    /** Trying again cannot fix it (not installed, no curl); the link waits for Reconnect. */
    readonly final: boolean,
  ) {
    super(message);
  }
}

/** Reads the helper's marked line from the end of the output. */
export function parseLaunch(stdout: string): Launched {
  const line = stdout
    .split(/\r?\n/)
    .reverse()
    .find((one) => one.startsWith(LAUNCH_MARKER));
  if (line === undefined)
    throw new LaunchFailed('The other machine gave no answer from `ops-console __ssh-helper`.', false);
  let parsed: z.infer<typeof launchedSchema>;
  try {
    parsed = launchedSchema.parse(JSON.parse(line.slice(LAUNCH_MARKER.length)));
  } catch {
    throw new LaunchFailed('The other machine answered `ops-console __ssh-helper` with something unreadable.', false);
  }
  if ('error' in parsed) {
    const message = WHY[parsed.error] ?? `Starting Ops Console there failed: ${parsed.error}`;
    throw new LaunchFailed(
      parsed.detail ? `${message} ${parsed.detail}` : message,
      parsed.error === 'missing' || parsed.error === 'no_curl',
    );
  }
  return parsed;
}
