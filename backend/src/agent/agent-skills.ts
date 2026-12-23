import { homedir } from 'node:os';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AGENT_NAME, Agent, type Harness } from '@ops-console/shared';
import { AccountsService } from '../accounts/accounts.service';
import { accountEnv } from '../claude-cli/claude-cli';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { CodexModels } from './drivers/codex-models';
import { type ProjectSkill, readSkillFolder } from './project-skills';

/** A read of an agent's skills stays good this long. */
const SKILLS_TTL_MS = 5 * 60_000;
/** The menu waits this long for a first read; a slower one shows on the next keystroke. */
export const AGENT_SKILLS_WAIT_MS = 4_000;
/** A read gives up after this long. */
const READ_WAIT_MS = 25_000;

/** Where Cursor finds skills, under the home folder and the working folder (t3code's Cursor skill roots). */
const CURSOR_ROOTS = ['.cursor/skills', '.agents/skills', '.codex/skills', '.claude/skills'];

type Read = { at: number; skills: ProjectSkill[] };

/**
 * Agent skills: the skills each agent program finds by itself, outside the console's lists. Claude Code's come from
 * Claude Code (the account's folder, its plugins, claude.ai's synced skills, the Repo's); Codex's from `skills/list`;
 * Cursor's from its skill folders. Kept per program and folder for five minutes; a failed read lists none.
 */
@Injectable()
export class AgentSkills {
  private readonly logger = new Logger('agent');
  private readonly reads = new Map<string, Read>();
  private readonly going = new Map<string, Promise<ProjectSkill[]>>();

  constructor(
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CodexModels) private readonly codex: CodexModels,
  ) {}

  /** The program's skills for `folder`, waiting at most `waitMs` for a read when none is kept. */
  async list(harness: Harness, folder: string | null, waitMs = AGENT_SKILLS_WAIT_MS): Promise<ProjectSkill[]> {
    const key = keyOf(harness, folder);
    const kept = this.reads.get(key);
    if (kept && Date.now() - kept.at < SKILLS_TTL_MS) return kept.skills;
    let read = this.going.get(key);
    if (!read) {
      read = this.read(harness, folder ?? homedir())
        .catch((error: unknown) => {
          this.logger.debug(
            `${AGENT_NAME[harness]} skills not read: ${error instanceof Error ? error.message : String(error)}`,
          );
          return [];
        })
        .then((skills) => {
          this.reads.set(key, { at: Date.now(), skills });
          return skills;
        })
        .finally(() => this.going.delete(key));
      this.going.set(key, read);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<ProjectSkill[]>((resolve) => {
      timer = setTimeout(() => resolve(kept?.skills ?? []), waitMs);
    });
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
  }

  /** Whether the last read for `folder` listed `name`; reads nothing. */
  known(harness: Harness, folder: string | null, name: string): boolean {
    return this.reads.get(keyOf(harness, folder))?.skills.some((skill) => skill.name === name) ?? false;
  }

  private async read(harness: Harness, folder: string): Promise<ProjectSkill[]> {
    if (harness === Agent.Codex) return this.codex.skills(folder, READ_WAIT_MS);
    if (harness === Agent.Cursor) return this.cursor(folder);
    const account = this.accounts.forRun(Agent.Claude);
    const env = accountEnv(this.accounts.configDir(account), await this.accounts.envFor(account));
    const listed = await this.config.sdk.supportedCommands(
      {
        cwd: folder,
        env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => !!entry[1])),
      },
      READ_WAIT_MS,
    );
    // Claude Code's own commands (`/compact`, `/usage`) are not skills.
    return listed
      .filter((one) => one.builtin !== true)
      .map((one) => ({ name: one.name, description: one.description }));
  }

  private async cursor(folder: string): Promise<ProjectSkill[]> {
    const roots = [
      ...CURSOR_ROOTS.map((root) => path.join(folder, root)),
      ...CURSOR_ROOTS.map((root) => path.join(homedir(), root)),
      // Cursor syncs its own skills here; a same-named user or project skill wins.
      path.join(homedir(), '.cursor', 'skills-cursor'),
    ];
    const byName = new Map<string, ProjectSkill>();
    for (const root of roots) {
      for (const skill of await readSkillFolder(root)) if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
    return [...byName.values()];
  }
}

const keyOf = (harness: Harness, folder: string | null) => `${harness}\0${folder ?? ''}`;
