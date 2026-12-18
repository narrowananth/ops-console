// The Code Assist calls follow Gemini CLI (Apache-2.0, google-gemini/gemini-cli, @google/gemini-cli-core 0.74.0):
// `code_assist/server.js`, `converter.js` and `setup.js`, and the model ids of `config/models.js`.

import { randomUUID } from 'node:crypto';
import { Agent, type AgentModel, agentOf, Model } from '@ops-console/shared';
import type { ProviderTokens, SignInEndpoints } from '../sign-in/provider-sign-in';
import { arr, type Json, rec, str } from './anthropic';
import {
  CloudCodeError,
  CloudCodeRoute,
  cloudCodeCall,
  effortsOf,
  projectIdOf,
  sessionOf,
  titleOf,
} from './cloud-code';
import type { GoogleModel } from './google-content';

/** Gemini CLI's Code Assist endpoint; the Gemini sign-in's `codeAssistUrl` points it at a stand-in in tests. */
const CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com';
/** The Gemini CLI version the requests name. */
const CLI_VERSION = '0.74.0';
/** Gemini CLI's client metadata for Code Assist. */
const METADATA = { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' };
/** Gemini CLI waits this long between looks at an onboarding that has not finished. */
const ONBOARD_POLL_MS = 5_000;
const ONBOARD_POLLS = 24;
/** A found project is kept this long per account. */
const PROJECT_TTL_MS = 60 * 60_000;

/** The models' thinking levels and ceilings, from CLIProxy's Gemini CLI model list. */
const MODELS: Record<string, GoogleModel> = {
  'gemini-2.5-pro': { levels: [], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-2.5-flash': { levels: [], maxBudget: 24_576, maxOutput: 65_536 },
  'gemini-2.5-flash-lite': { levels: [], maxBudget: 24_576, maxOutput: 65_536 },
  'gemini-3-pro-preview': { levels: ['low', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3.1-pro-preview': { levels: ['low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3-flash-preview': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3-flash': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3.5-flash': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3.8-flash': { levels: ['low', 'medium', 'high'], maxBudget: 65_535, maxOutput: 65_536 },
  'gemini-3.1-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
  'gemini-3.5-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'], maxBudget: 32_768, maxOutput: 65_536 },
};
/** A model the list does not name gets no thinking setting: Google's default for it. */
const OTHER_MODEL: GoogleModel = { levels: [], maxBudget: 0, maxOutput: 65_536 };
/** Gemini CLI's Code Assist mapping: Gemini 3.5 Flash is served as `gemini-3-flash` there. */
const CODE_ASSIST_IDS: Record<string, string> = { [Model.Gemini35Flash]: 'gemini-3-flash' };
/** Models that answer no chat. */
const NOT_CHAT = /image|embedding|tts|live/i;

/** The account's Code Assist project and models, as Gemini CLI finds them; each account's project is kept an hour. */
class CodeAssist {
  private readonly projects = new Map<string, { project: string; at: number }>();

  constructor(readonly baseUrl: string) {}

  /** The account's Code Assist project, as Gemini CLI's `setupUser` finds it. */
  async project(tokens: ProviderTokens, signal: AbortSignal): Promise<string> {
    const named = tokens.extra.project_id;
    if (named) return named;
    const key = tokens.account_id ?? tokens.email;
    const kept = this.projects.get(key);
    if (kept && Date.now() - kept.at < PROJECT_TTL_MS) return kept.project;
    const project = await setupUser(this.baseUrl, headers(tokens, null), signal);
    this.projects.set(key, { project, at: Date.now() });
    return project;
  }

  /** The models the account's quota names, as Gemini CLI reads which models a tier allows. */
  async models(tokens: ProviderTokens, signal: AbortSignal): Promise<AgentModel[]> {
    const project = await this.project(tokens, signal);
    const quota = await cloudCodeCall(
      this.baseUrl,
      'retrieveUserQuota',
      headers(tokens, null),
      { project },
      signal,
      'Gemini quota',
    );
    const ids = new Set<string>();
    for (const bucket of arr(quota.buckets)) {
      const id = str(rec(bucket).modelId);
      if (agentOf(id) === Agent.Gemini && !NOT_CHAT.test(id)) ids.add(id);
    }
    return [...ids].map((id) => ({
      id,
      agent: Agent.Gemini,
      name: titleOf(id),
      efforts: effortsOf(MODELS[id] ?? OTHER_MODEL),
    }));
  }
}

/** Gemini CLI's own headers: its User-Agent names the CLI, its version and the model. */
function headers(tokens: ProviderTokens, model: string | null): Record<string, string> {
  return {
    authorization: `Bearer ${tokens.access_token}`,
    'content-type': 'application/json',
    'user-agent': `GeminiCLI/${CLI_VERSION}/${model ?? 'gemini-2.5-pro'} (${process.platform}; ${process.arch}; terminal)`,
  };
}

/** Gemini CLI's `session_id` from Claude Code's session, so a conversation's requests share one. */
function sessionField(request: Json): Json {
  const session = sessionOf(request, 'gemini');
  return session === null ? {} : { session_id: session };
}

/**
 * The account's project, as Gemini CLI's `setupUser`: `loadCodeAssist` names it for an account with a tier; an account
 * with none is onboarded to its default tier and gets the project onboarding makes.
 */
async function setupUser(base: string, sent: Record<string, string>, signal: AbortSignal): Promise<string> {
  const load = await cloudCodeCall(base, 'loadCodeAssist', sent, { metadata: METADATA }, signal, 'Gemini plan lookup');
  if (load.currentTier !== undefined) {
    const project = projectIdOf(load.cloudaicompanionProject);
    if (project) return project;
    throw new CloudCodeError(403, new Headers(), JSON.stringify({ error: { message: noProject(load) } }), 'Gemini');
  }
  const tier = arr(load.allowedTiers)
    .map(rec)
    .find((one) => one.isDefault === true);
  const tierId = str(tier?.id) || 'legacy-tier';
  let operation = await cloudCodeCall(
    base,
    'onboardUser',
    sent,
    { tierId, metadata: METADATA },
    signal,
    'Gemini project set-up',
  );
  const name = str(operation.name);
  for (let poll = 0; operation.done !== true && name !== ''; poll++) {
    if (poll >= ONBOARD_POLLS) throw new Error('Gemini project set-up did not finish');
    await new Promise((resolve) => setTimeout(resolve, ONBOARD_POLL_MS));
    const response = await fetch(`${base.replace(/\/+$/, '')}/v1internal/${name}`, { headers: sent, signal });
    const text = await response.text();
    if (!response.ok) throw new CloudCodeError(response.status, response.headers, text, 'Gemini project set-up');
    operation = rec(JSON.parse(text));
  }
  const project = projectIdOf(rec(operation.response).cloudaicompanionProject);
  if (project) return project;
  throw new CloudCodeError(403, new Headers(), JSON.stringify({ error: { message: noProject(load) } }), 'Gemini');
}

/** Why Code Assist names no project: the reasons its ineligible tiers give, or that the account needs one of its own. */
function noProject(load: Json): string {
  const reasons = arr(load.ineligibleTiers)
    .map((one) => str(rec(one).reasonMessage))
    .filter(Boolean);
  return reasons.length > 0
    ? reasons.join(', ')
    : 'this Google account needs a Google Cloud project of its own for Gemini Code Assist';
}

/**
 * Google Gemini through Gemini CLI's Code Assist API with the account's Google sign-in: the account's project from
 * `loadCodeAssist` (a new account onboarded to its default tier, as Gemini CLI does), then `streamGenerateContent` with
 * `{ model, project, user_prompt_id, request }`. The models are those the account's quota names (`retrieveUserQuota`).
 * The sign-in's `codeAssistUrl` endpoint replaces Code Assist's.
 */
export function geminiRoute(endpoints: SignInEndpoints | undefined): CloudCodeRoute {
  const base = endpoints?.codeAssistUrl;
  const assist = new CodeAssist(typeof base === 'string' ? base : CODE_ASSIST_URL);
  return new CloudCodeRoute({
    agent: Agent.Gemini,
    name: 'Gemini',
    baseUrl: assist.baseUrl,
    smallModel: Model.Gemini31FlashLite,
    spec: (model) => MODELS[model] ?? OTHER_MODEL,
    headers,
    project: (tokens, signal) => assist.project(tokens, signal),
    envelope: (content, model, project, request) => ({
      model: CODE_ASSIST_IDS[model] ?? model,
      project,
      user_prompt_id: randomUUID(),
      request: { ...content, ...sessionField(request) },
    }),
    models: (tokens, signal) => assist.models(tokens, signal),
  });
}
