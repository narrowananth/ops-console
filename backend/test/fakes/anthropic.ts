import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A stand-in for Anthropic that answers every Messages request with one short streamed text. */
export class FakeAnthropic {
  readonly seen: { path: string; model: string }[] = [];
  /** Answers a request other than Messages (the account's usage, a reset claim): status and JSON, or none to stream. */
  answer?: (
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, unknown>,
  ) => { status: number; body: unknown } | undefined;
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const own = this.answer?.(request.method ?? 'GET', request.url ?? '', body ? JSON.parse(body) : null, {
          ...request.headers,
        });
        if (own) {
          response.writeHead(own.status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(own.body));
          return;
        }
        const model = body ? String(JSON.parse(body).model) : '';
        this.seen.push({ path: request.url ?? '', model });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          { type: 'message_start', message: { id: 'msg_1', model, content: [], usage: { input_tokens: 5 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'From Claude.' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
          { type: 'message_stop' },
        ];
        response.end(events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(''));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
