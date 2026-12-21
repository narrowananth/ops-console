import {
  type Options,
  query,
  type SDKMessage,
  type SDKUserMessage,
  startup,
  type WarmQuery,
} from '@anthropic-ai/claude-agent-sdk';

/** The calls the console makes into the Claude Agent SDK. Tests replace them with a scripted fake. */
export interface AgentSdk {
  /** Runs Claude Code on streaming input: the prompt, then any Steers, until the input ends. */
  query(prompt: AsyncIterable<SDKUserMessage>, options: Options): AsyncIterable<SDKMessage>;
  /** Starts the Claude Code process for `options` and waits for it to be ready; the prompt follows. */
  startup(options: Options): Promise<WarmQuery>;
}

export class ClaudeAgentSdk implements AgentSdk {
  query(prompt: AsyncIterable<SDKUserMessage>, options: Options): AsyncIterable<SDKMessage> {
    return query({ prompt, options });
  }

  startup(options: Options): Promise<WarmQuery> {
    return startup({ options });
  }
}
