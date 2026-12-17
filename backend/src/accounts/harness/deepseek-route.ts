import { AGENT_MODELS, Agent, Effort, Model } from '@ops-console/shared';
import type { SignInEndpoints } from '../sign-in/provider-sign-in';
import { num } from './anthropic';
import { OpenAiChatRoute } from './openai-chat-route';

/** DeepSeek's API; the DeepSeek sign-in's `baseUrl` points both at a stand-in in tests. */
const BASE_URL = 'https://api.deepseek.com';

/** The most output tokens each DeepSeek model takes; Claude Code asks for more than DeepSeek Chat allows. */
const MAX_TOKENS: Record<string, number> = {
  [Model.DeepSeekChat]: 8192,
  [Model.DeepSeekReasoner]: 65_536,
};
const MAX_TOKENS_OTHER = 8192;

/** `deepseek-v4-pro` as `DeepSeek V4 Pro`: an id the console's list does not name. */
const nameOf = (id: string): string =>
  AGENT_MODELS.find((one) => one.id === id)?.name ??
  id
    .split('-')
    .filter(Boolean)
    .map((word) => (/^deepseek$/i.test(word) ? 'DeepSeek' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');

/**
 * DeepSeek through its OpenAI-compatible API with the account's API key. It reads text only; DeepSeek Reasoner always
 * reasons and DeepSeek Chat never does, so the run's effort sets nothing here, and the reasoner gets its earlier
 * reasoning back within a turn of tool calls, as DeepSeek's thinking mode asks.
 */
export function deepSeekRoute(endpoints: SignInEndpoints | undefined): OpenAiChatRoute {
  const base = endpoints?.baseUrl;
  return new OpenAiChatRoute({
    agent: Agent.DeepSeek,
    name: 'DeepSeek',
    baseUrl: typeof base === 'string' ? base : BASE_URL,
    smallModel: Model.DeepSeekChat,
    options: (model) => ({
      textOnly: true,
      keepReasoning: true,
      reasoningOnToolCalls: model.includes('reasoner'),
    }),
    adjust(body, model) {
      delete body.reasoning_effort;
      const most = MAX_TOKENS[model] ?? MAX_TOKENS_OTHER;
      if (body.max_tokens !== undefined) body.max_tokens = Math.min(num(body.max_tokens), most);
    },
    nameOf,
    efforts: [Effort.Low, Effort.Medium, Effort.High],
  });
}
