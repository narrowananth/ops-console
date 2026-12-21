import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { browserClientMessageSchema, Scope, WS_PROTOCOL } from '@ops-console/shared';
import { WebSocketServer } from 'ws';
import { WsHub } from '../common/ws-hub';
import { holds } from '../remote/principal';
import { BrowserService } from './browser.service';

const REFUSALS = { 404: 'Not Found', 409: 'Conflict', 429: 'Too Many Requests' } as const;

/** `/browser/:tabId`: the page's frames to the panel and the panel's input back, behind the same token as `/ws`. */
@Injectable()
export class BrowserGateway implements OnModuleInit, OnModuleDestroy {
  private readonly server = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  constructor(
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(BrowserService) private readonly browser: BrowserService,
  ) {}

  /** The Inspector windows' sockets: DevTools' protocol to a tab, not the page stream. */
  private readonly inspectors = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  onModuleInit(): void {
    this.hub.route(/^\/browser\/([^/]+)\/devtools$/, Scope.Terminal, (match, request, socket, head) => {
      const id = match[1] ?? '';
      const refusal = this.browser.inspectorRefusal(id);
      if (refusal !== null) {
        socket.end(`HTTP/1.1 ${refusal} ${REFUSALS[refusal]}\r\nConnection: close\r\n\r\n`);
        return;
      }
      this.inspectors.handleUpgrade(request, socket, head, (window) => {
        window.on('error', () => {});
        try {
          this.browser.inspect(id, window);
        } catch {
          window.close(1011, 'tab_unavailable');
        }
      });
    });
    // Watching a tab needs `read`; driving it needs `terminal`, so a viewer without it sends only its size.
    this.hub.route(/^\/browser\/([^/]+)$/, Scope.Read, (match, request, socket, head, principal) => {
      const id = match[1] ?? '';
      if (!this.browser.known(id)) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      const drives = holds(principal, Scope.Terminal);
      this.server.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
        client.on('close', () => void this.browser.detach(id, client));
        client.on('message', (raw) => {
          const parsed = browserClientMessageSchema.safeParse(parseJson(String(raw)));
          // A message that is not valid, or for a tab that closed, is dropped.
          if (!parsed.success || (!drives && parsed.data.type !== 'resize')) return;
          void this.browser.input(id, client, parsed.data).catch(() => {});
        });
        void this.browser.attach(id, client, sizeOf(request.url)).catch(() => client.close(1011, 'tab_unavailable'));
      });
    });
  }

  onModuleDestroy(): void {
    for (const client of [...this.server.clients, ...this.inspectors.clients]) client.terminate();
    this.server.close();
    this.inspectors.close();
  }
}

/** The size a viewer names in the address (`?w=&h=&dpr=`), so its first frame is taken at it. */
function sizeOf(address: string | undefined) {
  const query = new URL(address ?? '/', 'http://localhost').searchParams;
  const parsed = browserClientMessageSchema.safeParse({
    type: 'resize',
    width: Number(query.get('w')),
    height: Number(query.get('h')),
    dpr: Number(query.get('dpr') ?? 1),
  });
  return parsed.success && parsed.data.type === 'resize' ? parsed.data : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
