import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type CreateTextGenerator,
  ErrorCode,
  type ListTextGeneratorModels,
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
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { textGenerators } from '../db/schema';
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
  type WritingPolicy,
} from './prompts';
import { TEXT_GENERATOR_DRIVERS, type TextGeneratorConnection, TextGeneratorFailed } from './text-generator-drivers';

const SETTING = 'text_generation';
const DEFAULT_SETTING: TextGenerationSetting = {
  generator_id: null,
  style: WritingStyle.RepoConventions,
  custom_instructions: '',
};
const AGENTS_FILE_LIMIT = 20_000;

/** The Keychain item holding a text generator's API key (ADR 0004). */
export const textGeneratorKey = (id: string) => `text-generator:${id}`;

type Row = typeof textGenerators.$inferSelect;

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

  /** Whether a generator that is on is chosen, so a caller gathers what it needs only then. */
  active(): boolean {
    return this.chosen() !== null;
  }

  view(): TextGeneration {
    return { ...this.setting(), generators: this.rows().map((row) => this.toView(row)) };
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
    if (this.setting().generator_id === id)
      this.settings.update({ [SETTING]: { ...this.setting(), generator_id: null } });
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

  /** A new Session's title from its first message. */
  async sessionTitle(message: string): Promise<string | null> {
    const reply = await this.generate('Session title', sessionTitlePrompt(message), titleReply);
    return reply === null ? null : sessionTitleText(maskSecrets(reply.title));
  }

  /** A commit message for the staged changes, and with `includeBranch` a branch fragment for them. */
  async commitMessage(
    repo: RepoContext,
    input: { branch: string | null; stagedSummary: string; stagedPatch: string; includeBranch: boolean },
  ): Promise<{ message: string; branch: string | null } | null> {
    const policy = await this.policy(repo);
    const prompt = commitMessagePrompt({ ...input, policy });
    const reply: { subject: string; body: string; branch?: string } | null = input.includeBranch
      ? await this.generate('commit message', prompt, commitWithBranchReply)
      : await this.generate('commit message', prompt, commitReply);
    if (reply === null) return null;
    const subject = commitSubject(maskSecrets(reply.subject), policy.style === WritingStyle.ConventionalCommits);
    const body = maskSecrets(reply.body).trim();
    return {
      message: body ? `${subject}\n\n${body}` : subject,
      branch: reply.branch === undefined ? null : branchFragment(maskSecrets(reply.branch)),
    };
  }

  /** A branch fragment for the work `message` describes. */
  async branchName(message: string): Promise<string | null> {
    const reply = await this.generate('branch name', branchNamePrompt(message), branchReply);
    return reply === null ? null : branchFragment(maskSecrets(reply.branch));
  }

  /** A pull request's title and Markdown description from the branch's commits and diff against its base. */
  async pullRequest(
    repo: RepoContext,
    input: { baseBranch: string; headBranch: string; commitSummary: string; diffSummary: string; diffPatch: string },
  ): Promise<{ title: string; description: string } | null> {
    const policy = await this.policy(repo);
    const reply = await this.generate('pull request text', pullRequestPrompt({ ...input, policy }), pullRequestReply);
    if (reply === null) return null;
    return { title: pullRequestTitle(maskSecrets(reply.title)), description: maskSecrets(reply.body).trim() };
  }

  /** Runs the chosen generator; null for Default, or when the chosen one is off, has no model or fails. */
  private async generate<T>(task: string, prompt: string, reply: z.ZodType<T>): Promise<T | null> {
    const chosen = this.chosen();
    if (chosen === null) return null;
    const label = textGeneratorName(this.toView(chosen));
    try {
      if (chosen.model === null) throw new TextGeneratorFailed(`${label} has no model chosen.`);
      const connection = { baseUrl: chosen.baseUrl, apiKey: await this.savedKey(chosen), label };
      const text = await TEXT_GENERATOR_DRIVERS[chosen.kind].generate(connection, chosen.model, prompt);
      let value: unknown;
      try {
        value = JSON.parse(extractJsonObject(text));
      } catch {
        value = undefined;
      }
      const parsed = reply.safeParse(value);
      if (!parsed.success) throw new TextGeneratorFailed(`${label} returned invalid structured output.`);
      this.failures.delete(chosen.id);
      return parsed.data;
    } catch (error) {
      const why = maskSecrets(
        error instanceof TextGeneratorFailed || error instanceof ApiError
          ? error.message
          : `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.failures.set(chosen.id, why);
      this.logger.warn(`${task} fell back to the default: ${why}`);
      return null;
    }
  }

  /** What the writing style adds to commit and pull request prompts. */
  private async policy(repo: RepoContext): Promise<WritingPolicy> {
    const { style, custom_instructions } = this.setting();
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

  /** The chosen generator while it exists and is on; null for Default. */
  private chosen(): Row | null {
    const id = this.setting().generator_id;
    if (id === null) return null;
    const row = this.store.db.select().from(textGenerators).where(eq(textGenerators.id, id)).get();
    return row?.enabled ? row : null;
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
