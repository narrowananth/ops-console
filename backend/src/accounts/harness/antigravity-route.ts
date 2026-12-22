// Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff): Copyright (c) 2025 Luis Pater; 2025.9-present
// Router-For.ME. internal/runtime/executor/antigravity_executor*.go (the endpoint, envelope and headers of a chat),
// sdk/auth/antigravity_models.go (the model list) and internal/translator/common/antigravity_tools.go (tool names).

import { randomUUID } from 'node:crypto';
import { Agent, type AgentModel, Model } from '@ops-console/shared';
import { USER_AGENT } from '../sign-in/antigravity';
import type { ProviderTokens, SignInEndpoints } from '../sign-in/provider-sign-in';
import { isRecord, type Json, rec, str } from './anthropic';
import {
  CloudCodeError,
  CloudCodeRoute,
  cloudCodeCall,
  effortsOf,
  projectIdOf,
  sessionOf,
  titleOf,
} from './cloud-code';
import type { GoogleModel, ToolNaming } from './google-content';

/** Cloud Code's daily endpoint, where Antigravity and CLIProxy send its chat; the sign-in's `cloudCodeUrl` replaces it. */
const CLOUD_CODE_URL = 'https://daily-cloudcode-pa.googleapis.com';
/** What the console puts before an Antigravity model id, so the id names its agent alone. */
const PREFIX = 'antigravity-';

/** The models' thinking levels and ceilings, from CLIProxy's model list for Antigravity. */
const MODELS: Record<string, GoogleModel> = {
  'claude-opus-4-6-thinking': { levels: [], maxBudget: 64_000, maxOutput: 64_000 },
  'claude-sonnet-4-6': { levels: [], maxBudget: 64_000, maxOutput: 64_000 },
  'claude-opus-5-5-high': { levels: ['low', 'medium', 'high'], maxBudget: 64_000, maxOutput: 128_000 },
  'claude-sonnet-5-5-high': { levels: ['low', 'medium', 'high'], maxBudget: 64_000, maxOutput: 128_000 },
  'gemini-4-argon-high': { levels: ['low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-4-carbon-high': { levels: ['low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-4-hydrogen-xhigh': { levels: ['low', 'medium', 'high', 'xhigh'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-4-neon-xhigh': { levels: ['low', 'medium', 'high', 'xhigh'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-3.8-flash-high': { levels: ['low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-3.8-flash-tiered': { levels: ['low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-3-flash': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3.1-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_535 },
  'gemini-3.5-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_535 },
  'gpt-oss-120b-medium': { levels: [], maxBudget: 0, maxOutput: 32_768 },
};
/** A model the list does not name gets no thinking setting: Antigravity's default for it. */
const OTHER_MODEL: GoogleModel = { levels: [], maxBudget: 0, maxOutput: 65_536 };
/** Image models answer no chat. */
const NOT_CHAT = /image/i;

/**
 * Antigravity's agent has its own `read_file`, `write_file` and `execute_code`; a client tool of one of those names
 * makes Google fail the request, so it goes as `external_<name>` and comes back under its own name.
 */
const INTRINSIC = new Set(['read_file', 'write_file', 'execute_code']);
const EXTERNAL = 'external_';
const intrinsic = (name: string): boolean => INTRINSIC.has(name.replace(/^(external_)+/, ''));
const NAMING: ToolNaming = {
  out: (name) => (intrinsic(name) ? `${EXTERNAL}${name}` : name),
  back: (name) =>
    name.startsWith(EXTERNAL) && intrinsic(name.slice(EXTERNAL.length)) ? name.slice(EXTERNAL.length) : name,
};

/** The id Cloud Code takes for a console id: `antigravity-gemini-3-flash` is `gemini-3-flash`. */
const upstream = (model: string): string => (model.startsWith(PREFIX) ? model.slice(PREFIX.length) : model);

/** Antigravity's own headers: its User-Agent and the account's token. */
function headers(tokens: ProviderTokens): Record<string, string> {
  return {
    authorization: `Bearer ${tokens.access_token}`,
    'content-type': 'application/json',
    'user-agent': USER_AGENT,
  };
}

/** Whether the model list marks a model as one this account cannot use, as CLIProxy reads its catalog. */
function unavailable(entry: Json): boolean {
  for (const key of ['disabled', 'isInternal', 'internal', 'internalOnly']) {
    if (entry[key] !== undefined && entry[key] !== null && entry[key] !== false) return true;
  }
  for (const key of ['authorized', 'available', 'enabled', 'isEnabled', 'public', 'isPublic']) {
    if (entry[key] !== undefined && entry[key] !== null && entry[key] !== true) return true;
  }
  const visibility = str(entry.visibility).trim().toUpperCase();
  return visibility !== '' && visibility !== 'PUBLIC' && visibility !== 'AUTHORIZED';
}

/**
 * Antigravity through Cloud Code with the account's Google sign-in and the project it signed in with, as CLIProxy's
 * Antigravity executor sends a chat: `POST {daily Cloud Code}/v1internal:streamGenerateContent?alt=sse` with the
 * Antigravity client's User-Agent and `{ project, requestId, request, model, userAgent, requestType }`. The models are
 * those `fetchAvailableModels` names for the project, each id with `antigravity-` before it in the console.
 */
export function antigravityRoute(endpoints: SignInEndpoints | undefined): CloudCodeRoute {
  const configured = endpoints?.cloudCodeUrl;
  const base = typeof configured === 'string' ? configured : CLOUD_CODE_URL;
  const project = async (tokens: ProviderTokens, signal: AbortSignal): Promise<string> => {
    const named = tokens.extra.project_id;
    if (named) return named;
    // A sign-in that kept no project: Cloud Code names it again, as the sign-in found it.
    const load = await cloudCodeCall(
      base,
      'loadCodeAssist',
      headers(tokens),
      { metadata: { ideType: 'ANTIGRAVITY' }, mode: 'FULL_ELIGIBILITY_CHECK' },
      signal,
      'Antigravity plan lookup',
    );
    const found = projectIdOf(load.cloudaicompanionProject);
    if (found) return found;
    const message = 'Antigravity named no project for this account; sign in again';
    throw new CloudCodeError(403, new Headers(), JSON.stringify({ error: { message } }), 'Antigravity');
  };
  return new CloudCodeRoute({
    agent: Agent.Antigravity,
    name: 'Antigravity',
    baseUrl: base,
    smallModel: Model.AntigravityFlash3,
    spec: (model) => MODELS[upstream(model)] ?? OTHER_MODEL,
    naming: NAMING,
    headers,
    project,
    envelope: (content, model, projectId, request) => {
      const session = sessionOf(request, 'antigravity');
      return {
        project: projectId,
        requestId: `agent-${randomUUID()}`,
        request: { ...content, ...(session ? { sessionId: session } : {}) },
        model: upstream(model),
        userAgent: 'antigravity',
        requestType: 'agent',
      };
    },
    /**
     * Antigravity's quota, from `fetchAvailableModels`: each model's `quotaInfo` names the share of its 5-hour window
     * left and when it resets. The model with least left stands for the account (t3code reads the CLI's 5h bucket).
     */
    async limits(tokens, signal) {
      const projectId = await project(tokens, signal);
      const listed = await cloudCodeCall(
        base,
        'fetchAvailableModels',
        headers(tokens),
        { project: projectId },
        signal,
        'Antigravity quota',
      );
      let tightest: { left: number; resetsAt: string | null } | null = null;
      for (const raw of Object.values(rec(listed.models))) {
        const quota = rec(rec(raw).quotaInfo);
        const left = typeof quota.remainingFraction === 'number' ? quota.remainingFraction : null;
        if (left === null) continue;
        const reset = Date.parse(str(quota.resetTime));
        const resetsAt = Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString() : null;
        if (tightest === null || left < tightest.left) tightest = { left, resetsAt };
      }
      if (tightest === null) return null;
      const pct = Math.round(Math.min(Math.max(1 - tightest.left, 0), 1) * 1000) / 10;
      return { fiveHour: { pct, resetsAt: tightest.resetsAt }, weekly: null };
    },
    async models(tokens, signal): Promise<AgentModel[]> {
      const projectId = await project(tokens, signal);
      const listed = await cloudCodeCall(
        base,
        'fetchAvailableModels',
        headers(tokens),
        { project: projectId },
        signal,
        'Antigravity model list',
      );
      const models = rec(listed.models);
      return Object.entries(models).flatMap(([id, raw]) => {
        const entry = rec(raw);
        if (id.trim() === '' || NOT_CHAT.test(id) || (isRecord(raw) && unavailable(entry))) return [];
        const consoleId = `${PREFIX}${id}`;
        const named = str(entry.displayName).trim();
        return [
          {
            id: consoleId,
            agent: Agent.Antigravity,
            name: named || titleOf(consoleId).replace(/^Antigravity /, ''),
            efforts: effortsOf(MODELS[id] ?? OTHER_MODEL),
          },
        ];
      });
    },
  });
}
