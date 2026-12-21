import os from 'node:os';
import path from 'node:path';
import { MachineHost, onPath } from '../../machine/local-tools';

/** What starts Cursor's CLI: a program and the arguments that come before its own. */
export type CursorCommand = { command: string; args: string[] };

/** The name Cursor's CLI installs as, by its install script and by Homebrew's `cursor-cli` cask. */
export const CURSOR_PROGRAM = 'cursor-agent';

/**
 * `cursor-agent` on the operator's login PATH (the daemon's own, from launchd, lacks `~/.local/bin` and Homebrew's);
 * null when it is not installed.
 */
export async function findCursorAgent(): Promise<CursorCommand | null> {
  const found = await onPath(CURSOR_PROGRAM, await new MachineHost().loginPath());
  return found === null ? null : { command: found, args: [] };
}

/**
 * The environment of a `cursor-agent` that runs as one account: the account's folder as its home, its sign-in kept in
 * a file there rather than the login Keychain, so accounts never share one. The commands Cursor runs inherit that home,
 * so the operator's own configuration is named where each tool looks for it: git's, gh's, AWS's, kubectl's, Docker's
 * and npm's, and every tool that reads `XDG_CONFIG_HOME`. The account's own Environment, `own`, goes over those; the
 * home and the sign-in file stay the console's.
 */
export function cursorEnv(home: string, own: Record<string, string> = {}): Record<string, string> {
  const mine = os.homedir();
  const kept = (name: string, fallback: string) => ({ [name]: process.env[name] ?? fallback });
  return {
    ...kept('XDG_CONFIG_HOME', path.join(mine, '.config')),
    ...kept('GIT_CONFIG_GLOBAL', path.join(mine, '.gitconfig')),
    ...kept('GH_CONFIG_DIR', path.join(mine, '.config', 'gh')),
    ...kept('AWS_CONFIG_FILE', path.join(mine, '.aws', 'config')),
    ...kept('AWS_SHARED_CREDENTIALS_FILE', path.join(mine, '.aws', 'credentials')),
    ...kept('KUBECONFIG', path.join(mine, '.kube', 'config')),
    ...kept('DOCKER_CONFIG', path.join(mine, '.docker')),
    ...kept('NPM_CONFIG_USERCONFIG', path.join(mine, '.npmrc')),
    ...own,
    HOME: home,
    AGENT_CLI_CREDENTIAL_STORE: 'file',
  };
}
