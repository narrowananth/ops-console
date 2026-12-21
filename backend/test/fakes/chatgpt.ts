import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

/** A JWT OpenAI's sign-in would give for the ChatGPT account `accountId`; the console reads its claims only. */
export function idToken(email: string, accountId: string, plan = 'plus'): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    part({ alg: 'none' }),
    part({ email, 'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan } }),
    'sig',
  ].join('.');
}

/**
 * A stand-in for ChatGPT's Codex backend and OpenAI's token endpoint, as CLIProxy's Codex executor and the Codex CLI
 * meet them. `POST /backend-api/codex/responses` streams a Responses answer (text, or a call to the first tool until its
 * output comes back) with the `x-codex-*` window headers. A token in `limited` gets the usage-limit 429, one in
 * `expired` a 401 until refreshed, one in `refused` a 403. `POST /oauth/token` swaps a refresh token for `fresh-<n>`.
 */
export class FakeChatgpt {
  readonly seen: Seen[] = [];
  readonly limited = new Set<string>();
  readonly expired = new Set<string>();
  readonly refused = new Set<string>();
  /** The 5-hour window's use each answer names, in percent. */
  usedPercent = 42;
  /** The token endpoint is out of reach: the connection is cut. */
  tokenDown = false;
  /** Refresh tokens spent so far. */
  readonly refreshed: string[] = [];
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

  /** The endpoints the Codex sign-in and route take. */
  endpoints(): { authBase: string; apiBase: string } {
    return { authBase: this.url, apiBase: `${this.url}/backend-api/codex` };
  }

  responses(): Seen[] {
    return this.seen.filter((one) => one.path === '/backend-api/codex/responses');
  }

  private answer(method: string, path: string, headers: IncomingHttpHeaders, body: string, response: ServerResponse) {
    const reply = (status: number, value: unknown, extra: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...extra });
      response.end(JSON.stringify(value));
    };
    if (path === '/oauth/token') {
      if (this.tokenDown) {
        response.destroy();
        return;
      }
      const form = new URLSearchParams(body);
      const spent = form.get('refresh_token') ?? '';
      this.refreshed.push(spent);
      this.seen.push({ method, path, headers, body: { refresh_token: spent } });
      return reply(200, {
        access_token: `fresh-${this.refreshed.length}`,
        refresh_token: `rt-fresh-${this.refreshed.length}`,
        id_token: idToken('codex@example.com', 'acct-1'),
        expires_in: 3600,
      });
    }
    const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    this.seen.push({ method, path, headers, body: parsed });
    const token = (headers.authorization ?? '').replace('Bearer ', '');
    if (method === 'GET' && path.startsWith('/backend-api/codex/models')) {
      return reply(200, {
        models: [
          { slug: 'gpt-6.3-astra', display_name: 'GPT 6.3 Astra', supported_reasoning_levels: [{ effort: 'high' }] },
        ],
      });
    }
    if (method !== 'POST' || path !== '/backend-api/codex/responses') return reply(404, { detail: 'Not Found' });
    if (this.expired.has(token)) return reply(401, { error: { message: 'Your token has expired' } });
    if (this.refused.has(token)) return reply(403, { detail: 'Forbidden' });
    if (this.limited.has(token)) {
      return reply(
        429,
        {
          error: {
            type: 'usage_limit_reached',
            message: 'The usage limit has been reached',
            plan_type: 'plus',
            resets_in_seconds: 1800,
          },
        },
        { 'x-codex-primary-used-percent': '100', 'x-codex-primary-reset-after-seconds': '1800' },
      );
    }
    const input = (parsed.input as { type: string }[] | undefined) ?? [];
    const tools = (parsed.tools as { name: string }[] | undefined) ?? [];
    const answered = input.at(-1)?.type === 'function_call_output';
    const id = `resp_${this.responses().length}`;
    const events: object[] = [{ type: 'response.created', response: { id, model: parsed.model } }];
    if (tools.length > 0 && !answered) {
      const name = tools[0]?.name;
      const item = { id: 'fc_1', type: 'function_call', call_id: 'call_1', name, arguments: '{"command":"ls"}' };
      events.push(
        { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"command":"ls"}' },
        { type: 'response.output_item.done', output_index: 0, item },
      );
    } else {
      events.push(
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { id: 'msg_1', type: 'message', role: 'assistant' },
        },
        { type: 'response.content_part.added', item_id: 'msg_1', output_index: 0, part: { type: 'output_text' } },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: 'From ' },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: 'ChatGPT.' },
        { type: 'response.content_part.done', item_id: 'msg_1', output_index: 0, part: { type: 'output_text' } },
        { type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message', content: [] } },
      );
    }
    events.push({
      type: 'response.completed',
      response: {
        id,
        status: 'completed',
        usage: { input_tokens: 200, output_tokens: 40, input_tokens_details: { cached_tokens: 50 }, total_tokens: 240 },
      },
    });
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'x-codex-primary-used-percent': String(this.usedPercent),
      'x-codex-primary-reset-after-seconds': '3600',
      'x-codex-secondary-used-percent': '10',
      'x-codex-secondary-reset-after-seconds': '86400',
    });
    response.end(
      events.map((one) => `event: ${(one as { type: string }).type}\ndata: ${JSON.stringify(one)}\n\n`).join(''),
    );
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
