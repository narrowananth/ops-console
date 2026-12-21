import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { processClientMessageSchema, Scope, WS_PROTOCOL } from '@ops-console/shared';
import { WebSocketServer } from 'ws';
import { WsHub } from '../common/ws-hub';
import { ProcessesService } from './processes.service';

/**
 * `/processes/:id`: a raw stream to one Session process, behind the same token as `/ws`. With `?observe` the socket only
 * watches: its input, resizes and clears are dropped, so a second viewer of another size leaves the program's size alone.
 */
@Injectable()
export class ProcessGateway implements OnModuleInit, OnModuleDestroy {
  private readonly server = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  constructor(
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(ProcessesService) private readonly processes: ProcessesService,
  ) {}

  onModuleInit(): void {
    this.hub.route(/^\/processes\/([^/]+)$/, Scope.Terminal, (match, request, socket, head) => {
      const id = match[1] ?? '';
      if (!this.processes.has(id)) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      const observe = new URL(request.url ?? '/', 'http://localhost').searchParams.has('observe');
      this.server.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
        this.processes.attach(id, client);
        if (observe) return;
        client.on('message', (raw) => {
          try {
            const message = processClientMessageSchema.parse(JSON.parse(String(raw)));
            if (message.type === 'input') this.processes.write(id, message.data);
            else if (message.type === 'clear') this.processes.clear(id);
            else this.processes.resize(id, message.cols, message.rows);
          } catch {
            // A message that is not valid, or for a process that ended, is dropped.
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
