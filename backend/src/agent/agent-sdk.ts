import {
  type ModelInfo,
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
  /**
   * The models Claude Code offers the account `options` names, asked of a process whose prompt never arrives, so
   * nothing reaches the model. Rejects after `waitMs`.
   */
  supportedModels(options: Options, waitMs: number): Promise<ModelInfo[]>;
}

export class ClaudeAgentSdk implements AgentSdk {
  query(prompt: AsyncIterable<SDKUserMessage>, options: Options): AsyncIterable<SDKMessage> {
    return query({ prompt, options });
  }

  startup(options: Options): Promise<WarmQuery> {
    return startup({ options });
  }

  async supportedModels(options: Options, waitMs: number): Promise<ModelInfo[]> {
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, waitMs);
    const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
      await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
    })();
    const probe = query({
      prompt: idle,
      options: {
        ...options,
        abortController: abort,
        persistSession: false,
        settingSources: [],
        settings: { disableAllHooks: true },
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        stderr: () => {},
      },
    });
    try {
      return await probe.supportedModels();
    } catch (error) {
      if (timedOut) throw new Error(`Claude Code did not list its models within ${waitMs / 1000} s`);
      throw error;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
