import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { Body, Controller, HttpCode, Inject, Injectable, Post, Res } from '@nestjs/common';
import { ErrorCode } from '@ops-console/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { resultText } from './parts';

/** A call may run as long as the agent lets it; this only ends one the tool never answers. */
const CALL_TIMEOUT_MS = 60 * 60_000;

const digest = (key: string) => createHash('sha256').update(key).digest();

/** Told of a call before its tool runs; what it returns is told how the call ended: null, or the error. */
export type CallRecorder = (name: string, args: Record<string, unknown>) => (error: string | null) => void;

/** One run's tools, reached with its key. */
type Open = { digest: Buffer; client: Client; record: CallRecorder | undefined };

/**
 * The daemon's side of the Console tools bridge: each run's `ops-console` server, the very one a Claude run gets in
 * process, behind a key made for that run. The key lives in memory only and is refused once the run ends.
 */
@Injectable()
export class ConsoleToolsBridges {
  private readonly open = new Set<Open>();

  /**
   * Serves `server` until `close`; the key goes to the bridge through its environment. `record` is for an agent whose
   * own messages do not name the console's tools: one that does records them in its driver.
   */
  async start(
    server: McpSdkServerConfigWithInstance,
    record?: CallRecorder,
  ): Promise<{ key: string; close: () => Promise<void> }> {
    const key = randomBytes(32).toString('base64url');
    const [inside, outside] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(inside);
    const client = new Client({ name: 'ops-console-bridge', version: '1.0.0' });
    await client.connect(outside);
    const entry: Open = { digest: digest(key), client, record };
    this.open.add(entry);
    return {
      key,
      close: async () => {
        this.open.delete(entry);
        await client.close().catch(() => {});
      },
    };
  }

  /** The run's tools, as its in-process server lists them. */
  async tools(key: string): Promise<unknown> {
    return this.relay(() => this.entryOf(key).client.listTools());
  }

  /** Runs one tool of the run with the in-process server's handler; `signal` aborts when the bridge gives up. */
  async call(key: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const { client, record } = this.entryOf(key);
    return this.relay(async () => {
      const ended = record?.(name, args);
      try {
        const result = await client.callTool({ name, arguments: args }, undefined, {
          signal,
          timeout: CALL_TIMEOUT_MS,
        });
        ended?.(result.isError === true ? resultText(result.content) : null);
        return result;
      } catch (error) {
        ended?.(error instanceof Error ? error.message : String(error));
        throw error;
      }
    });
  }

  /** Keys compare in constant time: a wrong one and an ended one read the same. */
  private entryOf(key: string): Open {
    const given = digest(key);
    for (const entry of this.open) if (timingSafeEqual(entry.digest, given)) return entry;
    throw new ApiError(403, ErrorCode.Unauthorized, "This run's console tools have ended");
  }

  /** The server's own refusal, such as a tool it does not have, reaches the agent as it is. */
  private async relay<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof McpError) throw new ApiError(400, ErrorCode.ValidationFailed, error.message);
      throw error;
    }
  }
}

const keyBody = z.object({ key: z.string().min(1) });
const callBody = keyBody.extend({ name: z.string().min(1), arguments: z.record(z.string(), z.unknown()).default({}) });

/** Where the Console tools bridge reaches a run's tools, on 127.0.0.1 with the session token and the run's key. */
@Controller('console-tools')
export class ConsoleToolsBridgeController {
  constructor(@Inject(ConsoleToolsBridges) private readonly bridges: ConsoleToolsBridges) {}

  @Post('tools')
  @HttpCode(200)
  async tools(@Body() body: unknown): Promise<{ data: unknown }> {
    return { data: await this.bridges.tools(parseInput(keyBody, body, 'body').key) };
  }

  @Post('call')
  @HttpCode(200)
  async call(@Body() body: unknown, @Res({ passthrough: true }) response: Response): Promise<{ data: unknown }> {
    const { key, name, arguments: args } = parseInput(callBody, body, 'body');
    // The bridge went away mid-call, as when the agent cancels it: the tool sees its request cancelled.
    const gone = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) gone.abort();
    });
    return { data: await this.bridges.call(key, name, args, gone.signal) };
  }
}
