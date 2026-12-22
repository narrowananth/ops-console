import { z } from 'zod';

/** The WHATWG `URL` both Node and the browser have; this package compiles with neither's types. */
declare const URL: new (
  input: string,
) => { protocol: string; username: string; password: string; search: string; hash: string; host: string };

/**
 * The protocol a text generator speaks. OpenAI, OpenRouter and Custom are presets of `openai_compatible`;
 * `agent_account` writes with a signed-in Agent account's own sign-in, through the Console relay.
 */
export enum TextGeneratorKind {
  OpenAiCompatible = 'openai_compatible',
  Anthropic = 'anthropic',
  AgentAccount = 'agent_account',
}

/** How a text generator words commit messages and pull requests. */
export enum WritingStyle {
  RepoConventions = 'repo_conventions',
  ConventionalCommits = 'conventional_commits',
  Custom = 'custom',
}

/**
 * A preset in the Add generator form; `base_url` is empty for Custom, whose URL the operator types, and for Agent
 * account, which takes an account instead.
 */
export type TextGeneratorPreset = {
  id: 'openai' | 'openrouter' | 'anthropic' | 'custom' | 'agent_account';
  label: string;
  kind: TextGeneratorKind;
  base_url: string;
};

export const TEXT_GENERATOR_PRESETS: readonly TextGeneratorPreset[] = [
  { id: 'openai', label: 'OpenAI', kind: TextGeneratorKind.OpenAiCompatible, base_url: 'https://api.openai.com/v1' },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: TextGeneratorKind.OpenAiCompatible,
    base_url: 'https://openrouter.ai/api/v1',
  },
  { id: 'anthropic', label: 'Anthropic', kind: TextGeneratorKind.Anthropic, base_url: 'https://api.anthropic.com/v1' },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', kind: TextGeneratorKind.OpenAiCompatible, base_url: '' },
  { id: 'agent_account', label: 'Agent account', kind: TextGeneratorKind.AgentAccount, base_url: '' },
];

/** An `http` or `https` URL with no user name, password, query or fragment, at most 2048 characters. */
export const textGeneratorBaseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !value.endsWith('?') &&
        !value.endsWith('#')
      );
    } catch {
      return false;
    }
  }, 'an http or https URL with no user name, password, query or fragment');

/** A generator choice that names Default: the console's own text, with no model call. */
export const DEFAULT_GENERATOR = 'default';

const instructionsSchema = z.string().max(20_000);

/**
 * The `text_generation` setting: the generator for Session titles and every other task (null for Default), the one for
 * commits, branches and pull requests (null for the same, `default` for Default), the writing style, and the Session
 * title instructions.
 */
export const textGenerationSettingSchema = z.object({
  generator_id: z.string().min(1).nullable(),
  source_control_generator_id: z.string().min(1).nullable().default(null),
  style: z.enum(WritingStyle),
  custom_instructions: instructionsSchema,
  title_instructions: instructionsSchema.default(''),
  /** How Clean up transcript tidies dictated text; empty for the built-in rules. */
  transcript_instructions: instructionsSchema.default(''),
});

export type TextGenerationSetting = z.infer<typeof textGenerationSettingSchema>;

/**
 * A Repo's own text generation settings. A null field inherits the console's; a generator field holds a generator id
 * or `default`.
 */
export const repoTextGenerationSchema = z.object({
  repo_id: z.string(),
  generator_id: z.string().min(1).nullable(),
  source_control_generator_id: z.string().min(1).nullable(),
  style: z.enum(WritingStyle).nullable(),
  custom_instructions: instructionsSchema.nullable(),
  title_instructions: instructionsSchema.nullable(),
});

export type RepoTextGeneration = z.infer<typeof repoTextGenerationSchema>;

/** `PUT /text-generation/repos/:repo_id`: the Repo's whole override; a field left out or null inherits. */
export const putRepoTextGenerationSchema = z.strictObject({
  generator_id: z.string().trim().min(1).nullable().optional(),
  source_control_generator_id: z.string().trim().min(1).nullable().optional(),
  style: z.enum(WritingStyle).nullable().optional(),
  custom_instructions: instructionsSchema.nullable().optional(),
  title_instructions: instructionsSchema.nullable().optional(),
});

export type PutRepoTextGeneration = z.infer<typeof putRepoTextGenerationSchema>;

/** `POST /sessions/:id/title/regenerate`: whether the title changed, and the title the Session has now. */
export const regeneratedTitleSchema = z.object({
  outcome: z.enum(['renamed', 'unchanged']),
  title: z.string(),
});

export type RegeneratedTitle = z.infer<typeof regeneratedTitleSchema>;

export const textGeneratorSchema = z.object({
  id: z.string(),
  kind: z.enum(TextGeneratorKind),
  /** Null when none; the UI names it by preset or host. */
  label: z.string().nullable(),
  /** Empty for an Agent account generator. */
  base_url: z.string(),
  /** The Agent account an `agent_account` generator writes with; null for the others. */
  account_id: z.string().nullable().default(null),
  /** The model it writes with; null until picked. */
  model: z.string().nullable(),
  enabled: z.boolean(),
  /** Whether the Keychain holds its API key. The key itself never leaves the daemon. */
  has_key: z.boolean(),
  /** Why its last generation failed, until the next success. */
  last_error: z.string().nullable(),
});

export type TextGenerator = z.infer<typeof textGeneratorSchema>;

export const textGenerationSchema = textGenerationSettingSchema.extend({
  generators: z.array(textGeneratorSchema),
  /** The Repos with settings of their own. */
  repos: z.array(repoTextGenerationSchema),
});

export type TextGeneration = z.infer<typeof textGenerationSchema>;

const labelSchema = z.string().trim().min(1).max(200);
const modelSchema = z.string().trim().min(1).max(500);
const apiKeySchema = z.string().trim().max(10_000);

/** An API generator takes a base URL; an Agent account generator takes the account instead, and no key. */
export const createTextGeneratorSchema = z
  .strictObject({
    kind: z.enum(TextGeneratorKind),
    label: labelSchema.optional(),
    base_url: textGeneratorBaseUrlSchema.optional(),
    account_id: z.string().min(1).optional(),
    api_key: apiKeySchema.optional(),
    model: modelSchema.optional(),
    enabled: z.boolean().default(true),
  })
  .refine(
    (body) =>
      body.kind === TextGeneratorKind.AgentAccount
        ? body.account_id !== undefined && body.base_url === undefined && body.api_key === undefined
        : body.base_url !== undefined && body.account_id === undefined,
    { message: 'a base_url for an API generator, or an account_id alone for an Agent account' },
  );

export type CreateTextGenerator = z.infer<typeof createTextGeneratorSchema>;

/** `api_key` empty deletes the saved key; `label` and `model` null clear them. */
export const updateTextGeneratorSchema = z.strictObject({
  label: labelSchema.nullable().optional(),
  base_url: textGeneratorBaseUrlSchema.optional(),
  api_key: apiKeySchema.optional(),
  model: modelSchema.nullable().optional(),
  enabled: z.boolean().optional(),
});

export type UpdateTextGenerator = z.infer<typeof updateTextGeneratorSchema>;

/**
 * `POST /text-generation/models`. With `id` alone, the saved generator; with `kind` and `base_url`, those unsaved
 * values, using the saved key of `id` only when `base_url` is the one saved; with `account_id`, an Agent account not
 * saved as a generator yet.
 */
export const listTextGeneratorModelsSchema = z
  .strictObject({
    id: z.string().min(1).optional(),
    kind: z.enum(TextGeneratorKind).optional(),
    base_url: textGeneratorBaseUrlSchema.optional(),
    account_id: z.string().min(1).optional(),
    api_key: apiKeySchema.optional(),
    /** Skip the kept list and ask the API again. */
    refresh: z.boolean().optional(),
    /** Also have a model answer a tiny prompt, which proves the key, endpoint and model. */
    test: z.boolean().optional(),
    /** With `test`, the model to try; the generator's own, or a cheap listed one, when omitted. */
    model: modelSchema.optional(),
  })
  .refine(
    (body) =>
      body.id !== undefined ||
      body.account_id !== undefined ||
      (body.kind !== undefined && body.base_url !== undefined),
    { message: 'an id, an account_id, or a kind and a base_url' },
  )
  .refine((body) => body.account_id === undefined || (body.kind === undefined && body.api_key === undefined), {
    message: 'an account_id takes no kind, base_url or api_key',
  })
  .refine((body) => (body.kind === undefined) === (body.base_url === undefined), {
    message: 'kind and base_url go together',
  });

export type ListTextGeneratorModels = z.infer<typeof listTextGeneratorModelsSchema>;

export const textGeneratorModelSchema = z.object({ id: z.string(), name: z.string() });

export type TextGeneratorModel = z.infer<typeof textGeneratorModelSchema>;

export const textGeneratorModelsSchema = z.object({
  models: z.array(textGeneratorModelSchema),
  /** The model that answered, when `test` was set. */
  tested_model: z.string().optional(),
});

export type TextGeneratorModels = z.infer<typeof textGeneratorModelsSchema>;

/** The generator's name for the operator: its label, the preset its URL matches, else the host it reaches. */
export function textGeneratorName(generator: Pick<TextGenerator, 'label' | 'kind' | 'base_url'>): string {
  if (generator.label) return generator.label;
  if (generator.kind === TextGeneratorKind.AgentAccount) return 'Agent account';
  const preset = TEXT_GENERATOR_PRESETS.find(
    (one) => one.base_url !== '' && one.base_url === generator.base_url && one.kind === generator.kind,
  );
  if (preset) return preset.label;
  try {
    return new URL(generator.base_url).host;
  } catch {
    return generator.base_url;
  }
}

/** The one call a Review guide stop asks the maintainer to make. */
export enum ReviewGuideAttention {
  Tradeoff = 'tradeoff',
  /** A compatibility or API promise. */
  Contract = 'contract',
  /** A product or scope call. */
  Product = 'product',
  /** A risk accepted. */
  Risk = 'risk',
  Accessibility = 'accessibility',
}

export const reviewGuideStopSchema = z.object({
  /** What the stop accomplishes, not a file name. */
  title: z.string(),
  /** Before and after, and why it matters for the next stops. */
  summary: z.string(),
  attention: z.object({ kind: z.enum(ReviewGuideAttention), note: z.string() }).nullable(),
  /** Each changed file sits in exactly one stop. */
  files: z.array(z.object({ path: z.string(), note: z.string() })),
  /** At most two questions about intent. */
  questions: z.array(z.string()),
});

export type ReviewGuideStop = z.infer<typeof reviewGuideStopSchema>;

/**
 * A pull request's Review guide: numbered stops through its diff, written by the text generator that writes pull
 * requests. `stale` once the pull request's head moved past `head_sha`.
 */
export const reviewGuideSchema = z.object({
  head_sha: z.string(),
  generated_at: z.string(),
  stale: z.boolean(),
  stops: z.array(reviewGuideStopSchema),
});

export type ReviewGuide = z.infer<typeof reviewGuideSchema>;

/**
 * `POST /text-generation/transcript-cleanup`: dictated text to tidy. `before` and `after` are the draft around it, read
 * only to settle terms and references; they never come back.
 */
export const cleanTranscriptSchema = z.strictObject({
  transcript: z.string().min(1).max(20_000),
  before: z.string().max(20_000).default(''),
  after: z.string().max(20_000).default(''),
});

export type CleanTranscript = z.input<typeof cleanTranscriptSchema>;

export const cleanedTranscriptSchema = z.object({ text: z.string() });

export type CleanedTranscript = z.infer<typeof cleanedTranscriptSchema>;
