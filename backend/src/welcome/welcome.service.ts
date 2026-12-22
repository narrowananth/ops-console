import { copyFile, mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_NAME,
  Agent,
  type ConversationImport,
  IMPORT_AGENTS,
  type ImportAgent,
  type PastProject,
  type PastWork,
  RECENT_CONVERSATIONS,
  RECENT_DAYS,
  SessionKind,
  WELCOME_SETTING,
  type WelcomeImport,
  type WelcomeImportResult,
  type WelcomeState,
  WorkspaceMode,
  welcomeSettingSchema,
} from '@ops-console/shared';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { GIT, type Git } from '../repos/git';
import { ReposService } from '../repos/repos.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { type CliFolders, type FoundConversation, findConversations, folderExists } from './past-work';

export const CLI_FOLDERS = Symbol('CLI_FOLDERS');

/** Where Claude Code and Codex keep their conversations when nothing moves them: their own variables, else the home folder. */
export function defaultCliFolders(env: NodeJS.ProcessEnv = process.env): CliFolders {
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    codex: env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  };
}

/** Claude Code's folder name for a working directory under `projects/`. */
const projectKey = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-');

const DAY_MS = 86_400_000;

/**
 * Welcome: whether the console has shown it, the work the agent CLIs left on this machine, and its import as Repos and
 * Sessions. The CLIs' own files are read and copied, never changed.
 */
@Injectable()
export class WelcomeService {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(GIT) private readonly git: Git,
    @Inject(CLI_FOLDERS) private readonly folders: CliFolders,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(ReposService) private readonly repos: ReposService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: WELCOME_SETTING, schema: welcomeSettingSchema, default: null });
  }

  state(): WelcomeState {
    const repo = this.store.db.select({ id: repos.id }).from(repos).where(isNull(repos.removedAt)).limit(1).get();
    const session = this.store.db.select({ id: sessions.id }).from(sessions).limit(1).get();
    return {
      completed_at: this.settings.get(WELCOME_SETTING, welcomeSettingSchema),
      fresh: repo === undefined && session === undefined,
    };
  }

  /** Marks Welcome done, so a fresh console no longer opens on it. */
  complete(): WelcomeState {
    this.store.write((tx, emit) => {
      this.settings.set(tx, WELCOME_SETTING, new Date().toISOString());
      emit('settings.updated', { keys: [WELCOME_SETTING] });
    });
    return this.state();
  }

  /** The folders the agent CLIs worked in, newest first, with what each left and what is imported already. */
  async pastWork(now = new Date()): Promise<PastWork> {
    const found = await findConversations(this.folders);
    const byFolder = new Map<string, FoundConversation[]>();
    for (const one of found) byFolder.set(one.cwd, [...(byFolder.get(one.cwd) ?? []), one]);
    const imported = this.importedIds();
    const since = now.getTime() - RECENT_DAYS * DAY_MS;
    const projects: PastProject[] = [];
    for (const [folder, list] of byFolder) {
      const exists = await folderExists(folder);
      const top = exists ? await this.git.topFolder(folder) : null;
      const repo = top === null ? undefined : this.repoAt(top);
      list.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
      const conversations = list.map((one) => ({
        agent: one.agent,
        id: one.id,
        title: one.title,
        branch: one.branch,
        started_at: one.startedAt,
        last_active_at: one.lastActiveAt,
        session_id: imported.get(`${one.agent}:${one.id}`) ?? null,
      }));
      const recentCount = list.filter((one) => Date.parse(one.lastActiveAt) >= since).length;
      projects.push({
        path: folder,
        name: path.basename(folder) || folder,
        exists,
        git: top !== null,
        repo_id: repo?.id ?? null,
        conversations,
        last_active_at: conversations[0]?.last_active_at ?? '',
        recent: top !== null && recentCount >= RECENT_CONVERSATIONS,
      });
    }
    projects.sort((a, b) => b.last_active_at.localeCompare(a.last_active_at));
    const agents = await Promise.all(
      IMPORT_AGENTS.map(async (agent) => ({
        agent,
        folder: this.folders[agent],
        found: await folderExists(this.folders[agent]),
      })),
    );
    return { projects, agents };
  }

  /**
   * Makes each folder's repository a Repo (an imported one is kept), and with `conversations` each past conversation
   * there a Session in the Repo folder: its file is copied into the folder of an account of its agent, so the Session
   * shows it and its next message resumes it. A conversation already imported is skipped.
   */
  async import(input: WelcomeImport): Promise<WelcomeImportResult> {
    const found = input.conversations ? await findConversations(this.folders) : [];
    const result: WelcomeImportResult = { repos: 0, sessions: 0, skipped: [] };
    const imported = this.importedIds();
    for (const folder of new Set(input.paths)) {
      const top = (await folderExists(folder)) ? await this.git.topFolder(folder) : null;
      if (top === null) {
        result.skipped.push({ path: folder, reason: 'Not a git repository' });
        continue;
      }
      let repoId = this.repoAt(top)?.id;
      if (repoId === undefined) {
        repoId = (await this.repos.import(top)).id;
        result.repos++;
      }
      const here = found.filter((one) => one.cwd === folder && !imported.has(`${one.agent}:${one.id}`));
      if (here.length === 0) continue;
      const branch = (await this.git.currentBranch(top)) ?? (await this.git.defaultBranch(top)) ?? 'main';
      for (const agent of IMPORT_AGENTS) {
        const mine = here.filter((one) => one.agent === agent);
        if (mine.length === 0) continue;
        const account = this.accountFor(agent);
        if (account === null) {
          result.skipped.push({
            path: folder,
            reason: `${mine.length} ${AGENT_NAME[agent]} conversation${mine.length === 1 ? '' : 's'}: no ${AGENT_NAME[agent]} account to hold them`,
          });
          continue;
        }
        for (const one of mine) {
          await this.copyInto(one, account.configDir, top);
          this.createSession(one, { repoId, branch, accountId: account.id, plan: account.plan });
          imported.set(`${one.agent}:${one.id}`, '');
          result.sessions++;
        }
      }
    }
    return result;
  }

  /**
   * Makes each picked conversation a Session in the Repo of the folder it ran in, as `import` does for a whole folder:
   * the folder's repository becomes a Repo when it is none yet. A conversation already imported is skipped; one no
   * longer in the CLI's history is named in `skipped`.
   */
  async importConversations(input: ConversationImport): Promise<WelcomeImportResult> {
    const found = await findConversations(this.folders);
    const result: WelcomeImportResult = { repos: 0, sessions: 0, skipped: [] };
    const imported = this.importedIds();
    const byFolder = new Map<string, FoundConversation[]>();
    const missing: string[] = [];
    for (const ref of input.conversations) {
      const key = `${ref.agent}:${ref.id}`;
      if (imported.has(key)) continue;
      const one = found.find((candidate) => candidate.agent === ref.agent && candidate.id === ref.id);
      if (one === undefined) {
        missing.push(key);
        continue;
      }
      const list = byFolder.get(one.cwd) ?? [];
      if (!list.includes(one)) byFolder.set(one.cwd, [...list, one]);
    }
    for (const [folder, here] of byFolder) {
      const top = (await folderExists(folder)) ? await this.git.topFolder(folder) : null;
      if (top === null) {
        result.skipped.push({ path: folder, reason: 'Not a git repository' });
        continue;
      }
      let repoId = this.repoAt(top)?.id;
      if (repoId === undefined) {
        repoId = (await this.repos.import(top)).id;
        result.repos++;
      }
      const branch = (await this.git.currentBranch(top)) ?? (await this.git.defaultBranch(top)) ?? 'main';
      for (const agent of IMPORT_AGENTS) {
        const mine = here.filter((one) => one.agent === agent);
        if (mine.length === 0) continue;
        const account = this.accountFor(agent);
        if (account === null) {
          result.skipped.push({
            path: folder,
            reason: `${mine.length} ${AGENT_NAME[agent]} conversation${mine.length === 1 ? '' : 's'}: no ${AGENT_NAME[agent]} account to hold them`,
          });
          continue;
        }
        for (const one of mine) {
          await this.copyInto(one, account.configDir, top);
          this.createSession(one, { repoId, branch, accountId: account.id, plan: account.plan });
          imported.set(`${one.agent}:${one.id}`, '');
          result.sessions++;
        }
      }
    }
    for (const key of missing) result.skipped.push({ path: key, reason: "Not found in the agent's history" });
    return result;
  }

  /** An account of `agent` to hold its conversations: the one its runs go under, else any with a folder. */
  private accountFor(agent: ImportAgent): { id: string; configDir: string; plan: string | null } | null {
    try {
      const row = this.accounts.forRun(agent);
      if (row.configDir !== null) return { id: row.id, configDir: row.configDir, plan: row.plan };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
    return null;
  }

  /** Copies a conversation's file where its agent looks for it from the Repo folder: an existing copy is kept. */
  private async copyInto(one: FoundConversation, configDir: string, top: string): Promise<void> {
    const target =
      one.agent === Agent.Claude
        ? path.join(configDir, 'projects', projectKey(top), `${one.id}.jsonl`)
        : path.join(configDir, one.relative);
    const there = await stat(target).catch(() => null);
    if (there !== null) return;
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(one.file, target);
  }

  private createSession(
    one: FoundConversation,
    on: { repoId: string; branch: string; accountId: string; plan: string | null },
  ): void {
    const model = this.accounts.modelFor(one.agent, this.sessions.defaultsFor(on.repoId).model, on.plan);
    const row = this.sessions.create({
      kind: SessionKind.Repo,
      repoId: on.repoId,
      branch: on.branch,
      model,
      workspaceMode: WorkspaceMode.Folder,
    });
    this.sessions.write(row.id, {
      title: one.title,
      agent: one.agent,
      harness: one.agent,
      lastRunAgent: one.agent,
      lastRunHarness: one.agent,
      accountId: on.accountId,
      ...(one.agent === Agent.Claude ? { sdkSessionId: one.id } : { codexThreadId: one.id }),
      createdAt: one.startedAt ?? one.lastActiveAt,
      lastActiveAt: one.lastActiveAt,
    });
  }

  /** `agent:id` of every conversation a Session holds already, with the Session's id. */
  private importedIds(): Map<string, string> {
    const rows = this.store.db
      .select({ id: sessions.id, sdk: sessions.sdkSessionId, codex: sessions.codexThreadId })
      .from(sessions)
      .where(or(sql`${sessions.sdkSessionId} is not null`, sql`${sessions.codexThreadId} is not null`))
      .all();
    const ids = new Map<string, string>();
    for (const row of rows) {
      if (row.sdk !== null) ids.set(`${Agent.Claude}:${row.sdk}`, row.id);
      if (row.codex !== null) ids.set(`${Agent.Codex}:${row.codex}`, row.id);
    }
    return ids;
  }

  private repoAt(folder: string): { id: string } | undefined {
    return this.store.db
      .select({ id: repos.id })
      .from(repos)
      .where(and(eq(repos.path, folder), isNull(repos.removedAt)))
      .get();
  }
}
