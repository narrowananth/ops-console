import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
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

/** Where Cursor keeps the operator's choices in its configuration folder: settings, allowlists and the ACP model. */
const SETTINGS = ['cli-config.json', 'permissions.json', 'acp-config.json'];

/**
 * `cursorEnv` for a run. Cursor keeps its conversations in its configuration folder, so a run gets one in the account's
 * folder, where deleting a Session finds them. The settings Cursor would have read stay the operator's: each run starts
 * from a copy of them.
 */
export async function cursorRunEnv(home: string, own: Record<string, string> = {}): Promise<Record<string, string>> {
  const env = cursorEnv(home, own);
  const theirs =
    env.CURSOR_CONFIG_DIR || process.env.CURSOR_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME ?? '', 'cursor');
  const folder = path.join(home, '.cursor');
  await mkdir(folder, { recursive: true });
  for (const name of SETTINGS) {
    const copy = path.join(folder, name);
    const next = `${copy}.${randomUUID()}`;
    // Renamed into place, since another run of the account may be reading it. One the operator does not have goes.
    const copied = await copyFile(path.join(theirs, name), next).then(
      () => true,
      () => false,
    );
    if (copied) await rename(next, copy);
    else await rm(copy, { force: true });
  }
  return { ...env, CURSOR_CONFIG_DIR: folder };
}
