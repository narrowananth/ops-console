import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AGENT_NAME,
  applyRepoOverrides,
  type CreateTextGenerator,
  DEFAULT_GENERATOR,
  ErrorCode,
  TextGeneratorKind as GeneratorKind,
  type ListTextGeneratorModels,
  type PutRepoTextGeneration,
  type RepoSettingId,
  type RepoTextGeneration,
  ReviewGuideAttention,
  type ReviewGuideStop,
  type TextGeneration,
  type TextGenerationSetting,
  type TextGenerator,
  type TextGeneratorModel,
  type TextGeneratorModels,
  textGenerationSettingSchema,
  textGeneratorName,
  type UpdateTextGenerator,
  WritingStyle,
} from '@ops-console/shared';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { ApiError } from '../common/errors';
import { repos, textGenerators } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { maskSecrets } from '../secrets/secret-values';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import {
  branchFragment,
  branchNamePrompt,
  CONVENTIONAL_COMMITS,
  commitMessagePrompt,
  commitSubject,
  extractJsonObject,
  promptSuggestionPrompt,
  promptSuggestionText,
  pullRequestPrompt,
  pullRequestTitle,
  REPO_CONVENTIONS,
  type ReviewGuideInput,
  reviewGuidePrompt,
  sessionTitlePrompt,
  sessionTitleText,
  type TitleMessage,
  titleContext,
  transcriptCleanupPrompt,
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
  transcript_instructions: '',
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

/** What a generator reaches: an API at a base URL with its key, or an Agent account through the Console relay. */
type Target = { kind: GeneratorKind; baseUrl: string; accountId: string | null; apiKey: string };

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
const suggestionReply = z.object({ suggestion: z.string() });
const transcriptReply = z.object({ transcription: z.string() });
const reviewGuideReply = z.object({
  stops: z
    .array(
      z.object({
        title: z.string(),
        summary: z.string().default(''),
        attention: z
          .object({ kind: z.enum(ReviewGuideAttention), note: z.string() })
          .nullable()
          .catch(null)
          .default(null),
        files: z.array(z.object({ path: z.string(), note: z.string().default('') })).default([]),
        questions: z.array(z.string()).default([]),
      }),
    )
    .min(1),
});
/** t3code's bounds on a guide: at most 8 stops, 2 questions a stop. */
const REVIEW_GUIDE_STOPS = 8;
const REVIEW_GUIDE_QUESTIONS = 2;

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
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
  ) {
    registry.register({ key: SETTING, schema: textGenerationSettingSchema, default: DEFAULT_SETTING });
    for (const id of ['text_generation.generator_id', 'text_generation.source_control_generator_id'] as const)
      repoSettings.check(id, (value) => this.generatorOrThrow(String(value)));
  }

  useRepoReader(reader: RepoReader): void {
    this.repoReader = reader;
  }

  /** Whether a generator that is on writes `task` for the Repo, so a caller gathers what it needs only then. */
  active(repoId: string | null = null, task: Task = 'source_control'): boolean {
    return this.chosen(repoId, task) !== null;
  }

  view(): TextGeneration {
    const byRepo = new Map<string, Partial<Record<RepoSettingId, unknown>>>();
    for (const one of this.repoSettings.list()) {
      if (!REPO_FIELDS.some((field) => field.id === one.setting_id)) continue;
      byRepo.set(one.repo_id, { ...byRepo.get(one.repo_id), [one.setting_id]: one.value });
    }
    return {
      ...this.setting(),
      generators: this.rows().map((row) => this.toView(row)),
      repos: [...byRepo].map(([repoId, own]) => repoView(repoId, own)),
    };
  }

  /** A Repo's own settings; every field null while it inherits them all. */
  repo(repoId: string): RepoTextGeneration {
    this.repoOrThrow(repoId);
    return repoView(repoId, this.repoSettings.overrides(repoId));
  }

  /** Replaces a Repo's own settings: a field left out or null inherits. */
  putRepo(repoId: string, input: PutRepoTextGeneration): RepoTextGeneration {
    this.repoOrThrow(repoId);
    for (const id of [input.generator_id, input.source_control_generator_id]) if (id != null) this.generatorOrThrow(id);
    const values = Object.fromEntries(REPO_FIELDS.map(({ id, field }) => [id, input[field] ?? undefined]));
    this.repoSettings.update(
      repoId,
      REPO_FIELDS.map((one) => one.id),
      (tx) => this.repoSettings.write(tx, repoId, values),
    );
    return this.repo(repoId);
  }

  /** Reset all: the Repo inherits every text generation setting again. */
  resetRepo(repoId: string): void {
    this.repoOrThrow(repoId);
    const values = Object.fromEntries(REPO_FIELDS.map(({ id }) => [id, undefined]));
    this.repoSettings.update(
      repoId,
      REPO_FIELDS.map((one) => one.id),
      (tx) => this.repoSettings.write(tx, repoId, values),
    );
  }

  /** A generator id a choice may name: `default`, or a generator that exists. */
  private generatorOrThrow(id: string): void {
    if (id === DEFAULT_GENERATOR) return;
    if (!this.store.db.select({ id: textGenerators.id }).from(textGenerators).where(eq(textGenerators.id, id)).get())
      throw new ApiError(400, ErrorCode.ValidationFailed, `no text generator ${id}`);
  }

  private repoOrThrow(repoId: string): void {
    const repo = this.store.db.select({ id: repos.id }).from(repos).where(eq(repos.id, repoId)).get();
    if (!repo) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
  }

  async create(input: CreateTextGenerator): Promise<TextGenerator> {
    const id = randomUUID();
    const account = input.account_id === undefined ? null : this.accountOrThrow(input.account_id);
    const key = input.api_key?.trim() ?? '';
    if (key) await this.keychain.set(textGeneratorKey(id), key);
    this.store.write((tx) => {
      tx.insert(textGenerators)
        .values({
          id,
          kind: input.kind,
          label: input.label ?? (account ? `${AGENT_NAME[account.agent]}: ${account.label}` : null),
          baseUrl: input.base_url ?? '',
          accountId: account?.id ?? null,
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
    if (row.kind === GeneratorKind.AgentAccount && (input.base_url !== undefined || input.api_key !== undefined))
      throw new ApiError(400, ErrorCode.ValidationFailed, 'an Agent account generator takes no base URL or API key');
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
      for (const field of ['text_generation.generator_id', 'text_generation.source_control_generator_id'] as const)
        this.repoSettings.resetWhere(tx, field, (value) => value === id);
    });
  }

  /** The models a generator's API serves; with `test`, one tiny request too. Failures are `upstream_failed`. */
  async listModels(input: ListTextGeneratorModels): Promise<TextGeneratorModels> {
    const saved = input.id === undefined ? null : this.row(input.id);
    let target: Target;
    if (input.account_id !== undefined) {
      this.accountOrThrow(input.account_id);
      target = { kind: GeneratorKind.AgentAccount, baseUrl: '', accountId: input.account_id, apiKey: '' };
    } else if (input.kind !== undefined && input.base_url !== undefined) {
      // The saved key goes only to the endpoint it was saved for.
      const apiKey = input.api_key?.trim() || (saved?.baseUrl === input.base_url ? await this.savedKey(saved) : '');
      target = { kind: input.kind, baseUrl: input.base_url, accountId: null, apiKey };
    } else if (saved) {
      target = {
        kind: saved.kind,
        baseUrl: saved.baseUrl,
        accountId: saved.accountId,
        apiKey: await this.savedKey(saved),
      };
    } else {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'an id, an account_id, or a kind and a base_url');
    }
    const unsaved = input.kind !== undefined || input.account_id !== undefined;
    const label = textGeneratorName({
      label: unsaved ? null : (saved?.label ?? null),
      kind: target.kind,
      base_url: target.baseUrl,
    });
    const driver = TEXT_GENERATOR_DRIVERS[target.kind];
    const config = createHash('sha256')
      .update(JSON.stringify([target.kind, target.baseUrl, target.accountId, target.apiKey, label]))
      .digest('hex');
    // Unsaved settings, or a test, reach the API rather than trust the kept list.
    const fresh = unsaved || input.test === true || input.refresh === true;
    const kept = saved ? this.models.get(saved.id) : undefined;
    try {
      return await this.connected(target, label, async (connection) => {
        const models = !fresh && kept?.config === config ? kept.models : await driver.listModels(connection);
        if (saved && !unsaved) this.models.set(saved.id, { config, models });
        if (input.test !== true) return { models };
        // Some APIs list models without checking the key: only an answer proves the key, endpoint and model.
        const model =
          input.model ??
          (unsaved ? null : saved?.model) ??
          (models.find((one) => /haiku|mini|flash|nano/i.test(one.id)) ?? models[0])?.id;
        if (model === undefined) throw new TextGeneratorFailed(`${label} lists no models to test with.`);
        await driver.generate(connection, model, 'Reply with OK.');
        if (saved) this.failures.delete(saved.id);
        return { models, tested_model: model };
      });
    } catch (error) {
      if (error instanceof TextGeneratorFailed) throw new ApiError(502, ErrorCode.UpstreamFailed, error.message);
      throw error;
    }
  }

  /**
   * Runs `use` with where the generator is reached. An Agent account's is the Console relay, with a key of its own
   * that is refused again once `use` ends.
   */
  private async connected<T>(
    target: Target,
    label: string,
    use: (connection: TextGeneratorConnection) => Promise<T>,
  ): Promise<T> {
    if (target.kind !== GeneratorKind.AgentAccount)
      return use({ baseUrl: target.baseUrl, apiKey: target.apiKey, label });
    const account = target.accountId === null ? null : this.accounts.find(target.accountId);
    if (account === null) throw new TextGeneratorFailed(`${label}: its Agent account was removed.`);
    const holder = `text-generator:${randomUUID()}`;
    const access = this.relay.generatorAccess(holder, account);
    if (access === null)
      throw new TextGeneratorFailed(
        `The Console relay can't carry ${account.label} now. Check it on the Accounts page.`,
      );
    try {
      return await use({ baseUrl: access.baseUrl, apiKey: access.key, label });
    } finally {
      this.relay.end(holder);
    }
  }

  private accountOrThrow(id: string) {
    const account = this.accounts.find(id);
    if (account === null) throw new ApiError(400, ErrorCode.ValidationFailed, `no Agent account ${id}`);
    return account;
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

  /**
   * Prompt suggestions: the next message the operator is likely to send after a turn, from the conversation, written by
   * the generator that writes the Repo's Session titles. Null with Default chosen, when it fails, or when it sees none.
   */
  async promptSuggestion(messages: readonly TitleMessage[], repoId: string | null): Promise<string | null> {
    const chosen = this.chosen(repoId, 'title');
    if (chosen === null) return null;
    const outcome = await this.attempt(chosen, promptSuggestionPrompt(messages), suggestionReply);
    // A missed suggestion is only logged: the generator's row in Settings keeps the failures of what it writes.
    if (!outcome.ok) {
      this.logger.warn(`prompt suggestion skipped: ${outcome.why}`);
      return null;
    }
    return promptSuggestionText(maskSecrets(outcome.value.suggestion));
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

  /**
   * Dictated text tidied by the generator that writes titles: punctuation, fillers and spoken corrections. One try;
   * refused with Default chosen. An empty reply keeps the transcript as it was.
   */
  async cleanTranscript(input: { transcript: string; before: string; after: string }): Promise<string> {
    const chosen = this.chosen(null, 'title');
    if (chosen === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'Clean up transcript needs a text generator. Choose one in Settings › Text generation.',
      );
    }
    const prompt = transcriptCleanupPrompt({ ...input, instructions: this.setting().transcript_instructions });
    const outcome = await this.attempt(chosen, prompt, transcriptReply);
    if (!outcome.ok) {
      this.failed(chosen, 'Transcript cleanup', outcome.why);
      throw new ApiError(502, ErrorCode.UpstreamFailed, cutFailure(outcome.why));
    }
    const text = maskSecrets(outcome.value.transcription).trim();
    return text === '' ? input.transcript : text;
  }

  /**
   * A pull request's Review guide, by the generator that writes pull requests for the Repo: one try. Every changed file
   * ends up in exactly one stop; a file the reply left out joins the last. Refused with Default chosen.
   */
  async reviewGuide(repoId: string, input: ReviewGuideInput): Promise<ReviewGuideStop[]> {
    const chosen = this.chosen(repoId);
    if (chosen === null) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'A Review guide needs a text generator. Choose one in Settings › Text generation.',
      );
    }
    const outcome = await this.attempt(chosen, reviewGuidePrompt(input), reviewGuideReply);
    if (!outcome.ok) {
      this.failed(chosen, 'Review guide', outcome.why);
      throw new ApiError(502, ErrorCode.UpstreamFailed, cutFailure(outcome.why));
    }
    return placeEveryFile(outcome.value.stops.slice(0, REVIEW_GUIDE_STOPS), input.files);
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
      const model = chosen.model;
      const target = {
        kind: chosen.kind,
        baseUrl: chosen.baseUrl,
        accountId: chosen.accountId,
        apiKey: await this.savedKey(chosen),
      };
      const text = await this.connected(target, label, (connection) =>
        TEXT_GENERATOR_DRIVERS[chosen.kind].generate(connection, model, prompt, timeoutMs),
      );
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
    return applyRepoOverrides(SETTING, this.setting(), this.repoSettings.overrides(repoId));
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
      account_id: row.accountId,
      model: row.model,
      enabled: row.enabled,
      has_key: row.hasKey,
      last_error: this.failures.get(row.id) ?? null,
    };
  }
}

/**
 * The reply's stops, masked, with each changed file in exactly one of them: a path the pull request does not change is
 * dropped, a second mention too, and a file no stop owns joins the last.
 */
function placeEveryFile(stops: z.infer<typeof reviewGuideReply>['stops'], files: readonly string[]): ReviewGuideStop[] {
  const changed = new Set(files);
  const placed = new Set<string>();
  const out = stops.map((stop) => ({
    title: maskSecrets(stop.title).trim(),
    summary: maskSecrets(stop.summary).trim(),
    attention: stop.attention && { kind: stop.attention.kind, note: maskSecrets(stop.attention.note).trim() },
    files: stop.files.flatMap((file) => {
      if (!changed.has(file.path) || placed.has(file.path)) return [];
      placed.add(file.path);
      return [{ path: file.path, note: maskSecrets(file.note).trim() }];
    }),
    questions: stop.questions
      .map((question) => maskSecrets(question).trim())
      .filter(Boolean)
      .slice(0, REVIEW_GUIDE_QUESTIONS),
  }));
  const last = out.at(-1);
  if (last) for (const file of files) if (!placed.has(file)) last.files.push({ path: file, note: '' });
  return out;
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

/** The Repo settings that make up a Repo's text generation override, by the field of `PUT /text-generation/repos`. */
const REPO_FIELDS = [
  { id: 'text_generation.generator_id', field: 'generator_id' },
  { id: 'text_generation.source_control_generator_id', field: 'source_control_generator_id' },
  { id: 'text_generation.style', field: 'style' },
  { id: 'text_generation.custom_instructions', field: 'custom_instructions' },
  { id: 'text_generation.title_instructions', field: 'title_instructions' },
] as const satisfies readonly { id: RepoSettingId; field: keyof PutRepoTextGeneration }[];

function repoView(repoId: string, own: Partial<Record<RepoSettingId, unknown>>): RepoTextGeneration {
  const field = <T>(id: RepoSettingId) => (own[id] as T | undefined) ?? null;
  return {
    repo_id: repoId,
    generator_id: field('text_generation.generator_id'),
    source_control_generator_id: field('text_generation.source_control_generator_id'),
    style: field('text_generation.style'),
    custom_instructions: field('text_generation.custom_instructions'),
    title_instructions: field('text_generation.title_instructions'),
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
