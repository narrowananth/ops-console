import { realpath } from 'node:fs/promises';
import os from 'node:os';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  AGENT_CLI_AUTO_UPDATE,
  AGENT_CLI_UPDATE_CHECKS,
  AGENT_NAME,
  Agent,
  type AgentCli,
  AgentCliId,
  AgentCliInstall,
  AgentCliStatus,
  type AgentClis,
  agentOf,
  compareVersions,
  ErrorCode,
  SessionState,
} from '@ops-console/shared';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { execProgram, spawnProgram } from '../common/platform';
import { sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { MachineHost, onPath } from '../machine/local-tools';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

export const AGENT_CLI_HOST = Symbol('AGENT_CLI_HOST');

/** What the console needs from the machine to find, check and update a CLI. Tests pass a fake. */
export interface AgentCliHost {
  platform: NodeJS.Platform;
  home: string;
  /** The PATH a terminal of the operator has. */
  loginPath(): Promise<string>;
  /** The program on `searchPath`, after its links; null when it is not there. */
  find(command: string, searchPath: string): Promise<string | null>;
  /** What `<program> --version` prints; null when it does not run. */
  version(program: string, searchPath: string): Promise<string | null>;
  /** The newest published version for an install; null when it cannot be read. */
  latest(cli: CliSpec, how: InstallHow, searchPath: string): Promise<string | null>;
  /** Runs an update to its end, with no time limit, as t3code's; resolves with its exit code and what it printed. */
  run(command: string, args: string[], searchPath: string): Promise<{ code: number; output: string }>;
}

/** One agent CLI the console runs or signs in through, and the ways it is installed. */
export type CliSpec = {
  id: AgentCliId;
  agent: Agent;
  /** The npm package, for npm-style installs and the newest version. */
  npm: string | null;
  /** Homebrew's cask. */
  cask: string;
  /** winget's package id; null where winget has none. */
  winget: string | null;
  /** Folders the CLI's own installer puts it in, under the home folder. */
  ownFolders: string[];
};

export const CLI_SPECS: Record<AgentCliId, CliSpec> = {
  [AgentCliId.Claude]: {
    id: AgentCliId.Claude,
    agent: Agent.Claude,
    npm: '@anthropic-ai/claude-code',
    cask: 'claude-code',
    winget: 'Anthropic.ClaudeCode',
    ownFolders: ['/.local/share/claude/', '/.claude/local/'],
  },
  [AgentCliId.Cursor]: {
    id: AgentCliId.Cursor,
    agent: Agent.Cursor,
    npm: null,
    cask: 'cursor-cli',
    winget: null,
    ownFolders: ['/.local/share/cursor-agent/'],
  },
};

/** How a found CLI updates: the command Update runs, or how to update it by hand. */
export type InstallHow = { install: AgentCliInstall; command: string[] | null; manual: string | null };

const manual = (hint: string): InstallHow => ({ install: AgentCliInstall.Manual, command: null, manual: hint });

/**
 * How the CLI at `found` (its real path, after links) was installed, from where it sits, as t3code's resolver reads it:
 * a package manager's folder, the CLI's own installer's folder, or a copy nobody can update for the operator.
 */
export function installHow(cli: CliSpec, found: string, platform: NodeJS.Platform): InstallHow {
  const at = found.replace(/\\/g, '/');
  const lower = at.toLowerCase();
  const pkg = cli.npm;
  if (platform === 'win32' && cli.winget !== null && lower.includes('/winget/')) {
    return manual(`winget upgrade --id ${cli.winget} --exact`);
  }
  if (lower.includes('/chocolatey/')) return manual(`choco upgrade ${cli.cask}`);
  if (lower.includes('/mise/installs/')) return manual('mise upgrade');
  if (lower.startsWith('/nix/store/')) return manual('Update it through Nix.');
  if (lower.startsWith('/opt/local/')) return manual(`sudo port upgrade ${cli.cask}`);
  if (lower.includes('/caskroom/')) {
    return { install: AgentCliInstall.Homebrew, command: ['brew', 'upgrade', '--cask', cli.cask], manual: null };
  }
  const cellar = /\/cellar\/([^/]+)\//.exec(lower);
  if (cellar?.[1]) {
    return { install: AgentCliInstall.Homebrew, command: ['brew', 'upgrade', cellar[1]], manual: null };
  }
  if (cli.ownFolders.some((folder) => lower.includes(folder))) {
    return { install: AgentCliInstall.Own, command: [cli.id, 'update'], manual: null };
  }
  if (pkg !== null && lower.includes(`/node_modules/${pkg}/`)) {
    if (lower.includes('/.volta/')) {
      return { install: AgentCliInstall.Volta, command: ['volta', 'install', `${pkg}@latest`], manual: null };
    }
    if (lower.includes('/.bun/')) {
      return { install: AgentCliInstall.Bun, command: ['bun', 'i', '-g', `${pkg}@latest`], manual: null };
    }
    if (lower.includes('/pnpm/')) {
      return { install: AgentCliInstall.Pnpm, command: ['pnpm', 'add', '-g', `${pkg}@latest`], manual: null };
    }
    if (lower.includes('/yarn/global/')) {
      return { install: AgentCliInstall.Yarn, command: ['yarn', 'global', 'add', `${pkg}@latest`], manual: null };
    }
    const prefix = at.slice(0, lower.indexOf(platform === 'win32' ? '/node_modules/' : '/lib/node_modules/'));
    return {
      install: AgentCliInstall.Npm,
      command: ['npm', 'install', '-g', ...(prefix ? ['--prefix', prefix] : []), `${pkg}@latest`],
      manual: null,
    };
  }
  // Both CLIs carry their own updater, which knows where it put itself.
  return { install: AgentCliInstall.Own, command: [cli.id, 'update'], manual: null };
}

/**
 * How Remove takes the CLI off the machine, by the package manager that put it there; null for the CLI's own installer
 * and a manual install, which the operator removes by hand.
 */
export function removeCommand(cli: CliSpec, how: InstallHow): string[] | null {
  const pkg = cli.npm;
  const [tool, , ...rest] = how.command ?? [];
  switch (how.install) {
    case AgentCliInstall.Homebrew:
      return tool === 'brew' ? ['brew', 'uninstall', ...rest] : null;
    case AgentCliInstall.Npm:
      return pkg === null || !how.command
        ? null
        : how.command.map((part) => (part === 'install' ? 'uninstall' : part === `${pkg}@latest` ? pkg : part));
    case AgentCliInstall.Pnpm:
      return pkg === null ? null : ['pnpm', 'remove', '-g', pkg];
    case AgentCliInstall.Bun:
      return pkg === null ? null : ['bun', 'remove', '-g', pkg];
    case AgentCliInstall.Yarn:
      return pkg === null ? null : ['yarn', 'global', 'remove', pkg];
    case AgentCliInstall.Volta:
      return pkg === null ? null : ['volta', 'uninstall', pkg];
    default:
      return null;
  }
}

/** The version in what `--version` printed: `2.1.4`, or Cursor's dated `2026.01.15-1a2b3c`. */
export function parseVersion(text: string): string | null {
  return /\d{4}\.\d{2}\.\d{2}-[0-9a-f]+|\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?/.exec(text)?.[0] ?? null;
}

const OUTPUT_LIMIT = 10_000;
const VERSION_MS = 10_000;
const LATEST_MS = 4_000;

/** The operator's machine: their login PATH, the CLIs on it, npm's registry and Homebrew. */
export class MachineAgentCliHost implements AgentCliHost {
  readonly platform = process.platform;
  readonly home = os.homedir();
  private readonly machine = new MachineHost();

  loginPath(): Promise<string> {
    return this.machine.loginPath();
  }

  async find(command: string, searchPath: string): Promise<string | null> {
    const found = await onPath(command, searchPath);
    return found === null ? null : realpath(found).catch(() => found);
  }

  async version(program: string, searchPath: string): Promise<string | null> {
    try {
      const { stdout, stderr } = await execProgram(program, ['--version'], {
        env: { ...process.env, PATH: searchPath },
        timeout: VERSION_MS,
      });
      return parseVersion(`${stdout}${stderr}`);
    } catch {
      return null;
    }
  }

  async latest(cli: CliSpec, how: InstallHow, searchPath: string): Promise<string | null> {
    if (how.install === AgentCliInstall.Homebrew && how.command) {
      const cask = how.command.includes('--cask');
      const name = how.command.at(-1) ?? cli.cask;
      try {
        const { stdout } = await execProgram('brew', ['info', '--json=v2', cask ? '--cask' : '--formula', name], {
          env: { ...process.env, PATH: searchPath, HOMEBREW_NO_AUTO_UPDATE: '1' },
          timeout: 60_000,
        });
        const parsed = z
          .object({
            casks: z.array(z.object({ version: z.string() })).optional(),
            formulae: z.array(z.object({ versions: z.object({ stable: z.string() }) })).optional(),
          })
          .parse(JSON.parse(stdout));
        return (cask ? parsed.casks?.[0]?.version : parsed.formulae?.[0]?.versions.stable)?.split(',')[0] ?? null;
      } catch {
        return null;
      }
    }
    if (cli.npm === null) return null;
    try {
      const response = await fetch(`https://registry.npmjs.org/${cli.npm}/latest`, {
        signal: AbortSignal.timeout(LATEST_MS),
      });
      if (!response.ok) return null;
      return z.object({ version: z.string() }).parse(await response.json()).version;
    } catch {
      return null;
    }
  }

  run(command: string, args: string[], searchPath: string): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      const child = spawnProgram(command, args, {
        env: { ...process.env, PATH: searchPath },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let output = '';
      const keep = (chunk: Buffer) => {
        output = `${output}${chunk.toString('utf8')}`.slice(-OUTPUT_LIMIT);
      };
      child.stdout?.on('data', keep);
      child.stderr?.on('data', keep);
      child.on('error', (error) => resolve({ code: 1, output: `${output}${error.message}` }));
      child.on('close', (code) => resolve({ code: code ?? 1, output }));
    });
  }
}

const GOING = [SessionState.Working, SessionState.WaitingInput, SessionState.WaitingApproval];
/** A release must stay the newest this long before an automatic update installs it, as t3code's. */
export const RELEASE_AGE_MS = 24 * 60 * 60_000;
/** Automatic attempts per version; a failed one waits another day. */
export const AUTO_ATTEMPTS = 2;
const FIRST_SWEEP_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 30 * 60_000;

/** `agent_cli_auto_updates`: when each CLI's newest version was first seen, and the automatic attempts at it. */
const AUTO_RECORD = 'agent_cli_auto_updates';
const autoRecordSchema = z.record(
  z.string(),
  z.object({
    latest: z.string(),
    seen_at: z.number(),
    attempts: z.number().int(),
    last_attempt_at: z.number().nullable(),
  }),
);
type AutoRecord = z.infer<typeof autoRecordSchema>;

type Row = {
  spec: CliSpec;
  path: string | null;
  version: string | null;
  latest: string | null;
  how: InstallHow | null;
};

/**
 * The agents' CLIs on this machine (Claude Code's `claude`, Cursor's `cursor-agent`): where each sits, its version and
 * the newest, and Update by how it was installed. With Update agent CLIs automatically on, a CLI updates by itself
 * once its newest release has been out a day and no agent run is going, twice at most per version.
 */
@Injectable()
export class AgentClisService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('agent-clis');
  private rows = new Map<AgentCliId, Row>();
  private checkedAt: string | null = null;
  private checking: Promise<void> | null = null;
  private readonly updating = new Set<AgentCliId>();
  private readonly last = new Map<AgentCliId, NonNullable<AgentCli['last']>>();
  /** One update at a time: package managers share their folders. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timers: ReturnType<typeof setTimeout>[] = [];

  constructor(
    @Inject(AGENT_CLI_HOST) private readonly host: AgentCliHost,
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: AGENT_CLI_AUTO_UPDATE, schema: z.boolean(), default: false });
    registry.register({ key: AGENT_CLI_UPDATE_CHECKS, schema: z.boolean(), default: true });
    registry.register({ key: AUTO_RECORD, schema: autoRecordSchema, default: {} });
  }

  onApplicationBootstrap(): void {
    this.timers.push(setTimeout(() => void this.sweep().catch(() => {}), FIRST_SWEEP_MS));
    this.timers.push(setInterval(() => void this.sweep().catch(() => {}), SWEEP_EVERY_MS));
  }

  onModuleDestroy(): void {
    for (const timer of this.timers.splice(0)) clearTimeout(timer);
  }

  autoUpdate(): boolean {
    return this.settings.get(AGENT_CLI_AUTO_UPDATE, z.boolean());
  }

  /** Off, the timed sweep neither looks for newer CLIs nor updates one; Check the CLIs again still does. */
  updateChecks(): boolean {
    return this.settings.get(AGENT_CLI_UPDATE_CHECKS, z.boolean());
  }

  state(): AgentClis {
    const going = this.runsByAgent();
    const clis = Object.values(CLI_SPECS).map((spec): AgentCli => {
      const row = this.rows.get(spec.id);
      const version = row?.version ?? null;
      const latest = row?.latest ?? null;
      const status = !row?.path
        ? AgentCliStatus.Missing
        : latest === null || version === null
          ? AgentCliStatus.Unknown
          : compareVersions(latest, version) > 0
            ? AgentCliStatus.Behind
            : AgentCliStatus.UpToDate;
      return {
        id: spec.id,
        name: AGENT_NAME[spec.agent],
        agent: spec.agent,
        path: row?.path ?? null,
        version,
        latest,
        status,
        install: row?.how?.install ?? null,
        command: row?.how?.command?.join(' ') ?? null,
        manual: row?.how?.manual ?? null,
        remove_command: row?.how ? (removeCommand(spec, row.how)?.join(' ') ?? null) : null,
        updating: this.updating.has(spec.id),
        last: this.last.get(spec.id) ?? null,
        runs_going: going.get(spec.agent) ?? 0,
      };
    });
    return { clis, auto_update: this.autoUpdate(), update_checks: this.updateChecks(), checked_at: this.checkedAt };
  }

  /**
   * Finds each CLI again and reads its version, and the newest one when `newest` is true: by default while Check for
   * newer agent CLIs is on. The operator's own Check passes true.
   */
  check(newest = this.updateChecks()): Promise<AgentClis> {
    this.checking ??= this.readAll(newest).finally(() => {
      this.checking = null;
    });
    return this.checking.then(() => this.state());
  }

  private async readAll(newest: boolean): Promise<void> {
    const searchPath = await this.host.loginPath();
    const rows = await Promise.all(
      Object.values(CLI_SPECS).map(async (spec) => {
        const row = await this.read(spec, searchPath, newest);
        // Not looked up this time: keep what the last lookup found.
        return newest ? row : { ...row, latest: this.rows.get(spec.id)?.latest ?? null };
      }),
    );
    this.rows = new Map(rows.map((row) => [row.spec.id, row]));
    this.checkedAt = new Date().toISOString();
    this.changed();
  }

  private async read(spec: CliSpec, searchPath: string, newest = true): Promise<Row> {
    const found = await this.host.find(spec.id, searchPath);
    if (found === null) return { spec, path: null, version: null, latest: null, how: null };
    const how = installHow(spec, found, this.host.platform);
    const [version, latest] = await Promise.all([
      this.host.version(found, searchPath),
      newest ? this.host.latest(spec, how, searchPath) : null,
    ]);
    return { spec, path: found, version, latest, how };
  }

  /**
   * Updates one CLI by how it was installed. Refused while one is under way for it, for a manual install, and while a
   * run of its agent goes, since the run uses it. Resolves once the update has started; its outcome follows as events.
   */
  async update(id: AgentCliId, options: { dropIfBusy?: boolean } = {}): Promise<AgentClis> {
    if (this.rows.size === 0) await this.check();
    const row = this.rows.get(id);
    const name = AGENT_NAME[CLI_SPECS[id].agent];
    if (!row?.path || !row.how) throw new ApiError(409, ErrorCode.InvalidState, `${name}'s CLI is not installed.`);
    if (this.updating.has(id)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'An update is already running for this CLI.');
    }
    if (row.how.command === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `This CLI does not support one-click updates. Update it with: ${row.how.manual ?? 'the tool that installed it'}`,
      );
    }
    if ((this.runsByAgent().get(row.spec.agent) ?? 0) > 0) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `Runs are using ${name}. Finish or stop them, then try updating again.`,
      );
    }
    this.updating.add(id);
    this.changed();
    const done = this.queue.then(() => this.runUpdate(row, options.dropIfBusy === true));
    this.queue = done.catch(() => undefined);
    return this.state();
  }

  /**
   * Removes one CLI with the package manager that installed it. Refused as Update is: while it updates, for an install
   * the console cannot remove, and while a run of its agent goes. Its outcome follows as events.
   */
  async remove(id: AgentCliId): Promise<AgentClis> {
    if (this.rows.size === 0) await this.check();
    const row = this.rows.get(id);
    const name = AGENT_NAME[CLI_SPECS[id].agent];
    if (!row?.path || !row.how) throw new ApiError(409, ErrorCode.InvalidState, `${name}'s CLI is not installed.`);
    if (this.updating.has(id)) {
      throw new ApiError(409, ErrorCode.InvalidState, 'An update is already running for this CLI.');
    }
    const command = removeCommand(row.spec, row.how);
    if (command === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `The console can't remove this CLI: remove it with ${row.how.install === AgentCliInstall.Own ? 'its own installer' : 'the tool that installed it'}.`,
      );
    }
    if ((this.runsByAgent().get(row.spec.agent) ?? 0) > 0) {
      throw new ApiError(409, ErrorCode.InvalidState, `Runs are using ${name}. Finish or stop them, then remove it.`);
    }
    this.updating.add(id);
    this.changed();
    const done = this.queue.then(() => this.runRemove(row, command));
    this.queue = done.catch(() => undefined);
    return this.state();
  }

  private async runRemove(row: Row, [command, ...args]: string[]): Promise<void> {
    const id = row.spec.id;
    try {
      if (!command) return;
      const searchPath = await this.host.loginPath();
      this.log.log(`removing ${id}: ${[command, ...args].join(' ')}`);
      const result = await this.host.run(command, args, searchPath);
      const after = await this.read(row.spec, searchPath, false);
      this.rows.set(id, after);
      const lastLine = result.output.trim().split(/\r?\n/).at(-1) ?? '';
      this.last.set(id, {
        ok: result.code === 0 && after.path === null,
        message:
          result.code !== 0
            ? `The removal failed${lastLine ? `: ${lastLine}` : ` (exit code ${result.code})`}.`
            : after.path === null
              ? 'Removed.'
              : `The removal finished, but another copy is still at ${after.path}.`,
        at: new Date().toISOString(),
        output: result.output,
      });
    } finally {
      this.updating.delete(id);
      this.changed();
    }
  }

  /** Waits for every update started so far; for tests and Update everything's end. */
  async settled(): Promise<void> {
    await this.queue;
  }

  private async runUpdate(row: Row, dropIfBusy: boolean): Promise<void> {
    const id = row.spec.id;
    const at = () => new Date().toISOString();
    try {
      if (dropIfBusy && this.runsGoingAll() > 0) {
        this.last.set(id, { ok: false, message: 'Left for later: an agent run started.', at: at(), output: '' });
        return;
      }
      const searchPath = await this.host.loginPath();
      const [command, ...args] = row.how?.command ?? [];
      if (!command) return;
      this.log.log(`updating ${id}: ${[command, ...args].join(' ')}`);
      const result = await this.host.run(command, args, searchPath);
      const after = await this.read(row.spec, searchPath);
      this.rows.set(id, after);
      if (result.code !== 0) {
        const lastLine = result.output.trim().split(/\r?\n/).at(-1) ?? '';
        this.last.set(id, {
          ok: false,
          message: `The update failed${lastLine ? `: ${lastLine}` : ` (exit code ${result.code})`}.`,
          at: at(),
          output: result.output,
        });
      } else if (after.version !== null && after.version === row.version) {
        const behind = after.latest !== null && compareVersions(after.latest, after.version) > 0;
        this.last.set(id, {
          ok: !behind,
          message: behind
            ? 'The update command finished, but the console still finds an older version.'
            : 'Already up to date.',
          at: at(),
          output: result.output,
        });
      } else {
        this.last.set(id, {
          ok: true,
          message: `Updated to ${after.version ?? 'the newest version'}.`,
          at: at(),
          output: result.output,
        });
      }
    } finally {
      this.updating.delete(id);
      this.changed();
    }
  }

  /**
   * The automatic sweep, while Check for newer agent CLIs is on: reads the CLIs again, then updates each one behind whose newest release has been out a day,
   * while no agent run is going, at most `AUTO_ATTEMPTS` times per version, a day apart.
   */
  async sweep(now = Date.now()): Promise<void> {
    if (!this.updateChecks()) return;
    await this.check(true);
    const record: AutoRecord = { ...this.settings.get(AUTO_RECORD, autoRecordSchema) };
    for (const cli of this.state().clis) {
      if (cli.latest === null) continue;
      const known = record[cli.id];
      if (!known || known.latest !== cli.latest) {
        record[cli.id] = { latest: cli.latest, seen_at: now, attempts: 0, last_attempt_at: null };
      }
    }
    if (this.autoUpdate()) {
      for (const cli of this.state().clis) {
        const known = record[cli.id];
        if (!known || cli.status !== AgentCliStatus.Behind || cli.command === null || cli.updating) continue;
        if (now - known.seen_at < RELEASE_AGE_MS || known.attempts >= AUTO_ATTEMPTS) continue;
        if (known.last_attempt_at !== null && now - known.last_attempt_at < RELEASE_AGE_MS) continue;
        if (this.runsGoingAll() > 0) break;
        record[cli.id] = { ...known, attempts: known.attempts + 1, last_attempt_at: now };
        await this.update(cli.id, { dropIfBusy: true }).catch((error: Error) => {
          this.log.warn(`automatic update of ${cli.id} did not start: ${error.message}`);
        });
      }
    }
    this.store.write((tx) => this.settings.set(tx, AUTO_RECORD, record));
  }

  private goingModels(): string[] {
    return this.store.db
      .select({ model: sessions.model })
      .from(sessions)
      .where(inArray(sessions.state, GOING))
      .all()
      .map((row) => row.model);
  }

  private runsGoingAll(): number {
    return this.goingModels().length;
  }

  private runsByAgent(): Map<Agent, number> {
    const counts = new Map<Agent, number>();
    for (const model of this.goingModels()) {
      try {
        const agent = agentOf(model);
        counts.set(agent, (counts.get(agent) ?? 0) + 1);
      } catch {
        // A model no agent names runs nothing here.
      }
    }
    return counts;
  }

  private changed(): void {
    this.store.write((_tx, emit) => emit('agent_clis.changed', {}));
  }
}
