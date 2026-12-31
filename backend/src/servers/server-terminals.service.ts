import path from 'node:path';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  type CreateServerTerminal,
  ErrorCode,
  type ProcessServerMessage,
  type ServerTerminal,
  ServerTerminalKind,
} from '@ops-console/shared';
import type { IPty } from 'node-pty';
import type { WebSocket } from 'ws';
import { ApiError } from '../common/errors';
import { findOnPath } from '../common/platform';
import { loadPty } from '../common/pty';
import { STORE, type Store } from '../db/store';
import { queueQueries, splitQueries } from '../processes/terminal-queries';
import { CONTAINER_NAME } from './door';
import { terminalCommand } from './remote-commands';
import { ServersService, serverError } from './servers.service';
import { SSH, type Ssh } from './ssh';
import { FailureKind, SshFailure, sshFailure } from './ssh-failure';

const REPLAY_CHARS = 256 * 1024;
/** Output that arrives within this window goes out as one message. */
const FLUSH_MS = 8;
/** A viewer this far behind pauses the terminal until it catches up. */
const MAX_BUFFERED = 1_000_000;
const DRAIN_CHECK_MS = 50;
/** What `ssh` exits with when the connection, not the shell, ended. */
const SSH_FAILED = 255;
/** Form feed, the shell's Ctrl+L: it clears the screen and draws the prompt again. */
const CLEAR_SCREEN = '\f';

type Live = {
  view: ServerTerminal;
  pty: IPty;
  /** Removes the key file a pasted key was written to. */
  cleanup: () => Promise<void>;
  sockets: Set<WebSocket>;
  replay: string;
  pending: string;
  flushing: NodeJS.Timeout | undefined;
  draining: NodeJS.Timeout | undefined;
  queries: string[];
};

/** Shells and followed logs on Servers, each one `ssh` on a pty. They live as long as the daemon. */
@Injectable()
export class ServerTerminalsService implements OnModuleDestroy {
  private readonly live = new Map<string, Live>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SSH) private readonly ssh: Ssh,
    @Inject(ServersService) private readonly servers: ServersService,
  ) {
    servers.onMoved((id) => {
      for (const live of this.of(id)) this.end(live);
    });
  }

  async onModuleDestroy(): Promise<void> {
    const open = [...this.live.values()];
    for (const live of open) this.end(live);
    // The exit of a terminal may come after the daemon's own.
    await Promise.all(open.map((live) => live.cleanup()));
  }

  list(serverId: string): ServerTerminal[] {
    return this.of(serverId).map((live) => live.view);
  }

  has(id: string): boolean {
    return this.live.has(id);
  }

  async open(serverId: string, body: CreateServerTerminal): Promise<ServerTerminal> {
    const { name } = this.servers.usable(serverId);
    const { target = null } = body;
    if (target?.kind === 'container' && !CONTAINER_NAME.test(target.name)) {
      throw new ApiError(404, ErrorCode.NotFound, `${name} has no container ${target.name}`);
    }
    // On Windows a pty takes no bare name.
    const program = path.isAbsolute(this.ssh.program) ? this.ssh.program : findOnPath(this.ssh.program);
    if (program === null) throw serverError(name, sshFailure(FailureKind.NoSsh, false));
    const nodePty = await loadPty();
    // Its own connection: a terminal that holds the shared one open would keep it past a changed sign-in.
    const { args, env, cleanup } = await this.ssh
      .prepare(serverId, { shared: false, extra: ['-tt'] })
      .catch((error: unknown) => {
        throw error instanceof SshFailure ? serverError(name, error) : error;
      });
    const command = terminalCommand(body);
    let pty: IPty;
    try {
      pty = nodePty.spawn(program, command === null ? args : [...args, command], {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      });
    } catch (error) {
      await cleanup();
      throw error;
    }
    const live: Live = {
      view: {
        id: crypto.randomUUID(),
        server_id: serverId,
        kind: body.kind,
        target,
        running: true,
        exit_code: null,
        created_at: new Date().toISOString(),
      },
      pty,
      cleanup,
      sockets: new Set(),
      replay: '',
      pending: '',
      flushing: undefined,
      draining: undefined,
      queries: [],
    };
    this.live.set(live.view.id, live);
    pty.onData((data) => {
      live.pending += data;
      live.flushing ??= setTimeout(() => this.flush(live), FLUSH_MS);
    });
    pty.onExit(({ exitCode }) => {
      this.flush(live);
      clearInterval(live.draining);
      live.view = { ...live.view, running: false, exit_code: exitCode };
      this.broadcast(live, { type: 'exit', code: exitCode });
      void cleanup();
      if (!this.live.has(live.view.id)) return;
      this.changed(serverId);
      // The check says why on the Server's page, another fingerprint among them.
      if (exitCode === SSH_FAILED) void this.servers.check(serverId).catch(() => undefined);
    });
    this.changed(serverId);
    return live.view;
  }

  close(id: string): void {
    const live = this.live.get(id);
    if (!live) throw new ApiError(404, ErrorCode.NotFound, 'no such terminal');
    this.end(live);
  }

  /** Sends the output so far, then what comes. A log that nobody reads any more ends. */
  attach(id: string, socket: WebSocket): void {
    const live = this.live.get(id);
    if (!live) return;
    this.flush(live);
    live.sockets.add(socket);
    socket.on('close', () => {
      live.sockets.delete(socket);
      if (live.view.kind === ServerTerminalKind.Logs && live.sockets.size === 0) this.end(live);
    });
    const send = (message: ProcessServerMessage) => socket.send(JSON.stringify(message));
    if (live.replay) send({ type: 'output', data: live.replay });
    if (!live.view.running) send({ type: 'exit', code: live.view.exit_code });
    else if (live.queries.length > 0) {
      send({ type: 'output', data: live.queries.join('') });
      live.queries = [];
    }
  }

  write(id: string, data: string): void {
    const live = this.live.get(id);
    if (live?.view.running && live.view.kind === ServerTerminalKind.Shell) live.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const live = this.live.get(id);
    if (live?.view.running) live.pty.resize(cols, rows);
  }

  clear(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    this.flush(live);
    live.replay = '';
    this.broadcast(live, { type: 'clear' });
    this.write(id, CLEAR_SCREEN);
  }

  private of(serverId: string): Live[] {
    return [...this.live.values()].filter((live) => live.view.server_id === serverId);
  }

  private end(live: Live): void {
    if (!this.live.delete(live.view.id)) return;
    if (live.view.running) live.pty.kill();
    for (const socket of live.sockets) socket.close();
    this.changed(live.view.server_id);
  }

  private changed(serverId: string): void {
    this.store.emit('server.terminals_changed', { server_id: serverId });
  }

  private flush(live: Live): void {
    clearTimeout(live.flushing);
    live.flushing = undefined;
    const data = live.pending;
    live.pending = '';
    if (!data) return;
    const { kept, queries } = splitQueries(data);
    live.replay += kept;
    // Trim in batches: slicing on every chunk copies the whole buffer for a log that prints a lot.
    if (live.replay.length > REPLAY_CHARS * 2) live.replay = live.replay.slice(-REPLAY_CHARS);
    if (live.sockets.size === 0) live.queries = queueQueries(live.queries, queries);
    this.broadcast(live, { type: 'output', data });
    this.holdForSlowViewer(live);
  }

  private holdForSlowViewer(live: Live): void {
    const behind = () => [...live.sockets].some((socket) => socket.bufferedAmount > MAX_BUFFERED);
    if (live.draining || !live.view.running || !behind()) return;
    live.pty.pause();
    live.draining = setInterval(() => {
      if (behind()) return;
      clearInterval(live.draining);
      live.draining = undefined;
      if (live.view.running) live.pty.resume();
    }, DRAIN_CHECK_MS);
  }

  private broadcast(live: Live, message: ProcessServerMessage): void {
    const text = JSON.stringify(message);
    for (const socket of live.sockets) if (socket.readyState === socket.OPEN) socket.send(text);
  }
}
