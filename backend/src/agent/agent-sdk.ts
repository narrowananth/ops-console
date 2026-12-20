import {
  type Options,
  query,
  type RewindFilesResult,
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
   * Puts the files the conversation in `options.resume` changed with its edit tools back as they were when
   * `userMessageId` was sent. Runs no turn.
   */
  rewindFiles(userMessageId: string, options: Options): Promise<RewindFilesResult>;
}

export class ClaudeAgentSdk implements AgentSdk {
  query(prompt: AsyncIterable<SDKUserMessage>, options: Options): AsyncIterable<SDKMessage> {
    return query({ prompt, options });
  }

  startup(options: Options): Promise<WarmQuery> {
    return startup({ options });
  }

  async rewindFiles(userMessageId: string, options: Options): Promise<RewindFilesResult> {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Input that sends nothing: Claude Code loads the conversation for the control request and starts no turn.
    const nothing: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({ next: () => held.then(() => ({ done: true, value: undefined })) }),
    };
    const running = query({ prompt: nothing, options });
    try {
      // Only a dry run lists the files; the real one then puts them back.
      const preview = await running.rewindFiles(userMessageId, { dryRun: true });
      if (!preview.canRewind) return preview;
      return { ...preview, ...(await running.rewindFiles(userMessageId)) };
    } finally {
      release();
      running.close();
    }
  }
}
