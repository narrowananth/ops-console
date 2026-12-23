import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  ActionRole,
  type CreateProcessBody,
  ErrorCode,
  FolderTarget,
  type LocalServer,
  type OpenTerminalFileBody,
  type ProcessServerMessage,
  ProcessState,
  type Scripts,
  SessionKind,
  type SessionProcess,
  TabOpener,
} from '@ops-console/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { IPty } from 'node-pty';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { OutputFiles } from '../agent/output-files';
import { AgentRuntime } from '../agent/runtime';
import { SessionKinds } from '../agent/session-kinds';
import { extraRepoIds, type SessionRow, SessionsService } from '../agent/sessions.service';
import { adminBin, withAdminPath } from '../common/admin-path';
import { DATA_DIR, RUNTIME_FILE } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { defaultShell } from '../common/platform';
import { loadPty } from '../common/pty';
import { repos, sessionProcesses, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { maskSecrets, SecretStream } from '../secrets/secret-values';
import type { FolderOpener } from '../workspace/folder-opener';
import { LOCAL_SERVER_SCANNER, type LocalServerScanner } from './local-servers';
import { baseEnv, type Env, LoginEnv } from './login-env';
import { descendantsOf, familyOf, isAlive, processTable, signal } from './process-tree';
import { readScripts } from './scripts';
import { SessionProcessPids } from './session-process-pids';
import { currentFolder } from './shell-cwd';
import { offersBrowserVar, PROCESS_ID_VAR, writeBrowserScript } from './terminal-browser';
import { TerminalHistory } from './terminal-history';
import { queueQueries, splitQueries } from './terminal-queries';

/** Opens a file a terminal printed in the operator's editor; tests pass a fake. */
export const TERMINAL_FILE_OPENER = Symbol('TERMINAL_FILE_OPENER');

const REPLAY_CHARS = 256 * 1024;
const STOP_GRACE_MS = 1500;
/** Restart starts the command again at once, so what ignores the hangup is killed sooner. */
const RESTART_GRACE_MS = 500;
const MAX_OUTPUT_LINES = 500;
/** A started server needs a moment before it listens: the scanner is asked this often, for this long. */
/** Claude Code's own process: a port it listens on serves no page. */
const AGENT_PROCESS = 'claude';
const LISTEN_POLL_MS = 500;
/** Each read on Windows starts PowerShell, which costs far more than `lsof`: it polls less often. */
const WINDOWS_LISTEN_POLL_MS = 2500;
const LISTEN_WATCH_MS = 30_000;
/** A scan or process table this old is reused by a read. */
const SCAN_CACHE_MS = 1500;
/** Output that arrives within this window goes out as one message. */
const FLUSH_MS = 8;
/** An end of output that could begin a secret waits this long for the rest before it goes out as it is. */
const HOLD_MS = 25;
/** A viewer this far behind pauses the process until it catches up. */
const MAX_BUFFERED = 1_000_000;
const DRAIN_CHECK_MS = 50;
/** Folders whose login environment is read at start-up. */
const WARM_FOLDERS = 3;
/** Kept output reaches its file at most this often. */
const HISTORY_SAVE_MS = 1000;
/** How often a terminal's shell is asked what it runs in front. */
const BUSY_POLL_MS = 1000;
/** Form feed, the shell's Ctrl+L: it clears the screen and draws the prompt again. */
const CLEAR_SCREEN = '\f';

type ProcessRow = typeof sessionProcesses.$inferSelect;

type Live = {
  sessionId: string;
  pty: IPty;
  pid: number;
  replay: string;
  state: ProcessState;
  exitCode: number | null;
  startedAt: string;
  stopRequested: boolean;
  exited: Promise<void>;
  /** Output read from the pty and not yet sent. */
  pending: string;
  /** Masks the secret values in the output, one piece at a time. */
  masking: SecretStream;
  flushing: NodeJS.Timeout | undefined;
  /** Set while the pty is paused for a slow viewer. */
  draining: NodeJS.Timeout | undefined;
  /** A shell the operator types in, with no command of its own. */
  interactive: boolean;
  /** The shell's program name, which node-pty reports while nothing else runs in front. */
  shellName: string;
  /** What the shell runs in front; null at its prompt. */
  busyWith: string | null;
  /** Queries the program sent while no viewer watched, for the next viewer to answer. */
  queries: string[];
  /** The replay changed since its file was written. */
  dirty: boolean;
};

export type StartInput = Pick<CreateProcessBody, 'name' | 'folder'> & {
  command?: string;
  script?: string;
  /** Variables beside the login environment, for an Action. */
  env?: Record<string, string>;
  actionId?: string;
  role?: ActionRole;
  stopOnSettle?: boolean;
  previewUrl?: string | null;
};

/** A script id that names an Action of the Session's Repo: `action:<id>`. */
export const ACTION_SCRIPT_PREFIX = 'action:';

const SUPPORTED_KINDS: string[] = [SessionKind.Repo, SessionKind.Anonymous];

/** Runs a Session Repo's Actions; `ProjectScriptsService` is the one. */
export interface ActionRunner {
  run(sessionId: string, actionId: string, startedBy: TabOpener, folder?: string): Promise<SessionProcess>;
  scriptsFor(session: SessionRow, folder: string): Promise<{ scripts: Scripts['scripts']; error: string | null }>;
}

const envSchema = z.record(z.string(), z.string());

/** A process row's own variables; a value that no longer parses adds none. */
function actionEnv(stored: string | null): Record<string, string> {
  if (stored === null) return {};
  try {
    const parsed = envSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/**
 * A command runs as `-c` with the login environment read earlier, or as `-ilc` (a login shell that reads the operator's
 * rc files) while that is not ready. A shell with no command is always the login shell, for the operator to type in.
 * PowerShell on Windows reads its profile either way and takes the command after `-Command`.
 */
export const shellArgs = (
  command: string,
  env: Env | null = null,
  platform: string = process.platform,
  /**
   * While Administrator access is on, the folder of the console's `sudo` and the shell: a login shell's rc files build
   * PATH anew, so the folder goes first after they ran, and a terminal then becomes the interactive shell itself.
   */
  admin: { bin: string; shell: string } | null = null,
): string[] => {
  if (platform === 'win32') return command ? ['-NoLogo', '-Command', command] : ['-NoLogo'];
  if (admin === null || env !== null) return command ? [env ? '-c' : '-ilc', command] : ['-il'];
  const first = `export PATH=${quoted(admin.bin)}:"$PATH" SUDO_ASKPASS=${quoted(path.join(admin.bin, 'askpass'))}`;
  return ['-ilc', command ? `${first}; ${command}` : `${first}; exec ${quoted(admin.shell)} -i`];
};

/** `value` as one word of a POSIX shell, whatever it holds. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[()][0-9A-Za-z]|\u001b[=>]/g;

const invalid = (message: string) => new ApiError(422, ErrorCode.ValidationFailed, message);

const inside = (folder: string, root: string) => {
  const relative = path.relative(root, folder);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

const waitUntil = async (done: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
};

/**
 * Commands the daemon runs for a Session, as the operator. The rows persist; what is
 * running exists only in memory, so after a daemon restart every row is stopped.
 */
@Injectable()
export class ProcessesService implements OnModuleInit, OnModuleDestroy {
  private readonly live = new Map<string, Live>();
  private readonly sockets = new Map<string, Set<WebSocket>>();
  private readonly history: TerminalHistory;
  /** The program terminals get as `$BROWSER`; null where they get none. */
  private browserScript: string | null = null;
  private saving: NodeJS.Timeout | undefined;
  private watchingBusy: NodeJS.Timeout | undefined;
  private stopped = false;
  /** When a Session's servers last changed: a read never reuses a scan older than this. */
  private changedAt = 0;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(LOCAL_SERVER_SCANNER) private readonly scanner: LocalServerScanner,
    @Inject(LoginEnv) private readonly loginEnv: LoginEnv,
    @Inject(AgentRuntime) runtime: AgentRuntime,
    @Inject(SessionProcessPids) private readonly pids: SessionProcessPids,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(TERMINAL_FILE_OPENER) private readonly opener: FolderOpener,
  ) {
    this.history = new TerminalHistory(dataDir);
    sessions.onRemoved((id) => this.release(id));
    runtime.setProcessTools(this);
  }

  /**
   * Reads the login environment of the folders that had processes, in the background: Restart then skips the shell's
   * start-up. Drops the kept output of processes that are gone, and writes the `$BROWSER` program where terminals get it.
   */
  async onModuleInit(): Promise<void> {
    const rows = this.store.db
      .select({ id: sessionProcesses.id, folder: sessionProcesses.folder })
      .from(sessionProcesses)
      .all();
    for (const folder of [...new Set(rows.map((row) => row.folder))].slice(0, WARM_FOLDERS)) {
      this.loginEnv.warm(this.shell(), folder);
    }
    await this.history.keepOnly(new Set(rows.map((row) => row.id)));
    if (offersBrowserVar()) {
      this.browserScript = await writeBrowserScript(this.dataDir, path.join(this.dataDir, RUNTIME_FILE)).catch(
        () => null,
      );
    }
    this.saving = setInterval(() => void this.saveHistories(), HISTORY_SAVE_MS).unref();
    // node-pty on Windows answers the terminal's name (xterm-256color) for the program in front, so nothing is read there.
    if (process.platform !== 'win32') this.watchingBusy = setInterval(() => this.watchBusy(), BUSY_POLL_MS).unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.saving);
    clearInterval(this.watchingBusy);
    await Promise.all([...this.live.values()].map((live) => this.terminate(live)));
    await this.saveHistories();
  }

  /** Whether the Session has a Browser and Terminals: kinds `repo` and `anonymous`. */
  offers(sessionId: string): boolean {
    const kind = this.store.db
      .select({ kind: sessions.kind })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get()?.kind;
    return kind !== undefined && SUPPORTED_KINDS.includes(kind);
  }

  list(sessionId: string): SessionProcess[] {
    this.supported(sessionId);
    return this.store.db
      .select()
      .from(sessionProcesses)
      .where(eq(sessionProcesses.sessionId, sessionId))
      .orderBy(asc(sessionProcesses.createdAt), asc(sessionProcesses.id))
      .all()
      .map((row) => this.view(row));
  }

  async start(
    sessionId: string,
    input: StartInput,
    startedBy: TabOpener = TabOpener.Operator,
  ): Promise<SessionProcess> {
    const session = this.supported(sessionId);
    const workingDir = await this.workingDir(session);
    const folder = this.folderFor(session, workingDir, input.folder);
    if (
      !(await stat(folder).then(
        (info) => info.isDirectory(),
        () => false,
      ))
    )
      throw invalid('That folder does not exist');
    if (input.script?.startsWith(ACTION_SCRIPT_PREFIX)) {
      if (!this.actions) throw invalid(`The folder has no script ${input.script}`);
      return this.actions.run(sessionId, input.script.slice(ACTION_SCRIPT_PREFIX.length), startedBy, input.folder);
    }
    const command = input.script === undefined ? (input.command ?? '') : await this.scriptCommand(folder, input.script);
    const row = this.store.write((tx) =>
      tx
        .insert(sessionProcesses)
        .values({
          id: crypto.randomUUID(),
          sessionId,
          name: this.uniqueName(sessionId, input.name),
          command,
          folder,
          startedBy,
          env: input.env ? JSON.stringify(input.env) : null,
          actionId: input.actionId ?? null,
          role: input.role ?? null,
          stopOnSettle: input.stopOnSettle ?? false,
          previewUrl: input.previewUrl ?? null,
        })
        .returning()
        .get(),
    );
    try {
      await this.spawn(row);
    } catch (error) {
      this.store.write((tx) => tx.delete(sessionProcesses).where(eq(sessionProcesses.id, row.id)).run());
      throw error;
    }
    return this.announce(row);
  }

  async stop(id: string): Promise<SessionProcess> {
    const row = this.row(id);
    const live = this.live.get(id);
    if (live?.state === ProcessState.Running) await this.terminate(live);
    return this.view(row);
  }

  async restart(id: string): Promise<SessionProcess> {
    const row = this.row(id);
    const live = this.live.get(id);
    if (live?.state === ProcessState.Running) await this.terminate(live, RESTART_GRACE_MS);
    await this.spawn(row);
    return this.announce(row);
  }

  /** Deletes a process; one that still runs is stopped first. */
  async remove(id: string): Promise<void> {
    const row = this.row(id);
    const live = this.live.get(id);
    if (live?.state === ProcessState.Running) await this.terminate(live);
    this.live.delete(id);
    for (const socket of this.sockets.get(id) ?? []) socket.close();
    this.sockets.delete(id);
    await this.history.remove(id);
    this.store.write((tx, emit) => {
      tx.delete(sessionProcesses).where(eq(sessionProcesses.id, id)).run();
      emit('process.removed', { session_id: row.sessionId, process_id: id });
    });
    this.serversChanged(row.sessionId);
  }

  has(id: string): boolean {
    return (
      this.store.db
        .select({ id: sessionProcesses.id })
        .from(sessionProcesses)
        .where(eq(sessionProcesses.id, id))
        .get() !== undefined
    );
  }

  /**
   * Sends the replay buffer, then what the process prints. A process that has not run since the daemon started sends
   * the output it kept from before. The first viewer after a time with none also gets the queries the program sent
   * meanwhile, so a program that asked its terminal something hears back.
   */
  attach(id: string, socket: WebSocket): void {
    const set = this.sockets.get(id) ?? new Set<WebSocket>();
    this.sockets.set(id, set);
    set.add(socket);
    socket.on('close', () => set.delete(socket));
    const live = this.live.get(id);
    if (!live) {
      void this.history.read(id).then((kept) => {
        if (kept && !this.live.has(id)) this.sendTo(socket, { type: 'output', data: maskSecrets(kept) });
      });
      return;
    }
    this.flush(id, live);
    // A secret first masked after the output came is masked here too.
    if (live.replay) this.sendTo(socket, { type: 'output', data: maskSecrets(live.replay) });
    if (live.state !== ProcessState.Running) this.sendTo(socket, { type: 'exit', code: live.exitCode });
    else if (live.queries.length > 0) {
      this.sendTo(socket, { type: 'output', data: live.queries.join('') });
      live.queries = [];
    }
  }

  /**
   * Forgets the output kept for the process and tells every viewer to clear its screen. A shell waiting at its prompt
   * draws the prompt again, so the next viewer sees it.
   */
  clear(id: string): void {
    const live = this.live.get(id);
    if (live) {
      this.flush(id, live, true);
      live.replay = '';
      live.dirty = false;
    }
    void this.history.remove(id);
    this.broadcast(id, { type: 'clear' });
    if (live?.state === ProcessState.Running && live.interactive && live.busyWith === null) {
      live.pty.write(CLEAR_SCREEN);
    }
  }

  /**
   * Opens the first of `candidates` that is a file in the operator's editor, at its line. A relative path is read from
   * the folder the process works in now, as the shell is after `cd`; `~` is the home folder. Any file the operator can
   * read opens: the terminal could open it anyway.
   */
  async openFile(id: string, candidates: OpenTerminalFileBody['candidates']): Promise<void> {
    const row = this.row(id);
    const live = this.live.get(id);
    const cwd = (live?.state === ProcessState.Running ? await currentFolder(live.pid) : null) ?? row.folder;
    const session = this.supported(row.sessionId);
    const dir = this.handler(session).workingDir(session);
    // As the filesystem names them: `lsof` gives macOS's /private/var where the Session's folder may say /var.
    const workingDir = await realpath(dir).catch(() => dir);
    for (const candidate of candidates) {
      const named = path.resolve(cwd, candidate.path.replace(/^~(?=$|[\\/])/, homedir()));
      const file = await realpath(named).catch(() => null);
      const isFile =
        file !== null &&
        (await stat(file).then(
          (info) => info.isFile(),
          () => false,
        ));
      if (file === null || !isFile) continue;
      const folder = inside(file, workingDir) ? workingDir : path.dirname(file);
      const at = candidate.line === undefined ? undefined : { line: candidate.line, column: candidate.column };
      await this.opener(folder, FolderTarget.Editor, file, at).catch(() => {
        throw new ApiError(502, ErrorCode.UpstreamFailed, 'Could not open the editor on this machine');
      });
      return;
    }
    throw new ApiError(404, ErrorCode.NotFound, `No such file: ${candidates[0]?.path ?? ''}`);
  }

  /** A program in the terminal asked `$BROWSER` to open `url`: the Session's pages open it in their Browser panel. */
  openUrl(id: string, url: string): void {
    const row = this.row(id);
    const parsed = URL.parse(url);
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      throw new ApiError(422, ErrorCode.UrlNotAllowed, 'Only http and https addresses open here');
    }
    this.store.emit('process.url_opened', { session_id: row.sessionId, process_id: id, url: parsed.href });
  }

  write(id: string, data: string): void {
    const live = this.live.get(id);
    if (live?.state === ProcessState.Running) live.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const live = this.live.get(id);
    if (live?.state === ProcessState.Running) live.pty.resize(cols, rows);
  }

  /**
   * What the folder can run: the Session's working folder, or an Opened Repo's. The Session Repo's Actions come first,
   * read from the worktree's `ops-console.json` each time the menu opens.
   */
  async scripts(sessionId: string, folder?: string): Promise<Scripts> {
    const session = this.supported(sessionId);
    const workingDir = await this.workingDir(session);
    const dir = this.folderFor(session, workingDir, folder);
    // The Run menu opens before a command starts: read the login environment now so the command skips the shell's start-up.
    this.loginEnv.warm(this.shell(), dir);
    const [found, actions] = await Promise.all([
      readScripts(dir),
      this.actions?.scriptsFor(session, dir) ?? Promise.resolve({ scripts: [], error: null }),
    ]);
    return {
      scripts: [...actions.scripts, ...found.scripts],
      ...(actions.error ? { action_error: actions.error } : {}),
    };
  }

  /** Stops every process of the Session whose Action stops on settle. */
  async stopOnSettle(sessionId: string): Promise<void> {
    const rows = this.store.db
      .select()
      .from(sessionProcesses)
      .where(and(eq(sessionProcesses.sessionId, sessionId), eq(sessionProcesses.stopOnSettle, true)))
      .all();
    await Promise.all(
      rows.map(async (row) => {
        const live = this.live.get(row.id);
        if (live?.state === ProcessState.Running) await this.terminate(live);
      }),
    );
  }

  /** The exit code once the process ends; null when it was stopped or is gone. */
  async exited(id: string): Promise<number | null> {
    const live = this.live.get(id);
    if (!live) return null;
    await live.exited;
    return live.exitCode;
  }

  /** The Session's processes the console started for the worktree, with their state, for the agent's note. */
  setupStates(sessionId: string): SessionProcess[] {
    return this.store.db
      .select()
      .from(sessionProcesses)
      .where(and(eq(sessionProcesses.sessionId, sessionId), eq(sessionProcesses.role, ActionRole.Setup)))
      .all()
      .map((row) => this.view(row));
  }

  private actions: ActionRunner | null = null;

  /** The Project file's Actions, which `ProjectScriptsService` runs; absent where it is not started. */
  setActionRunner(runner: ActionRunner): void {
    this.actions = runner;
  }

  /**
   * Stops the server on `port` when it is this Session's: one a Session process started, or one running in the
   * Session's folders. This reaches a server that outlived its process, such as one started with `nohup`. Any other
   * listener is 404, so the console never stops a process that is not the Session's.
   */
  async stopServer(sessionId: string, port: number): Promise<void> {
    const mine = (await this.localServers(sessionId)).find((server) => server.port === port && server.session_id);
    const listener = mine ? (await this.scanner.scan()).find((server) => server.port === port) : undefined;
    if (!mine || !listener) throw new ApiError(404, ErrorCode.NotFound, `no server of this Session on port ${port}`);
    // A server nobody owns may share a process group with things that are not the Session's: follow parents only.
    const family = descendantsOf(await processTable(), listener.pid);
    for (const pid of family) signal(pid, 'SIGTERM');
    const allGone = () => [...family].every((pid) => !isAlive(pid));
    if (!(await waitUntil(allGone, STOP_GRACE_MS))) {
      for (const pid of family) signal(pid, 'SIGKILL');
      await waitUntil(allGone, STOP_GRACE_MS);
    }
    this.serversChanged(sessionId);
  }

  /** The Session's servers on a loopback port: one a Session process started, or one running in the Session's folders. */
  async localServers(sessionId: string): Promise<LocalServer[]> {
    const session = this.supported(sessionId);
    const age = Math.min(SCAN_CACHE_MS, Date.now() - this.changedAt);
    const [listening, table, roots] = await Promise.all([
      this.scanner.scan(age),
      processTable(age),
      this.sessionRoots(session),
    ]);
    const families = [...this.live.entries()]
      .filter(([, live]) => live.sessionId === sessionId && live.state === ProcessState.Running)
      .map(([id, live]) => ({ id, pids: familyOf(table, live.pid) }));
    const servers: LocalServer[] = [];
    for (const server of listening) {
      if (server.process === AGENT_PROCESS) continue;
      const owner = families.find((family) => family.pids.has(server.pid));
      const inFolders = server.folder !== '' && roots.some((root) => inside(server.folder, root));
      if (!owner && !inFolders) continue;
      servers.push({
        port: server.port,
        process: server.process,
        folder: server.folder,
        session_id: sessionId,
        process_id: owner?.id ?? null,
      });
    }
    return servers.sort((a, b) => a.port - b.port);
  }

  startForAgent(sessionId: string, input: { name: string; command: string; folder?: string }): Promise<SessionProcess> {
    return this.start(sessionId, input, TabOpener.Agent);
  }

  /**
   * The last `lines` lines (up to 500) of a process's output, without terminal control codes: the output kept from
   * before the daemon restarted while it has not run since.
   */
  async outputOf(sessionId: string, name: string, lines: number): Promise<string> {
    const row = this.byName(sessionId, name);
    const live = this.live.get(row.id);
    if (live) this.flush(row.id, live, true);
    const output = live ? live.replay : maskSecrets(await this.history.read(row.id));
    const text = output.replace(ANSI, '').replaceAll('\r\n', '\n').trimEnd();
    const kept = text.split('\n').map((line) => line.split('\r').pop() ?? '');
    return kept.slice(-Math.min(Math.max(Math.trunc(lines), 1), MAX_OUTPUT_LINES)).join('\n');
  }

  stopByName(sessionId: string, name: string): Promise<SessionProcess> {
    return this.stop(this.byName(sessionId, name).id);
  }

  private supported(sessionId: string): SessionRow {
    const session = this.sessions.get(sessionId);
    if (!SUPPORTED_KINDS.includes(session.kind)) {
      throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'This Session has no terminals');
    }
    return session;
  }

  private handler(session: SessionRow) {
    const kind = this.kinds.get(session.kind);
    if (!kind) throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'This Session has no terminals');
    return kind;
  }

  private row(id: string): ProcessRow {
    const row = this.store.db.select().from(sessionProcesses).where(eq(sessionProcesses.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such process');
    return row;
  }

  private byName(sessionId: string, name: string): ProcessRow {
    const row = this.store.db
      .select()
      .from(sessionProcesses)
      .where(and(eq(sessionProcesses.sessionId, sessionId), eq(sessionProcesses.name, name)))
      .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, `no process named ${name}`);
    return row;
  }

  private shell(): string {
    return defaultShell();
  }

  private serversChanged(sessionId: string): void {
    this.changedAt = Date.now();
    this.store.emit('browser.servers_changed', { session_id: sessionId });
  }

  private view(row: ProcessRow): SessionProcess {
    const live = this.live.get(row.id);
    return {
      id: row.id,
      session_id: row.sessionId,
      name: row.name,
      command: row.command,
      folder: row.folder,
      state: live?.state ?? ProcessState.Stopped,
      exit_code: live?.exitCode ?? null,
      started_at: live?.startedAt ?? row.createdAt,
      started_by: row.startedBy === TabOpener.Agent ? TabOpener.Agent : TabOpener.Operator,
      action_id: row.actionId,
      role: row.role,
      preview_url: row.previewUrl,
      stop_on_settle: row.stopOnSettle,
      busy_with: live?.state === ProcessState.Running ? live.busyWith : null,
    };
  }

  /** Writes the kept output of each process that printed since the last write. */
  private async saveHistories(): Promise<void> {
    const due = [...this.live.entries()].filter(([, live]) => live.dirty);
    for (const [, live] of due) live.dirty = false;
    await Promise.all(due.map(([id, live]) => this.history.write(id, live.replay).catch(() => {})));
  }

  /** Tells the panels when a terminal's shell starts or ends a program in front, such as `vim` or a test run. */
  private watchBusy(): void {
    for (const [id, live] of this.live) {
      if (!live.interactive || live.state !== ProcessState.Running) continue;
      const front = path.basename(live.pty.process);
      const busyWith = front && front !== live.shellName ? front : null;
      if (busyWith === live.busyWith) continue;
      live.busyWith = busyWith;
      const row = this.store.db.select().from(sessionProcesses).where(eq(sessionProcesses.id, id)).get();
      if (row) this.store.emit('process.changed', { session_id: row.sessionId, process: this.view(row) });
    }
  }

  /** Tells the panels the process changed, and again when a server it started listens. */
  private announce(row: ProcessRow): SessionProcess {
    const process = this.view(row);
    this.store.emit('process.changed', { session_id: row.sessionId, process });
    this.serversChanged(row.sessionId);
    const live = this.live.get(row.id);
    // A shell the operator types in may start a server much later: the panel's slow poll finds that one.
    if (live && row.command) void this.watchListening(row, live);
    return process;
  }

  /** Asks the scanner often after a start, and tells the panels at the first listener under the process. */
  private async watchListening(row: ProcessRow, live: Live): Promise<void> {
    const until = Date.now() + LISTEN_WATCH_MS;
    while (Date.now() < until && !this.stopped) {
      const windows = process.platform === 'win32';
      await new Promise((resolve) => setTimeout(resolve, windows ? WINDOWS_LISTEN_POLL_MS : LISTEN_POLL_MS).unref());
      if (this.live.get(row.id) !== live || live.state !== ProcessState.Running) return;
      // On Windows a reading the panel just took serves here too, so a poll starts no PowerShell of its own.
      const listening = await this.scanner.scan(windows ? SCAN_CACHE_MS : 0).catch(() => []);
      const family = familyOf(await processTable(SCAN_CACHE_MS).catch(() => []), live.pid);
      if (listening.some((server) => family.has(server.pid))) {
        this.serversChanged(row.sessionId);
        return;
      }
    }
  }

  private uniqueName(sessionId: string, wanted: string): string {
    const taken = new Set(
      this.store.db
        .select({ name: sessionProcesses.name })
        .from(sessionProcesses)
        .where(eq(sessionProcesses.sessionId, sessionId))
        .all()
        .map((row) => row.name),
    );
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}-${n}`;
    return name;
  }

  /** The Session's working folder; a `repo` Session's worktree is made first when it is missing. */
  private async workingDir(session: SessionRow): Promise<string> {
    const kind = this.handler(session);
    const dir = kind.workingDir(session);
    if (
      !(await stat(dir).then(
        () => true,
        () => false,
      ))
    )
      await kind.prepare?.(session);
    return dir;
  }

  private openedRepoFolders(session: SessionRow): string[] {
    const ids = extraRepoIds(session);
    if (ids.length === 0) return [];
    const found = this.store.db
      .select({ id: repos.id, path: repos.path })
      .from(repos)
      .where(and(inArray(repos.id, ids), isNull(repos.removedAt)))
      .all();
    return found.map((repo) => this.kinds.openedRepoFolder(session, repo.id, repo.path));
  }

  /** `folder` when it is the working folder or an Opened Repo's; the working folder without one. */
  private folderFor(session: SessionRow, workingDir: string, folder?: string): string {
    if (folder === undefined) return workingDir;
    const wanted = path.resolve(folder);
    const allowed = [workingDir, ...this.openedRepoFolders(session)];
    if (!allowed.some((candidate) => path.resolve(candidate) === wanted)) {
      throw invalid("The folder must be the Session's working folder or an Opened Repo's");
    }
    return wanted;
  }

  /** Folders a server's own folder may sit in to count as the Session's, as the filesystem names them. */
  private async sessionRoots(session: SessionRow): Promise<string[]> {
    const roots = [
      this.handler(session).workingDir(session),
      ...this.openedRepoFolders(session),
      this.outputs.folder(session.id),
    ];
    return Promise.all(roots.map((root) => realpath(root).catch(() => root)));
  }

  /** The command line of a script the folder lists, by its id (`package.json:dev`); the client never sends the line. */
  private async scriptCommand(folder: string, script: string): Promise<string> {
    const found = (await readScripts(folder)).scripts.find((entry) => entry.id === script);
    if (!found) throw invalid(`The folder has no script ${script}`);
    return found.run;
  }

  private async spawn(row: ProcessRow): Promise<void> {
    const shell = this.shell();
    const [nodePty, login] = await Promise.all([loadPty(), row.command ? this.loginEnv.get(shell, row.folder) : null]);
    const bin = process.platform === 'win32' ? null : adminBin();
    // With the login environment read, the `sudo` folder goes first on its PATH; without, the shell puts it there.
    const ready =
      login && bin !== null
        ? { ...login, PATH: withAdminPath(login.PATH ?? ''), SUDO_ASKPASS: path.join(bin, 'askpass') }
        : login;
    const extra = actionEnv(row.env);
    const pty = nodePty.spawn(
      shell,
      shellArgs(row.command, ready, process.platform, bin === null ? null : { bin, shell }),
      {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        cwd: row.folder,
        env: {
          ...(ready ? { ...ready, SHELL: shell, TERM: 'xterm-256color', COLORTERM: 'truecolor' } : baseEnv(shell)),
          // Every OS: `ops-console browser open` finds its Session's Browser panel by it. `$BROWSER` is Linux's alone.
          [PROCESS_ID_VAR]: row.id,
          ...(this.browserScript === null ? {} : { BROWSER: this.browserScript }),
          ...extra,
        },
      },
    );
    let finished: () => void = () => {};
    const live: Live = {
      sessionId: row.sessionId,
      pty,
      pid: pty.pid,
      replay: '',
      state: ProcessState.Running,
      exitCode: null,
      startedAt: new Date().toISOString(),
      stopRequested: false,
      exited: new Promise<void>((resolve) => {
        finished = resolve;
      }),
      pending: '',
      masking: new SecretStream(),
      flushing: undefined,
      draining: undefined,
      interactive: row.command === '',
      shellName: path.basename(shell),
      busyWith: null,
      queries: [],
      dirty: false,
    };
    // A new run starts on an empty screen: the output kept from before goes.
    void this.history.remove(row.id);
    this.live.set(row.id, live);
    this.pids.mark(pty.pid, row.name);
    pty.onData((data) => {
      live.pending += data;
      live.flushing ??= setTimeout(() => this.flush(row.id, live), FLUSH_MS);
    });
    pty.onExit(({ exitCode, signal: killedBy }) => {
      this.pids.forget(pty.pid);
      this.flush(row.id, live, true);
      clearInterval(live.draining);
      live.busyWith = null;
      live.state = live.stopRequested ? ProcessState.Stopped : ProcessState.Exited;
      live.exitCode = live.stopRequested ? null : killedBy ? 128 + killedBy : exitCode;
      this.broadcast(row.id, { type: 'exit', code: live.exitCode });
      finished();
      // A Session that was deleted announces nothing.
      if (this.live.get(row.id) !== live) return;
      this.store.emit('process.changed', { session_id: row.sessionId, process: this.view(row) });
      this.serversChanged(row.sessionId);
    });
  }

  /**
   * Sends what the pty printed since the last send as one message, its secret values masked, and keeps it for a viewer
   * that opens late. `all` sends what masking holds back too: no more output follows, or a reader wants all of it.
   */
  private flush(id: string, live: Live, all = false): void {
    clearTimeout(live.flushing);
    live.flushing = undefined;
    const data = live.masking.push(live.pending) + (all ? live.masking.end() : '');
    live.pending = '';
    if (live.masking.holding) live.flushing = setTimeout(() => this.flush(id, live, live.pending === ''), HOLD_MS);
    if (!data) return;
    const { kept, queries } = splitQueries(data);
    live.replay += kept;
    live.dirty = true;
    // Trim in batches: slicing on every chunk copies the whole buffer for a process that prints a lot.
    if (live.replay.length > REPLAY_CHARS * 2) live.replay = live.replay.slice(-REPLAY_CHARS);
    if (queries.length > 0 && !this.sockets.get(id)?.size) live.queries = queueQueries(live.queries, queries);
    this.broadcast(id, { type: 'output', data });
    this.holdForSlowViewer(id, live);
  }

  /** A viewer with over 1 MB unsent pauses the process until every viewer has caught up. */
  private holdForSlowViewer(id: string, live: Live): void {
    const behind = () => [...(this.sockets.get(id) ?? [])].some((socket) => socket.bufferedAmount > MAX_BUFFERED);
    if (live.draining || live.state !== ProcessState.Running || !behind()) return;
    live.pty.pause();
    live.draining = setInterval(() => {
      if (behind()) return;
      clearInterval(live.draining);
      live.draining = undefined;
      if (live.state === ProcessState.Running) live.pty.resume();
    }, DRAIN_CHECK_MS);
  }

  /** SIGHUP to the shell, as a closing terminal sends it, and SIGTERM to what it started; SIGKILL to what is left after `graceMs`. */
  private async terminate(live: Live, graceMs = STOP_GRACE_MS): Promise<void> {
    if (live.state !== ProcessState.Running) return;
    live.stopRequested = true;
    if (process.platform === 'win32') {
      // Windows has no hangup or process groups. ConPTY's kill ends what is attached to the terminal; a child that left
      // it, such as one started detached, is found by its parent in the CIM table and ended too.
      const family = familyOf(await processTable().catch(() => []), live.pid);
      live.pty.kill();
      for (const pid of family) if (pid !== live.pid) signal(pid, 'SIGKILL');
      await live.exited;
      return;
    }
    const family = familyOf(await processTable(), live.pid);
    signal(live.pid, 'SIGHUP');
    for (const pid of family) if (pid !== live.pid) signal(pid, 'SIGTERM');
    const allGone = () => [...family].every((pid) => !isAlive(pid));
    if (!(await waitUntil(allGone, graceMs))) {
      for (const pid of familyOf(await processTable(), live.pid)) family.add(pid);
      for (const pid of family) signal(pid, 'SIGKILL');
      await waitUntil(allGone, STOP_GRACE_MS);
    }
    await live.exited;
  }

  /** A Session was deleted: its processes stop and are forgotten. */
  private async release(sessionId: string): Promise<void> {
    const mine = [...this.live.entries()].filter(([, live]) => live.sessionId === sessionId);
    for (const [id] of mine) {
      this.live.delete(id);
      for (const socket of this.sockets.get(id) ?? []) socket.close();
      this.sockets.delete(id);
      void this.history.remove(id);
    }
    await Promise.all(mine.map(([, live]) => this.terminate(live)));
    this.serversChanged(sessionId);
  }

  private broadcast(id: string, message: ProcessServerMessage): void {
    const sockets = this.sockets.get(id);
    if (!sockets?.size) return;
    const text = JSON.stringify(message);
    for (const socket of sockets) if (socket.readyState === socket.OPEN) socket.send(text);
  }

  private sendTo(socket: WebSocket, message: ProcessServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}
