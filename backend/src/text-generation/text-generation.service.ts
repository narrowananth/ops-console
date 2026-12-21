import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type CreateTextGenerator,
  DEFAULT_GENERATOR,
  ErrorCode,
  type ListTextGeneratorModels,
  type PutRepoTextGeneration,
  type RepoTextGeneration,
  type TextGeneration,
  type TextGenerationSetting,
  type TextGenerator,
  type TextGeneratorKind,
  type TextGeneratorModel,
  type TextGeneratorModels,
  textGenerationSettingSchema,
  textGeneratorName,
  type UpdateTextGenerator,
  WritingStyle,
} from '@ops-console/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { repos, repoTextGeneration, textGenerators } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { maskSecrets } from '../secrets/secret-values';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import {
  branchFragment,
  branchNamePrompt,
  CONVENTIONAL_COMMITS,
  commitMessagePrompt,
  commitSubject,
  extractJsonObject,
  pullRequestPrompt,
  pullRequestTitle,
  REPO_CONVENTIONS,
  sessionTitlePrompt,
  sessionTitleText,
  type TitleMessage,
  titleContext,
  type WritingPolicy,
} from './prompts';
import { TEXT_GENERATOR_DRIVERS, type TextGeneratorConnection, TextGeneratorFailed } from './text-generator-drivers';

const SETTING = 'text_generation';
const DEFAULT_SETTING: TextGenerationSetting = {
  generator_id: null,
  source_control_generator_id: null,
  style: WritingStyle.RepoConventions,
  custom_instructions: '',
  title_instructions: '',
};
const AGENTS_FILE_LIMIT = 20_000;
/** A new Session's title is tried three times, 2 s then 4 s apart, all within 45 s (t3code's limits). */
const TITLE_RETRY_WAITS_MS = [2_000, 4_000];
const INITIAL_TITLE_TIMEOUT_MS = 45_000;
/** A refused key or a spent quota fails the same way on every try. */
const REFUSAL = /rejected the API key|forbidden|unauthori[sz]ed|quota|usage limit/i;
const FAILURE_MESSAGE_LIMIT = 300;

/** The Keychain item holding a text generator's API key (ADR 0004). */
export const textGeneratorKey = (id: string) => `text-generator:${id}`;

type Row = typeof textGenerators.$inferSelect;
type RepoRow = typeof repoTextGeneration.$inferSelect;

/** What writes for a task: Session titles, or commit messages, branch names and pull request text. */
type Task = 'title' | 'source_control';

/** The Repo a Session title is written for; the inbox shows its name beside the title. */
export type TitleRepo = { repoId: string | null; repoName?: string | undefined };

/** What the Workspace reads for Repository conventions: the git log and the Git host's pull request list. */
export interface RepoReader {
  recentSubjects(dir: string): Promise<string[]>;
  pullRequestTitles(repoId: string): Promise<string[]>;
}

/** The Repo a commit or pull request is written for. */
export type RepoContext = { dir: string; repoId: string | null };

const titleReply = z.object({ title: z.string() });
const commitReply = z.object({ subject: z.string(), body: z.string().default('') });
const commitWithBranchReply = commitReply.extend({ branch: z.string() });
const branchReply = z.object({ branch: z.string() });
const pullRequestReply = z.object({ title: z.string(), body: z.string().default('') });

/**
 * Text generators: model APIs the daemon calls to write Session titles, branch names, commit messages and pull request
 * text. Every method that writes returns null when Default is chosen, or the chosen generator is off or fails; the
 * caller then writes that text as it always has.
 */
@Injectable()
export class TextGenerationService {
  private readonly logger = new Logger('text-generation');
  /** Why each generator's last generation failed, until its next success. Memory only. */
  private readonly failures = new Map<string, string>();
  /** Model lists by generator, with the config they were read with. */
  private readonly models = new Map<string, { config: string; models: TextGeneratorModel[] }>();
  private repoReader: RepoReader | null = null;
  /** The waits between a new Session title's tries; a test shortens them. */
  titleRetryWaitsMs: readonly number[] = TITLE_RETRY_WAITS_MS;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: SETTING, schema: textGenerationSettingSchema, default: DEFAULT_SETTING });
  }

  useRepoReader(reader: RepoReader): void {
    this.repoReader = reader;
  }

  /** Whether a generator that is on writes `task` for the Repo, so a caller gathers what it needs only then. */
  active(repoId: string | null = null, task: Task = 'source_control'): boolean {
    return this.chosen(repoId, task) !== null;
  }

  view(): TextGeneration {
    return {
      ...this.setting(),
      generators: this.rows().map((row) => this.toView(row)),
      repos: this.store.db
        .select()
        .from(repoTextGeneration)
        .all()
        .map((row) => repoView(row)),
    };
  }

  /** A Repo's own settings; every field null while it inherits them all. */
  repo(repoId: string): RepoTextGeneration {
    this.repoOrThrow(repoId);
    const row = this.store.db.select().from(repoTextGeneration).where(eq(repoTextGeneration.repoId, repoId)).get();
    return row
      ? repoView(row)
      : {
          repo_id: repoId,
          generator_id: null,
          source_control_generator_id: null,
          style: null,
          custom_instructions: null,
          title_instructions: null,
        };
  }

  /** Replaces a Repo's own settings; with every field inheriting, the Repo has none left. */
  putRepo(repoId: string, input: PutRepoTextGeneration): RepoTextGeneration {
    this.repoOrThrow(repoId);
    for (const id of [input.generator_id, input.source_control_generator_id]) {
      if (id == null || id === DEFAULT_GENERATOR) continue;
      if (!this.store.db.select({ id: textGenerators.id }).from(textGenerators).where(eq(textGenerators.id, id)).get())
        throw new ApiError(400, ErrorCode.ValidationFailed, `no text generator ${id}`);
    }
    const values = {
      generatorId: input.generator_id ?? null,
      sourceControlGeneratorId: input.source_control_generator_id ?? null,
      style: input.style ?? null,
      customInstructions: input.custom_instructions ?? null,
      titleInstructions: input.title_instructions ?? null,
    };
    const inherits = Object.values(values).every((value) => value === null);
    this.store.write((tx) => {
      if (inherits) {
        tx.delete(repoTextGeneration).where(eq(repoTextGeneration.repoId, repoId)).run();
        return;
      }
      tx.insert(repoTextGeneration)
        .values({ repoId, ...values })
        .onConflictDoUpdate({
          target: repoTextGeneration.repoId,
          set: { ...values, updatedAt: new Date().toISOString() },
        })
        .run();
    });
    return repoView({ repoId, ...values, updatedAt: '' });
  }

  /** Reset all: the Repo inherits every setting again. */
  resetRepo(repoId: string): void {
    this.repoOrThrow(repoId);
    this.store.write((tx) => {
      tx.delete(repoTextGeneration).where(eq(repoTextGeneration.repoId, repoId)).run();
    });
  }

  private repoOrThrow(repoId: string): void {
    const repo = this.store.db.select({ id: repos.id }).from(repos).where(eq(repos.id, repoId)).get();
    if (!repo) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
  }

  async create(input: CreateTextGenerator): Promise<TextGenerator> {
    const id = randomUUID();
    const key = input.api_key?.trim() ?? '';
    if (key) await this.keychain.set(textGeneratorKey(id), key);
    this.store.write((tx) => {
      tx.insert(textGenerators)
        .values({
          id,
          kind: input.kind,
          label: input.label ?? null,
          baseUrl: input.base_url,
          model: input.model ?? null,
          enabled: input.enabled,
          hasKey: key !== '',
        })
        .run();
    });
    return this.toView(this.row(id));
  }

  /** A changed base URL with no new key drops the saved one: a key only goes to the endpoint it was saved for. */
  async update(id: string, input: UpdateTextGenerator): Promise<TextGenerator> {
    const row = this.row(id);
    const movedUrl = input.base_url !== undefined && input.base_url !== row.baseUrl;
    let hasKey = row.hasKey;
    if (input.api_key !== undefined && input.api_key.trim() !== '') {
      await this.keychain.set(textGeneratorKey(id), input.api_key.trim());
      hasKey = true;
    } else if (input.api_key !== undefined || (movedUrl && row.hasKey)) {
      await this.keychain.delete(textGeneratorKey(id)).catch(() => {});
      hasKey = false;
    }
    this.store.write((tx) => {
      tx.update(textGenerators)
        .set({
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.base_url !== undefined ? { baseUrl: input.base_url } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          hasKey,
        })
        .where(eq(textGenerators.id, id))
        .run();
    });
    this.failures.delete(id);
    return this.toView(this.row(id));
  }

  async remove(id: string): Promise<void> {
    this.row(id);
    await this.keychain.delete(textGeneratorKey(id)).catch(() => {});
    this.store.write((tx) => {
      tx.delete(textGenerators).where(eq(textGenerators.id, id)).run();
    });
    this.failures.delete(id);
    this.models.delete(id);
    // A choice that named it inherits again: a Repo's the console's, the console's Default or the same as titles.
    const setting = this.setting();
    if (setting.generator_id === id || setting.source_control_generator_id === id)
      this.settings.update({
        [SETTING]: {
          ...setting,
          generator_id: setting.generator_id === id ? null : setting.generator_id,
          source_control_generator_id:
            setting.source_control_generator_id === id ? null : setting.source_control_generator_id,
        },
      });
    this.store.write((tx) => {
      tx.update(repoTextGeneration).set({ generatorId: null }).where(eq(repoTextGeneration.generatorId, id)).run();
      tx.update(repoTextGeneration)
        .set({ sourceControlGeneratorId: null })
        .where(eq(repoTextGeneration.sourceControlGeneratorId, id))
        .run();
      tx.delete(repoTextGeneration)
        .where(
          and(
            isNull(repoTextGeneration.generatorId),
            isNull(repoTextGeneration.sourceControlGeneratorId),
            isNull(repoTextGeneration.style),
            isNull(repoTextGeneration.customInstructions),
            isNull(repoTextGeneration.titleInstructions),
          ),
        )
        .run();
    });
  }

  /** The models a generator's API serves; with `test`, one tiny request too. Failures are `upstream_failed`. */
  async listModels(input: ListTextGeneratorModels): Promise<TextGeneratorModels> {
    const saved = input.id === undefined ? null : this.row(input.id);
    let kind: TextGeneratorKind;
    let baseUrl: string;
    let apiKey: string;
    if (input.kind !== undefined && input.base_url !== undefined) {
      kind = input.kind;
      baseUrl = input.base_url;
      // The saved key goes only to the endpoint it was saved for.
      apiKey = input.api_key?.trim() || (saved?.baseUrl === baseUrl ? await this.savedKey(saved) : '');
    } else if (saved) {
      kind = saved.kind;
      baseUrl = saved.baseUrl;
      apiKey = await this.savedKey(saved);
    } else {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'an id, or a kind and a base_url');
    }
    const label = textGeneratorName({ label: saved?.label ?? null, kind, base_url: baseUrl });
    const connection: TextGeneratorConnection = { baseUrl, apiKey, label };
    const driver = TEXT_GENERATOR_DRIVERS[kind];
    const config = createHash('sha256')
      .update(JSON.stringify([kind, baseUrl, apiKey, label]))
      .digest('hex');
    // Unsaved settings, or a test, reach the API rather than trust the kept list.
    const fresh = input.kind !== undefined || input.test === true || input.refresh === true;
    const kept = saved ? this.models.get(saved.id) : undefined;
    try {
      const models = !fresh && kept?.config === config ? kept.models : await driver.listModels(connection);
      if (saved && input.kind === undefined) this.models.set(saved.id, { config, models });
      if (input.test !== true) return { models };
      // Some APIs list models without checking the key: only an answer proves the key, endpoint and model.
      const model =
        input.model ??
        (input.kind === undefined ? saved?.model : null) ??
        (models.find((one) => /haiku|mini|flash|nano/i.test(one.id)) ?? models[0])?.id;
      if (model === undefined) throw new TextGeneratorFailed(`${label} lists no models to test with.`);
      await driver.generate(connection, model, 'Reply with OK.');
      if (saved) this.failures.delete(saved.id);
      return { models, tested_model: model };
    } catch (error) {
      if (error instanceof TextGeneratorFailed) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message);
      throw error;
    }
  }

  /**
   * A new Session's title from its first message, with the Session title instructions that apply to its Repo. Tried up
   * to three times, 2 s then 4 s apart, all within 45 s; a refused key or a spent quota is not tried again.
   */
  async sessionTitle(message: string, repo: TitleRepo = { repoId: null }): Promise<string | null> {
    const chosen = this.chosen(repo.repoId, 'title');
    if (chosen === null) return null;
    const instructions = this.effective(repo.repoId).title_instructions;
    const prompt = sessionTitlePrompt({ message, repoName: repo.repoName, instructions });
    const deadline = Date.now() + INITIAL_TITLE_TIMEOUT_MS;
    for (let tried = 0; ; tried++) {
      const outcome = await this.attempt(chosen, prompt, titleReply, deadline - Date.now());
      if (outcome.ok) return sessionTitleText(maskSecrets(outcome.value.title));
      const wait = this.titleRetryWaitsMs[tried];
      if (wait === undefined || REFUSAL.test(outcome.why) || Date.now() + wait >= deadline) {
        this.failed(chosen, 'Session title', outcome.why);
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, wait).unref());
    }
  }

  /**
   * A Session's title written again from its whole conversation, as t3code's Regenerate title: one try. Refused with
   * Default chosen, which writes no title from a conversation, and with no message to read.
   */
  async regenerateTitle(input: {
    messages: readonly TitleMessage[];
    previousTitle: string;
    repo: TitleRepo;
  }): Promise<string | null> {
    const chosen = this.chosen(input.repo.repoId, 'title');
    if (chosen === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'Regenerate title needs a text generator. Choose one in Settings › Text generation.',
      );
    }
    const context = titleContext(input.messages);
    if (context === '') throw new ApiError(409, ErrorCode.InvalidState, 'This Session has no messages to title yet.');
    const prompt = sessionTitlePrompt({
      message: context,
      repoName: input.repo.repoName,
      instructions: this.effective(input.repo.repoId).title_instructions,
      previousTitle: input.previousTitle,
    });
    const outcome = await this.attempt(chosen, prompt, titleReply);
    if (!outcome.ok) {
      this.failed(chosen, 'Session title', outcome.why);
      throw new ApiError(502, ErrorCode.UpstreamFailed, cutFailure(outcome.why));
    }
    return sessionTitleText(maskSecrets(outcome.value.title));
  }

  /** A commit message for the staged changes, and with `includeBranch` a branch fragment for them. */
  async commitMessage(
    repo: RepoContext,
    input: { branch: string | null; stagedSummary: string; stagedPatch: string; includeBranch: boolean },
  ): Promise<{ message: string; branch: string | null } | null> {
    const policy = await this.policy(repo);
    const prompt = commitMessagePrompt({ ...input, policy });
    const reply: { subject: string; body: string; branch?: string } | null = input.includeBranch
      ? await this.generate('commit message', prompt, commitWithBranchReply, repo.repoId)
      : await this.generate('commit message', prompt, commitReply, repo.repoId);
    if (reply === null) return null;
    const subject = commitSubject(maskSecrets(reply.subject), policy.style === WritingStyle.ConventionalCommits);
    const body = maskSecrets(reply.body).trim();
    return {
      message: body ? `${subject}\n\n${body}` : subject,
      branch: reply.branch === undefined ? null : branchFragment(maskSecrets(reply.branch)),
    };
  }

  /** A branch fragment for the work `message` describes. */
  async branchName(message: string, repoId: string | null = null): Promise<string | null> {
    const reply = await this.generate('branch name', branchNamePrompt(message), branchReply, repoId);
    return reply === null ? null : branchFragment(maskSecrets(reply.branch));
  }

  /** A pull request's title and Markdown description from the branch's commits and diff against its base. */
  async pullRequest(
    repo: RepoContext,
    input: { baseBranch: string; headBranch: string; commitSummary: string; diffSummary: string; diffPatch: string },
  ): Promise<{ title: string; description: string } | null> {
    const policy = await this.policy(repo);
    const reply = await this.generate(
      'pull request text',
      pullRequestPrompt({ ...input, policy }),
      pullRequestReply,
      repo.repoId,
    );
    if (reply === null) return null;
    return { title: pullRequestTitle(maskSecrets(reply.title)), description: maskSecrets(reply.body).trim() };
  }

  /** Runs the generator that writes `kind` for the Repo; null for Default, or when it is off, has no model or fails. */
  private async generate<T>(
    task: string,
    prompt: string,
    reply: z.ZodType<T>,
    repoId: string | null = null,
    kind: Task = 'source_control',
  ): Promise<T | null> {
    const chosen = this.chosen(repoId, kind);
    if (chosen === null) return null;
    const outcome = await this.attempt(chosen, prompt, reply);
    if (outcome.ok) return outcome.value;
    this.failed(chosen, task, outcome.why);
    return null;
  }

  /** One call to `chosen`, its reply read as `reply`; a failure comes back worded for the operator. */
  private async attempt<T>(
    chosen: Row,
    prompt: string,
    reply: z.ZodType<T>,
    timeoutMs?: number,
  ): Promise<{ ok: true; value: T } | { ok: false; why: string }> {
    const label = textGeneratorName(this.toView(chosen));
    try {
      if (chosen.model === null) throw new TextGeneratorFailed(`${label} has no model chosen.`);
      if (timeoutMs !== undefined && timeoutMs <= 0)
        throw new TextGeneratorFailed(`${label} took too long to respond.`);
      const connection = { baseUrl: chosen.baseUrl, apiKey: await this.savedKey(chosen), label };
      const text = await TEXT_GENERATOR_DRIVERS[chosen.kind].generate(connection, chosen.model, prompt, timeoutMs);
      let value: unknown;
      try {
        value = JSON.parse(extractJsonObject(text));
      } catch {
        value = undefined;
      }
      const parsed = reply.safeParse(value);
      if (!parsed.success) throw new TextGeneratorFailed(`${label} returned invalid structured output.`);
      this.failures.delete(chosen.id);
      return { ok: true, value: parsed.data };
    } catch (error) {
      const why = maskSecrets(
        error instanceof TextGeneratorFailed || error instanceof ApiError
          ? error.message
          : `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: false, why };
    }
  }

  /** Keeps why the generator failed for its row in Settings, and logs it. */
  private failed(chosen: Row, task: string, why: string): void {
    this.failures.set(chosen.id, why);
    this.logger.warn(`${task} fell back to the default: ${why}`);
  }

  /** What the writing style adds to commit and pull request prompts, with the Repo's own style over the console's. */
  private async policy(repo: RepoContext): Promise<WritingPolicy> {
    const { style, custom_instructions } = this.effective(repo.repoId);
    if (style === WritingStyle.ConventionalCommits) return CONVENTIONAL_COMMITS;
    if (style === WritingStyle.Custom) {
      const own = custom_instructions.trim() || undefined;
      return { style, commitInstructions: own, pullRequestInstructions: own };
    }
    const reader = this.repoReader;
    const [subjects, titles, agents] = await Promise.all([
      reader ? reader.recentSubjects(repo.dir).catch(() => []) : [],
      reader && repo.repoId ? reader.pullRequestTitles(repo.repoId).catch(() => []) : [],
      readAgentsFile(repo.dir),
    ]);
    const examples = [
      ...(subjects.length > 0 ? [['Recent commit subjects from this repository:', ...subjects].join('\n')] : []),
      ...(titles.length > 0 ? [['Recent pull request titles from this repository:', ...titles].join('\n')] : []),
      ...(agents ? [`Local AGENTS.md:\n${agents}`] : []),
    ].join('\n\n');
    if (!examples) return REPO_CONVENTIONS;
    return {
      style,
      commitInstructions: `${REPO_CONVENTIONS.commitInstructions}\n\n${examples}`,
      pullRequestInstructions: `${REPO_CONVENTIONS.pullRequestInstructions}\n\n${examples}`,
    };
  }

  /** The console's setting with the Repo's own fields over it: a Repo field that is null inherits. */
  private effective(repoId: string | null): TextGenerationSetting {
    const base = this.setting();
    const own =
      repoId === null
        ? undefined
        : this.store.db.select().from(repoTextGeneration).where(eq(repoTextGeneration.repoId, repoId)).get();
    if (!own) return base;
    return {
      generator_id: own.generatorId ?? base.generator_id,
      source_control_generator_id: own.sourceControlGeneratorId ?? base.source_control_generator_id,
      style: own.style ?? base.style,
      custom_instructions: own.customInstructions ?? base.custom_instructions,
      title_instructions: own.titleInstructions ?? base.title_instructions,
    };
  }

  /**
   * The generator that writes `task` for the Repo while it exists and is on; null for Default. Commits, branches and
   * pull requests use their own choice when one is set, else the one titles use.
   */
  private chosen(repoId: string | null = null, task: Task = 'source_control'): Row | null {
    const pick = (setting: TextGenerationSetting) =>
      task === 'source_control' ? (setting.source_control_generator_id ?? setting.generator_id) : setting.generator_id;
    // A Repo's pick that is off falls back to the console's, as a project override's does in t3code.
    const picks = repoId === null ? [pick(this.setting())] : [pick(this.effective(repoId)), pick(this.setting())];
    for (const picked of picks) {
      if (picked === null || picked === DEFAULT_GENERATOR) return null;
      const row = this.store.db.select().from(textGenerators).where(eq(textGenerators.id, picked)).get();
      if (row?.enabled) return row;
    }
    return null;
  }

  private async savedKey(row: Row): Promise<string> {
    return row.hasKey ? ((await this.keychain.get(textGeneratorKey(row.id))) ?? '') : '';
  }

  private setting(): TextGenerationSetting {
    return this.settings.get(SETTING, textGenerationSettingSchema);
  }

  private rows(): Row[] {
    return this.store.db.select().from(textGenerators).orderBy(asc(textGenerators.createdAt)).all();
  }

  private row(id: string): Row {
    const row = this.store.db.select().from(textGenerators).where(eq(textGenerators.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such text generator');
    return row;
  }

  private toView(row: Row): TextGenerator {
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      base_url: row.baseUrl,
      model: row.model,
      enabled: row.enabled,
      has_key: row.hasKey,
      last_error: this.failures.get(row.id) ?? null,
    };
  }
}

/** A failure's last line, at most 300 characters, never through half an emoji (t3code's rule). */
function cutFailure(why: string): string {
  const detail = why
    .trimEnd()
    .slice(why.trimEnd().lastIndexOf('\n') + 1)
    .trimStart();
  if (detail.length <= FAILURE_MESSAGE_LIMIT) return detail || 'Title generation failed.';
  const keep = FAILURE_MESSAGE_LIMIT - 1;
  const last = detail.charCodeAt(keep - 1);
  return `${detail.slice(0, keep - (last >= 0xd800 && last <= 0xdbff ? 1 : 0))}…`;
}

function repoView(row: RepoRow): RepoTextGeneration {
  return {
    repo_id: row.repoId,
    generator_id: row.generatorId,
    source_control_generator_id: row.sourceControlGeneratorId,
    style: row.style,
    custom_instructions: row.customInstructions,
    title_instructions: row.titleInstructions,
  };
}

/** The Repo's `AGENTS.md` at its top, up to 20,000 bytes; empty when missing, too large or outside the folder. */
async function readAgentsFile(dir: string): Promise<string> {
  try {
    const root = await realpath(dir);
    const file = await realpath(path.join(root, 'AGENTS.md'));
    const relative = path.relative(root, file);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return '';
    const info = await stat(file);
    if (!info.isFile() || info.size > AGENTS_FILE_LIMIT) return '';
    return (await readFile(file, 'utf8')).trim();
  } catch {
    return '';
  }
}
