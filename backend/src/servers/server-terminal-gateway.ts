import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { processClientMessageSchema, WS_PROTOCOL } from '@ops-console/shared';
import { socketServer } from '../common/socket-heartbeat';
import { WsHub } from '../common/ws-hub';
import { ServerTerminalsService } from './server-terminals.service';

/** `/server-terminals/:id`: a raw stream to one terminal on a Server, behind the same token as `/ws`. */
@Injectable()
export class ServerTerminalGateway implements OnModuleInit, OnModuleDestroy {
  private readonly server = socketServer((protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false));

  constructor(
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(ServerTerminalsService) private readonly terminals: ServerTerminalsService,
  ) {}

  onModuleInit(): void {
    this.hub.route(/^\/server-terminals\/([^/]+)$/, (match, request, socket, head) => {
      const id = match[1] ?? '';
      if (!this.terminals.has(id)) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      this.server.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
        this.terminals.attach(id, client);
        client.on('message', (raw) => {
          try {
            const message = processClientMessageSchema.parse(JSON.parse(String(raw)));
            if (message.type === 'input') this.terminals.write(id, message.data);
            else if (message.type === 'clear') this.terminals.clear(id);
            else this.terminals.resize(id, message.cols, message.rows);
          } catch {
            // A message that is not valid, or for a terminal that ended, is dropped.
          }
        });
      });
    });
  }

  onModuleDestroy(): void {
    for (const client of this.server.clients) client.terminate();
    this.server.close();
  }
}
