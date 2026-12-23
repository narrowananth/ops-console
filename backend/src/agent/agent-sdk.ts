import {
  type ModelInfo,
  type Options,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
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
  /**
   * The skills and commands Claude Code finds for `options.cwd` under the account `options` names: its own folder's,
   * its plugins', claude.ai's synced ones and the Repo's. Asked the same way; rejects after `waitMs`.
   */
  supportedCommands(options: Options, waitMs: number): Promise<SlashCommand[]>;
}

export class ClaudeAgentSdk implements AgentSdk {
  query(prompt: AsyncIterable<SDKUserMessage>, options: Options): AsyncIterable<SDKMessage> {
    return query({ prompt, options });
  }

  startup(options: Options): Promise<WarmQuery> {
    return startup({ options });
  }

  supportedModels(options: Options, waitMs: number): Promise<ModelInfo[]> {
    return probe({ ...options, settingSources: [] }, waitMs, 'its models', (one) => one.supportedModels());
  }

  supportedCommands(options: Options, waitMs: number): Promise<SlashCommand[]> {
    return probe({ ...options, settingSources: ['user', 'project'] }, waitMs, 'its skills', (one) =>
      one.supportedCommands(),
    );
  }
}

/** Asks a Claude Code process whose prompt never arrives, so nothing reaches the model. */
async function probe<T>(options: Options, waitMs: number, what: string, ask: (query: Query) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, waitMs);
  const idle = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
  })();
  const one = query({
    prompt: idle,
    options: {
      ...options,
      abortController: abort,
      persistSession: false,
      settings: { disableAllHooks: true },
      allowedTools: [],
      mcpServers: {},
      strictMcpConfig: true,
      stderr: () => {},
    },
  });
  try {
    return await ask(one);
  } catch (error) {
    if (timedOut) throw new Error(`Claude Code did not list ${what} within ${waitMs / 1000} s`);
    throw error;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
