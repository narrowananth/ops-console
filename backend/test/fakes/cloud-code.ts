import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

/**
 * A stand-in for Google's Cloud Code API (`/v1internal:*`) and Google's token endpoint (`/token`), for Gemini and
 * Antigravity runs. A chat streams a thought and a call to the request's first tool, then, once the call's response
 * comes back, text; with no tools it streams text. Each answer ends with usage. Tokens in `limited` get a 429
 * `RESOURCE_EXHAUSTED` naming a 120-second reset, tokens in `refused` a 401, tokens in `forbidden` a 403. A refresh
 * answers `renewed-<refresh token>` unless the refresh token is in `badRefresh`.
 */
export class FakeCloudCode {
  readonly seen: Seen[] = [];
  readonly limited = new Set<string>();
  readonly refused = new Set<string>();
  readonly forbidden = new Set<string>();
  readonly badRefresh = new Set<string>();
  /** `loadCodeAssist` names no tier, so the account is onboarded. */
  newAccount = false;
  /** The model list calls answer 500. */
  modelsFail = false;
  /** `retrieveUserQuota`'s model ids (Gemini). */
  quotaModels = ['gemini-2.5-pro', 'gemini-3-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3-pro-image-preview'];
  /** `fetchAvailableModels`'s models (Antigravity). */
  availableModels: Record<string, Record<string, unknown>> = {
    'gemini-3-flash': { displayName: 'Gemini 3 Flash' },
    'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)' },
    'gemini-3.1-flash-image': { displayName: 'Gemini 3.1 Flash Image' },
    'internal-model': { displayName: 'Internal', isInternal: true },
  };
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => this.answer(request.method ?? '', request.url ?? '', request.headers, body, response));
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  chats(): Seen[] {
    return this.seen.filter((one) => one.path.startsWith('/v1internal:streamGenerateContent'));
  }

  calls(method: string): Seen[] {
    return this.seen.filter((one) => one.path === `/v1internal:${method}`);
  }

  private answer(method: string, path: string, headers: IncomingHttpHeaders, body: string, response: ServerResponse) {
    const reply = (status: number, value: unknown, extra: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...extra });
      response.end(JSON.stringify(value));
    };
    if (path === '/token') {
      const form = new URLSearchParams(body);
      this.seen.push({ method, path, headers, body: Object.fromEntries(form) });
      const refresh = form.get('refresh_token') ?? '';
      if (this.badRefresh.has(refresh)) return reply(400, { error: 'invalid_grant' });
      return reply(200, { access_token: `renewed-${refresh}`, expires_in: 3600 });
    }
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    this.seen.push({ method, path, headers, body: parsed });
    const token = String(headers.authorization ?? '').replace('Bearer ', '');
    if (this.refused.has(token)) {
      return reply(401, { error: { code: 401, message: 'Request had invalid authentication credentials.' } });
    }
    if (this.forbidden.has(token)) {
      return reply(403, {
        error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' },
      });
    }
    switch (path) {
      case '/v1internal:loadCodeAssist':
        if (this.newAccount) return reply(200, { allowedTiers: [{ id: 'free-tier', isDefault: true }] });
        return reply(200, { currentTier: { id: 'free-tier' }, cloudaicompanionProject: `proj-${token}` });
      case '/v1internal:onboardUser':
        return reply(200, { done: true, response: { cloudaicompanionProject: { id: 'onboarded-project' } } });
      case '/v1internal:retrieveUserQuota':
        if (this.modelsFail) return reply(500, { error: { message: 'down' } });
        return reply(200, {
          buckets: this.quotaModels.map((modelId) => ({ modelId, remainingFraction: 1, tokenType: 'REQUESTS' })),
        });
      case '/v1internal:fetchAvailableModels':
        if (this.modelsFail) return reply(500, { error: { message: 'down' } });
        return reply(200, { models: this.availableModels });
      case '/v1internal:streamGenerateContent?alt=sse':
        break;
      default:
        return reply(404, { error: { message: `no route ${path}` } });
    }
    if (this.limited.has(token)) {
      return reply(429, {
        error: {
          code: 429,
          message: 'You have exhausted your capacity on this model.',
          status: 'RESOURCE_EXHAUSTED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
              reason: 'QUOTA_EXHAUSTED',
              metadata: { quotaResetDelay: '1m30s' },
            },
            { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '120s' },
          ],
        },
      });
    }
    const request = parsed.request as {
      contents: { role: string; parts: Record<string, unknown>[] }[];
      tools?: unknown;
    };
    const tools =
      (request.tools as { functionDeclarations: { name: string }[] }[] | undefined)?.[0]?.functionDeclarations ?? [];
    const answered = request.contents.at(-1)?.parts.some((part) => part.functionResponse !== undefined) ?? false;
    const chunks: object[] = [];
    if (tools.length > 0 && !answered) {
      chunks.push(
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Listing first.', thought: true }] } }] },
        {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ thoughtSignature: 'sig-1', functionCall: { name: tools[0]?.name, args: { command: 'ls' } } }],
              },
            },
          ],
        },
      );
    } else {
      chunks.push(
        { candidates: [{ content: { role: 'model', parts: [{ text: 'All ' }] } }] },
        { candidates: [{ content: { role: 'model', parts: [{ text: 'done.' }] } }] },
      );
    }
    chunks.push({
      candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 120,
        candidatesTokenCount: 25,
        thoughtsTokenCount: 5,
        cachedContentTokenCount: 20,
      },
      modelVersion: 'served-version',
      responseId: `resp_${this.chats().length}`,
    });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(chunks.map((one) => `data: ${JSON.stringify({ response: one, traceId: 't1' })}\n\n`).join(''));
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
