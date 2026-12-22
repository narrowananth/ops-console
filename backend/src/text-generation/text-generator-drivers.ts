import { TextGeneratorKind, type TextGeneratorModel } from '@ops-console/shared';
import { z } from 'zod';

/** Where a text generator is reached, with its key already read from the Keychain. */
export type TextGeneratorConnection = {
  baseUrl: string;
  /** Empty when none is saved: an Ollama or LM Studio server needs none. */
  apiKey: string;
  /** Names the generator in errors. */
  label: string;
};

/** Why a model API call failed, worded for the operator who set the generator up. */
export class TextGeneratorFailed extends Error {}

export interface TextGeneratorDriver {
  /** `timeoutMs` shortens the 2-minute limit, for a caller with less time left. */
  generate(connection: TextGeneratorConnection, model: string, prompt: string, timeoutMs?: number): Promise<string>;
  listModels(connection: TextGeneratorConnection): Promise<TextGeneratorModel[]>;
}

const GENERATE_TIMEOUT_MS = 120_000;
const LIST_MODELS_TIMEOUT_MS = 25_000;
const MAX_MODEL_PAGES = 10;
const MAX_ERROR_DETAIL_LENGTH = 300;
const ANTHROPIC_VERSION = '2023-06-01';

const apiErrorSchema = z.object({ error: z.object({ message: z.string() }) });

function describeStatus(label: string, status: number, message: string | undefined): string {
  const reason =
    status === 401 || status === 403
      ? 'rejected the API key'
      : status === 404
        ? "couldn't find that model or endpoint"
        : status === 429
          ? 'is rate-limiting requests'
          : `returned HTTP ${status}`;
  const trimmed = message?.trim();
  // Half an emoji would leave a lone surrogate.
  const end =
    (trimmed?.codePointAt(MAX_ERROR_DETAIL_LENGTH - 1) ?? 0) > 0xffff
      ? MAX_ERROR_DETAIL_LENGTH - 1
      : MAX_ERROR_DETAIL_LENGTH;
  const detail = trimmed?.slice(0, end);
  return `${label} ${reason}${detail ? `: ${detail}` : '.'}`;
}

function endpoint(connection: TextGeneratorConnection, path: string, params: Record<string, string> = {}): string {
  const url = new URL(connection.baseUrl);
  url.search = '';
  url.hash = '';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${path}`;
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

/** Sends a request and parses a 2xx JSON body with `schema`; anything else becomes a readable error. */
async function sendJson<T>(
  label: string,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  schema: z.ZodType<T>,
): Promise<T> {
  let response: Response;
  try {
    // A redirect could carry the key to another origin.
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new TextGeneratorFailed(`${label} took too long to respond.`);
    }
    throw new TextGeneratorFailed(`Couldn't reach ${label}. Check the base URL and your connection.`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new TextGeneratorFailed(`${label} took too long to respond.`);
    }
    body = undefined;
  }
  if (response.status < 200 || response.status >= 300) {
    const parsed = apiErrorSchema.safeParse(body);
    throw new TextGeneratorFailed(
      describeStatus(label, response.status, parsed.success ? parsed.data.error.message : undefined),
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new TextGeneratorFailed(`${label} returned a reply the console couldn't read.`);
  return parsed.data;
}

const sortModels = (models: Iterable<TextGeneratorModel>) =>
  [...models].sort((left, right) => left.id.localeCompare(right.id));

function readModel(entry: { id: string; name?: string | undefined }): TextGeneratorModel | null {
  const id = entry.id.trim();
  return id ? { id, name: entry.name?.trim() || id } : null;
}

const chatCompletionSchema = z.object({
  choices: z.array(
    z.object({
      finish_reason: z.string().nullish(),
      message: z.object({ content: z.string().nullish() }),
    }),
  ),
});

const openAiModelListSchema = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string().optional() })),
});

const openAiCompatible: TextGeneratorDriver = {
  async generate(connection, model, prompt, timeoutMs = GENERATE_TIMEOUT_MS) {
    const { label } = connection;
    const completion = await sendJson(
      label,
      endpoint(connection, '/chat/completions'),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(connection) },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
      },
      timeoutMs,
      chatCompletionSchema,
    );
    const choice = completion.choices[0];
    if (choice?.finish_reason === 'length') throw new TextGeneratorFailed(`${label} reached its output limit.`);
    const text = choice?.message.content?.trim();
    if (!text) throw new TextGeneratorFailed(`${label} returned no text.`);
    return text;
  },
  async listModels(connection) {
    const list = await sendJson(
      connection.label,
      endpoint(connection, '/models'),
      { headers: bearer(connection) },
      LIST_MODELS_TIMEOUT_MS,
      openAiModelListSchema,
    );
    return sortModels(list.data.flatMap((entry) => readModel(entry) ?? []));
  },
};

function bearer(connection: TextGeneratorConnection): Record<string, string> {
  return connection.apiKey ? { authorization: `Bearer ${connection.apiKey}` } : {};
}

const anthropicMessageSchema = z.object({
  stop_reason: z.string().nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

const anthropicModelPageSchema = z.object({
  data: z.array(z.object({ id: z.string(), display_name: z.string().optional() })),
  has_more: z.boolean().optional(),
  last_id: z.string().nullish(),
});

const anthropicHeaders = (connection: TextGeneratorConnection) => ({
  'x-api-key': connection.apiKey,
  'anthropic-version': ANTHROPIC_VERSION,
});

const anthropic: TextGeneratorDriver = {
  async generate(connection, model, prompt, timeoutMs = GENERATE_TIMEOUT_MS) {
    const { label } = connection;
    const message = await sendJson(
      label,
      endpoint(connection, '/messages'),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...anthropicHeaders(connection) },
        body: JSON.stringify({ model, max_tokens: 8192, messages: [{ role: 'user', content: prompt }] }),
      },
      timeoutMs,
      anthropicMessageSchema,
    );
    if (message.stop_reason === 'max_tokens') throw new TextGeneratorFailed(`${label} reached its output limit.`);
    const text = message.content
      .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
      .join('')
      .trim();
    if (!text) throw new TextGeneratorFailed(`${label} returned no text.`);
    return text;
  },
  async listModels(connection) {
    const deadline = Date.now() + LIST_MODELS_TIMEOUT_MS;
    const models = new Map<string, TextGeneratorModel>();
    let after: string | undefined;
    for (let page = 0; page < MAX_MODEL_PAGES; page++) {
      const left = deadline - Date.now();
      if (left <= 0) throw new TextGeneratorFailed(`${connection.label} took too long to respond.`);
      const result = await sendJson(
        connection.label,
        endpoint(connection, '/models', { limit: '1000', ...(after ? { after_id: after } : {}) }),
        { headers: anthropicHeaders(connection) },
        left,
        anthropicModelPageSchema,
      );
      for (const entry of result.data) {
        const model = readModel({ id: entry.id, name: entry.display_name });
        if (model) models.set(model.id, model);
      }
      if (!result.has_more || !result.last_id || result.last_id === after) break;
      after = result.last_id;
    }
    return sortModels(models.values());
  },
};

export const TEXT_GENERATOR_DRIVERS: Readonly<Record<TextGeneratorKind, TextGeneratorDriver>> = {
  [TextGeneratorKind.OpenAiCompatible]: openAiCompatible,
  [TextGeneratorKind.Anthropic]: anthropic,
  // The Console relay takes Messages requests for every agent it carries.
  [TextGeneratorKind.AgentAccount]: anthropic,
};
