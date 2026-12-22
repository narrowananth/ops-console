import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { AccessMode, type AccessModeLimit, Agent, agentOf, ErrorCode } from '@ops-console/shared';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { ApiError } from '../common/errors';
import { SessionKinds } from './session-kinds';
import type { SessionRow } from './sessions.service';

/** Where a Claude settings file comes from, broadest first: the organization's, the operator's, the Repo's. */
export type SettingsSource = 'managed' | 'user' | 'project';

const SOURCE_LABEL: Record<SettingsSource, string> = {
  managed: "your organization's Claude managed settings",
  user: 'your Claude settings',
  project: "this folder's Claude settings",
};

/** Claude Code's managed settings file on this platform. */
export function managedSettingsFile(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

type Read = { bypass: boolean; auto: boolean };

/** What one settings file turns off. A missing or unreadable file turns off nothing. */
async function readOne(file: string): Promise<Read> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return { bypass: false, auto: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { bypass: false, auto: false };
  }
  const settings = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const permissions =
    typeof settings.permissions === 'object' && settings.permissions !== null
      ? (settings.permissions as Record<string, unknown>)
      : {};
  return {
    bypass: permissions.disableBypassPermissionsMode === 'disable',
    auto: settings.disableAutoMode === 'disable' || permissions.disableAutoMode === 'disable',
  };
}

/**
 * The Access modes Claude's settings files turn off: `permissions.disableBypassPermissionsMode: "disable"` turns off
 * Full access, `disableAutoMode: "disable"` (top level or under `permissions`) Auto. Each names the broadest file that
 * turns it off. Claude decides at start-up, so a mode left on here can still be refused.
 */
export async function claudeModeLimits(files: { file: string; source: SettingsSource }[]): Promise<AccessModeLimit[]> {
  const read = await Promise.all(files.map(async (one) => ({ ...one, ...(await readOne(one.file)) })));
  const order: SettingsSource[] = ['managed', 'user', 'project'];
  const broadest = (key: 'bypass' | 'auto') =>
    order.find((source) => read.some((one) => one.source === source && one[key]));
  const limits: AccessModeLimit[] = [];
  const bypass = broadest('bypass');
  if (bypass) limits.push({ mode: AccessMode.Full, reason: `Full access is turned off in ${SOURCE_LABEL[bypass]}.` });
  const auto = broadest('auto');
  if (auto) limits.push({ mode: AccessMode.Auto, reason: `Auto is turned off in ${SOURCE_LABEL[auto]}.` });
  return limits;
}

/** The Access modes a Claude Session's settings turn off, for its Access picker and its changes. */
@Injectable()
export class ClaudeModeLimits {
  constructor(
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
  ) {}

  /** None for a Session another agent runs. */
  async forSession(session: SessionRow): Promise<AccessModeLimit[]> {
    if ((session.agent ?? agentOf(session.model)) !== Agent.Claude) return [];
    const userDirs = new Set([process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), this.relay.home]);
    const account = session.accountId === null ? null : this.accounts.find(session.accountId);
    if (account?.agent === Agent.Claude && account.configDir !== null) userDirs.add(account.configDir);
    let cwd: string | null = null;
    try {
      cwd = this.kinds.get(session.kind)?.workingDir(session) ?? null;
    } catch {
      // A Session with no folder yet has no folder settings.
    }
    return claudeModeLimits([
      { file: managedSettingsFile(), source: 'managed' },
      ...[...userDirs].flatMap((dir) => [
        { file: path.join(dir, 'settings.json'), source: 'user' as const },
        { file: path.join(dir, 'remote-settings.json'), source: 'managed' as const },
      ]),
      ...(cwd === null
        ? []
        : ['settings.json', 'settings.local.json'].map((name) => ({
            file: path.join(cwd, '.claude', name),
            source: 'project' as const,
          }))),
    ]);
  }

  /** Refuses an Access mode the Session's Claude settings turn off. */
  async refuse(session: SessionRow, mode: AccessMode): Promise<void> {
    const limit = (await this.forSession(session)).find((one) => one.mode === mode);
    if (limit) throw new ApiError(409, ErrorCode.InvalidState, limit.reason);
  }
}
