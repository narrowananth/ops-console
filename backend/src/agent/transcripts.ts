import { cp, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getSessionMessages, type SessionStore, type SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Message } from '@ops-console/shared';
import { autoMemoryRestores, isAutoMemoryPath, undoAutoMemoryWrites } from './claude-auto-memory';
import { withBackgroundOutput } from './claude-tasks';
import { type ServerLabel, toMessages } from './parts';
import { ToolImages } from './tool-images';

/** The folder name Claude Code files a working directory's transcripts under. */
const projectKey = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-');

/** A transcript step this slow gets a log line. The parse steps hold the daemon's one thread throughout. */
const SLOW_PARSE_MS = 100;

/** Parsed transcripts kept for the next read, by the size of their files: a Session read often is read again. */
const CACHE_BYTES = 96 * 1024 * 1024;

/** The last bytes of what was parsed, to tell an appended file from a replaced one. */
const TAIL_BYTES = 64;

/** What a transcript's file looked like when it was last read, and what was parsed from it. */
type Parsed = {
  file: string;
  size: number;
  mtimeMs: number;
  /** Bytes parsed so far: up to the last newline. */
  offset: number;
  tail: Buffer;
  lines: SessionStoreEntry[];
  /** The file ends in a line with no newline yet, which is parsed on each read and not kept. */
  partial: boolean;
  /** The SDK's chained entries for this file; empty of meaning while `partial`. */
  chained: unknown[] | null;
  /** The entries before the last compaction, which a file that only grew keeps. */
  earlier: { boundary: string; entries: unknown[] } | null;
  /** `toMessages` of `chained` for one `skip` and `label`. */
  messages: { entries: unknown[]; skipped: number; label: ServerLabel | null; value: Message[] } | null;
};

const sameFile = (cached: Parsed, file: string, info: { size: number; mtimeMs: number }) =>
  cached.file === file && cached.size === info.size && cached.mtimeMs === info.mtimeMs;

function parseOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A transcript line as an object; null when it is not one. */
function entryOf(line: string): Record<string, unknown> | null {
  const value = parseOrNull(line);
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/** The entry an entry follows: its parent, or across a compaction the one before the summary. */
function parentOf(entry: Record<string, unknown> | null | undefined): unknown {
  return entry?.parentUuid ?? entry?.logicalParentUuid;
}

/**
 * Where the compaction the conversation goes on from sits in `lines`: the boundary the last of `entries` leads back to.
 * -1 when it leads to the conversation's start. A parent is always written before the entry that follows it.
 */
function boundaryBefore(lines: SessionStoreEntry[], entries: unknown[]): number {
  let wanted = (entries.at(-1) as { uuid?: unknown } | undefined)?.uuid;
  for (let at = lines.length - 1; at >= 0 && typeof wanted === 'string'; at--) {
    const line = lines[at] as Record<string, unknown>;
    if (line.uuid !== wanted) continue;
    if (line.type === 'system' && line.subtype === 'compact_boundary') return at;
    wanted = line.parentUuid;
  }
  return -1;
}

/** `earlier` then `later`. A message a compaction kept is in both, and stays where it was said. */
function joined(earlier: unknown[], later: unknown[]): unknown[] {
  const idOf = (entry: unknown) => (entry as { uuid?: unknown }).uuid;
  const said = new Set(earlier.map(idOf));
  return [...earlier, ...later.filter((entry) => !said.has(idOf(entry)))];
}

/**
 * The lines before the entry `uuid` that lead to it, in file order: lines of no entry (titles, file snapshots) and the
 * entries on its chain of parents. A branch an edit left behind is dropped, so it cannot become the conversation's end.
 */
function linesLeadingTo(lines: string[], uuid: string): string[] {
  const entries = lines.map(entryOf);
  const at = entries.findIndex((entry) => entry?.uuid === uuid);
  if (at < 0) throw new Error(`entry ${uuid} is not in the transcript`);
  const byId = new Map(
    entries.slice(0, at).flatMap((entry) => (typeof entry?.uuid === 'string' ? [[entry.uuid, entry] as const] : [])),
  );
  const chain = new Set<string>();
  for (let parent = parentOf(entries[at]); typeof parent === 'string' && !chain.has(parent); ) {
    chain.add(parent);
    parent = parentOf(byId.get(parent));
  }
  return lines.slice(0, at).filter((_, index) => {
    const id = entries[index]?.uuid;
    return typeof id !== 'string' || chain.has(id);
  });
}

/** Writes `lines` as a transcript under a new SDK session id in `folder`, each entry moved to it, and gives the id. */
async function writeCopy(folder: string, lines: string[]): Promise<string> {
  const id = crypto.randomUUID();
  const moved = lines.map((line) => {
    const entry = entryOf(line);
    return entry && 'sessionId' in entry ? JSON.stringify({ ...entry, sessionId: id }) : line;
  });
  await writeFile(path.join(folder, `${id}.jsonl`), `${moved.join('\n')}\n`);
  return id;
}

/**
 * Claude Code keeps a Session's transcript at `<config dir>/projects/<project key>/<sdk session id>.jsonl`.
 * The console stores no messages; it reads and moves these files.
 */
@Injectable()
export class Transcripts {
  private readonly logger = new Logger('transcripts');

  constructor(@Optional() @Inject(ToolImages) private readonly images?: ToolImages) {}
  /** By account folder and SDK session id, least recently read first. */
  private readonly parsed = new Map<string, Parsed>();
  /** Where each conversation was last found, so a read looks there first. */
  private readonly found = new Map<string, string>();

  /** Logs a slow step, with the file size where known, to set against the daemon's stall warnings. */
  private warnSlow(what: string, sdkSessionId: string, started: number, bytes?: number): void {
    const ms = Math.round(performance.now() - started);
    if (ms < SLOW_PARSE_MS) return;
    const size = bytes === undefined ? '' : ` (${Math.round(bytes / 1024)} KB)`;
    this.logger.warn(`${what} of session ${sdkSessionId} took ${ms} ms${size}`);
  }

  /**
   * Entries from the transcript in `configDir`, chained by the SDK, from the conversation's start; empty when the
   * transcript is gone. The SDK gives only what follows the last compaction, so each part before one is read too.
   */
  async read(sdkSessionId: string, workingDir: string, configDir: string): Promise<unknown[]> {
    const started = performance.now();
    const cacheKey = `${configDir}\0${sdkSessionId}`;
    // A file that has not changed since the last read has the same entries.
    const hit = this.parsed.get(cacheKey);
    if (hit?.chained) {
      const key = await this.find(sdkSessionId, configDir, workingDir);
      const file = key === null ? null : path.join(configDir, 'projects', key, `${sdkSessionId}.jsonl`);
      const info = file === null ? null : await stat(file).catch(() => null);
      if (file !== null && info !== null && this.parsed.get(cacheKey) === hit && sameFile(hit, file, info)) {
        this.touch(cacheKey, hit);
        return hit.chained;
      }
    }
    // A store reading `configDir` keeps the read on this account: the SDK's own reader uses this process's
    // `CLAUDE_CONFIG_DIR`, which is the same for every account. It finds the file by session id, so a working
    // directory reached through a symlink still finds its transcript.
    let lines: SessionStoreEntry[] = [];
    const store: SessionStore = {
      append: async () => {},
      load: async (key) => {
        const projectKey = await this.find(key.sessionId, configDir, workingDir);
        if (projectKey === null) return null;
        lines = await this.lines(cacheKey, path.join(configDir, 'projects', projectKey, `${key.sessionId}.jsonl`));
        return lines;
      },
    };
    // Whole read, file I/O included; the SDK also chains the parsed entries on this thread.
    const recent = await getSessionMessages(sdkSessionId, { dir: workingDir, sessionStore: store });
    const now = this.parsed.get(cacheKey);
    const at = boundaryBefore(lines, recent);
    let entries: unknown[] = recent;
    if (at >= 0) {
      const boundary = String(lines[at]?.uuid);
      const kept = now?.earlier?.boundary === boundary ? now.earlier : null;
      const earlier = kept?.entries ?? (await this.beforeCompaction(sdkSessionId, workingDir, lines.slice(0, at)));
      if (now) now.earlier = { boundary, entries: earlier };
      entries = joined(earlier, recent);
    }
    if (now && !now.partial) now.chained = entries;
    this.warnSlow('reading the transcript', sdkSessionId, started);
    return entries;
  }

  /** The entries of `lines`, the part of a transcript before a compaction, and of each part before an earlier one. */
  private async beforeCompaction(
    sdkSessionId: string,
    workingDir: string,
    lines: SessionStoreEntry[],
  ): Promise<unknown[]> {
    const parts: unknown[][] = [];
    for (let left = lines; left.length > 0; ) {
      const part = left;
      const store: SessionStore = { append: async () => {}, load: async () => part };
      const entries = await getSessionMessages(sdkSessionId, { dir: workingDir, sessionStore: store });
      parts.unshift(entries);
      left = part.slice(0, Math.max(0, boundaryBefore(part, entries)));
    }
    return parts.reduce(joined, []);
  }

  /**
   * The transcript as messages, oldest first. The result is kept for as long as the file, `skip` and `label` stay the
   * same, so callers must not change it.
   */
  async messages(
    sdkSessionId: string,
    workingDir: string,
    configDir: string,
    skip: ReadonlySet<string> | undefined,
    label: ServerLabel | null | undefined,
  ): Promise<Message[]> {
    const entries = await this.read(sdkSessionId, workingDir, configDir);
    const parsed = this.parsed.get(`${configDir}\0${sdkSessionId}`);
    const skipped = skip?.size ?? 0;
    const kept = parsed?.messages;
    if (kept && kept.entries === entries && kept.skipped === skipped && kept.label === (label ?? null))
      return withBackgroundOutput(kept.value, sdkSessionId);
    const value = toMessages(entries, skip, label, this.images?.keep);
    if (parsed) parsed.messages = { entries, skipped, label: label ?? null, value };
    // A background shell's output lives in its own file, which may grow after the transcript last changed.
    return withBackgroundOutput(value, sdkSessionId);
  }

  /**
   * The parsed lines of `file`. A file that only grew is parsed from where the last read stopped; one that shrank or
   * whose earlier bytes changed is parsed again from the start.
   */
  private async lines(cacheKey: string, file: string): Promise<SessionStoreEntry[]> {
    const info = await stat(file);
    let cached = this.parsed.get(cacheKey);
    if (cached && !cached.partial && sameFile(cached, file, info)) {
      this.touch(cacheKey, cached);
      return cached.lines;
    }
    const started = performance.now();
    const handle = await open(file, 'r');
    try {
      if (cached && (cached.file !== file || info.size < cached.offset || !(await this.sameTail(handle, cached)))) {
        cached = undefined;
      }
      const from = cached?.offset ?? 0;
      const buffer = Buffer.alloc(Math.max(0, info.size - from));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
      const read = buffer.subarray(0, bytesRead);
      const end = read.lastIndexOf(0x0a) + 1;
      const lines = [...(cached?.lines ?? [])];
      for (const line of read.toString('utf8', 0, end).split('\n'))
        if (line.trim()) lines.push(JSON.parse(line) as SessionStoreEntry);
      // A last line with no newline yet may be cut mid-write: it counts once it parses, and is parsed again next read.
      const rest = read.toString('utf8', end).trim();
      const last = rest ? (parseOrNull(rest) as SessionStoreEntry | null) : null;
      this.touch(cacheKey, {
        file,
        size: info.size,
        mtimeMs: info.mtimeMs,
        offset: from + end,
        tail: Buffer.from(read.subarray(Math.max(0, end - TAIL_BYTES), end)),
        lines,
        partial: rest !== '',
        chained: null,
        earlier: cached?.earlier ?? null,
        messages: null,
      });
      this.warnSlow('parsing the transcript', cacheKey.split('\0')[1] ?? '', started, bytesRead);
      return last === null ? lines : [...lines, last];
    } finally {
      await handle.close();
    }
  }

  /** Marks the entry as the most recently read and drops the oldest ones past the budget. */
  private touch(cacheKey: string, entry: Parsed): void {
    this.parsed.delete(cacheKey);
    this.parsed.set(cacheKey, entry);
    let total = 0;
    for (const kept of this.parsed.values()) total += kept.size;
    for (const [key, kept] of this.parsed) {
      if (total <= CACHE_BYTES || this.parsed.size <= 1) return;
      total -= kept.size;
      this.parsed.delete(key);
    }
  }

  /** Whether the bytes before `cached.offset` are still the ones that were parsed. */
  private async sameTail(handle: Awaited<ReturnType<typeof open>>, cached: Parsed): Promise<boolean> {
    const tail = Buffer.alloc(cached.tail.length);
    await handle.read(tail, 0, tail.length, cached.offset - tail.length);
    return tail.equals(cached.tail);
  }

  /**
   * What one subagent of the conversation said and did, oldest first: its own transcript, which Claude Code keeps
   * beside the conversation's (`<sdk session id>/subagents/agent-<id>.jsonl`). Null when there is none.
   */
  async subagentMessages(
    sdkSessionId: string,
    configDir: string,
    agentId: string,
    label: ServerLabel | null | undefined,
  ): Promise<Message[] | null> {
    if (!/^[A-Za-z0-9_-]+$/.test(agentId)) return null;
    const key = await this.find(sdkSessionId, configDir);
    if (key === null) return null;
    const file = path.join(configDir, 'projects', key, sdkSessionId, 'subagents', `agent-${agentId}.jsonl`);
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return null;
    // The subagent's own entries are its main line; the fields `toMessages` reads take the SDK's names.
    const entries = text.split('\n').flatMap((line) => {
      const entry = entryOf(line);
      if (entry === null || (entry.type !== 'user' && entry.type !== 'assistant')) return [];
      return [
        {
          type: entry.type,
          uuid: entry.uuid,
          message: entry.message,
          parent_tool_use_id: null,
          timestamp: entry.timestamp,
          is_meta: entry.isMeta === true,
          isCompactSummary: entry.isCompactSummary === true,
        },
      ];
    });
    return toMessages(entries, undefined, label);
  }

  /** The newest name Claude Code gave the conversation (`ai-title` entries); null when it has not named it yet. */
  async aiTitle(sdkSessionId: string, configDir: string): Promise<string | null> {
    const key = await this.find(sdkSessionId, configDir);
    if (key === null) return null;
    const text = await readFile(path.join(configDir, 'projects', key, `${sdkSessionId}.jsonl`), 'utf8');
    const started = performance.now();
    let title: string | null = null;
    for (const line of text.split('\n')) {
      if (!line.includes('"ai-title"')) continue;
      try {
        const entry = JSON.parse(line) as { type?: unknown; aiTitle?: unknown };
        if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string' && entry.aiTitle.trim()) {
          title = entry.aiTitle.trim();
        }
      } catch {
        // A line cut mid-write is read on the next try.
      }
    }
    this.warnSlow('scanning the transcript for its title', sdkSessionId, started, text.length);
    return title;
  }

  /** When the transcript in `configDir` last changed, in ms; `null` when it is not there. */
  async modifiedAt(sdkSessionId: string, configDir: string): Promise<number | null> {
    const key = await this.find(sdkSessionId, configDir);
    if (key === null) return null;
    return stat(path.join(configDir, 'projects', key, `${sdkSessionId}.jsonl`)).then(
      (entry) => entry.mtimeMs,
      () => null,
    );
  }

  async exists(sdkSessionId: string, configDir: string): Promise<boolean> {
    return (await this.find(sdkSessionId, configDir)) !== null;
  }

  /**
   * Writes a new transcript holding the conversation up to the end of the agent response `messageId` (the lines before
   * the next message of the operator), under a new SDK session id, next to the source. The new id is what a Session
   * resumes. Null when the transcript or the message is not there.
   */
  async fork(
    sdkSessionId: string,
    workingDir: string,
    configDir: string,
    messageId: string,
    label: ServerLabel | null | undefined,
  ): Promise<string | null> {
    const projectKey = await this.find(sdkSessionId, configDir, workingDir);
    if (projectKey === null) return null;
    const messages = toMessages(await this.read(sdkSessionId, workingDir, configDir), undefined, label);
    const at = messages.findIndex((message) => message.id === messageId && message.role === 'agent');
    if (at < 0) return null;
    const next = messages.slice(at + 1).find((message) => message.role === 'user');
    const folder = path.join(configDir, 'projects', projectKey);
    const lines = (await readFile(path.join(folder, `${sdkSessionId}.jsonl`), 'utf8')).split('\n').filter(Boolean);
    const cut = next === undefined ? lines.length : lines.findIndex((line) => entryOf(line)?.uuid === next.id);
    return writeCopy(folder, lines.slice(0, cut < 0 ? lines.length : cut));
  }

  /**
   * Writes a new transcript holding the conversation before the entry `uuid`, under a new SDK session id, next to the
   * source, and gives the id. Branches an earlier edit left in the file are not carried. Null when nothing comes before
   * the entry: the next run starts the conversation anew.
   */
  async cutBefore(sdkSessionId: string, workingDir: string, configDir: string, uuid: string): Promise<string | null> {
    const projectKey = await this.find(sdkSessionId, configDir, workingDir);
    if (projectKey === null) return null;
    const folder = path.join(configDir, 'projects', projectKey);
    const lines = (await readFile(path.join(folder, `${sdkSessionId}.jsonl`), 'utf8')).split('\n').filter(Boolean);
    const kept = linesLeadingTo(lines, uuid);
    if (!kept.some((line) => typeof entryOf(line)?.uuid === 'string')) return null;
    return writeCopy(folder, kept);
  }

  /**
   * Undoes the Claude auto-memory writes of the turns a rewind to just before `uuid` takes away: memory lives outside
   * the Session's folder and every later Session reads it. A file another Session changed since is left alone. Gives
   * the files put back; a failure is logged, never thrown, so the rewind goes on.
   */
  async undoAutoMemory(sdkSessionId: string, workingDir: string, configDir: string, uuid: string): Promise<string[]> {
    try {
      const projectKey = await this.find(sdkSessionId, configDir, workingDir);
      if (projectKey === null) return [];
      const projects = path.join(configDir, 'projects');
      const lines = (await readFile(path.join(projects, projectKey, `${sdkSessionId}.jsonl`), 'utf8'))
        .split('\n')
        .filter(Boolean);
      return await undoAutoMemoryWrites(autoMemoryRestores(lines, uuid, (file) => isAutoMemoryPath(projects, file)));
    } catch (error) {
      this.logger.warn(`auto-memory was not rolled back: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Replaces every `from` in the transcript with `to`, as written in its JSON lines, so a fork's messages name the fork's
   * own copies of files. Nothing happens when the transcript is not there.
   */
  async replaceText(
    sdkSessionId: string,
    workingDir: string,
    configDir: string,
    from: string,
    to: string,
  ): Promise<void> {
    const projectKey = await this.find(sdkSessionId, configDir, workingDir);
    if (projectKey === null) return;
    const file = path.join(configDir, 'projects', projectKey, `${sdkSessionId}.jsonl`);
    // A Windows path is written with its backslashes doubled inside JSON strings.
    const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
    const text = await readFile(file, 'utf8');
    const replaced = text.split(inJson(from)).join(inJson(to));
    if (replaced !== text) await writeFile(file, replaced);
  }

  /** Copies the transcript, and its folder of subagent files when there is one, into another config dir. */
  async copy(sdkSessionId: string, fromConfigDir: string, toConfigDir: string): Promise<void> {
    const projectKey = await this.find(sdkSessionId, fromConfigDir);
    if (projectKey === null) return;
    const from = path.join(fromConfigDir, 'projects', projectKey);
    const to = path.join(toConfigDir, 'projects', projectKey);
    await cp(path.join(from, `${sdkSessionId}.jsonl`), path.join(to, `${sdkSessionId}.jsonl`));
    const folder = path.join(from, sdkSessionId);
    if (
      await stat(folder).then(
        (entry) => entry.isDirectory(),
        () => false,
      )
    ) {
      await cp(folder, path.join(to, sdkSessionId), { recursive: true });
    }
  }

  /**
   * Copies the transcript under the project folder Claude Code reads for `cwd`, when it sits under another one. A
   * conversation begun in a Verification's scratch copy then resumes in the checkout.
   */
  async place(sdkSessionId: string, configDir: string, cwd: string): Promise<void> {
    const from = await this.find(sdkSessionId, configDir);
    if (from === null) return;
    const real = await realpath(cwd).catch(() => cwd);
    for (const key of new Set([projectKey(cwd), projectKey(real)])) {
      if (key === from) continue;
      const source = path.join(configDir, 'projects', from);
      const target = path.join(configDir, 'projects', key);
      await cp(path.join(source, `${sdkSessionId}.jsonl`), path.join(target, `${sdkSessionId}.jsonl`));
    }
  }

  /**
   * The project folder holding the conversation's newest copy. With a `workingDir`, which a read has, the folders
   * where the conversation was found before and under the working directory's own key come first, and the full scan
   * runs only when neither has it. Without one, which a move has, every folder is looked at.
   */
  private async find(sdkSessionId: string, configDir: string, workingDir?: string): Promise<string | null> {
    const projects = path.join(configDir, 'projects');
    const cacheKey = `${configDir}\0${sdkSessionId}`;
    const mtimeOf = (key: string) =>
      stat(path.join(projects, key, `${sdkSessionId}.jsonl`)).then(
        (entry) => entry.mtimeMs,
        () => null,
      );
    // A conversation moved between folders has a copy in each; the one written last is current.
    const newest = async (keys: Iterable<string>) => {
      let best: { key: string; at: number } | null = null;
      for (const key of keys) {
        const at = await mtimeOf(key);
        if (at !== null && (best === null || at > best.at)) best = { key, at };
      }
      return best?.key ?? null;
    };
    const remembered = this.found.get(cacheKey);
    let key = workingDir ? await newest(new Set([...(remembered ? [remembered] : []), projectKey(workingDir)])) : null;
    if (key === null) {
      const keys = await readdir(projects).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      key = await newest(keys);
    }
    if (key === null) this.found.delete(cacheKey);
    else this.found.set(cacheKey, key);
    return key;
  }

  /** Deletes the conversation's transcript, and its folder of subagent files, from each config dir. */
  async remove(sdkSessionId: string, configDirs: string[]): Promise<void> {
    for (const configDir of configDirs) {
      const projects = path.join(configDir, 'projects');
      const keys = await readdir(projects).catch(() => []);
      for (const key of keys) {
        await rm(path.join(projects, key, `${sdkSessionId}.jsonl`), { force: true });
        await rm(path.join(projects, key, sdkSessionId), { recursive: true, force: true });
      }
      this.parsed.delete(`${configDir}\0${sdkSessionId}`);
      this.found.delete(`${configDir}\0${sdkSessionId}`);
    }
  }

  /** Deletes transcripts that no Session holds and that nothing wrote for `olderThanMs`. Returns how many went. */
  async sweep(configDirs: string[], held: ReadonlySet<string>, olderThanMs: number): Promise<number> {
    const before = Date.now() - olderThanMs;
    let removed = 0;
    for (const configDir of configDirs) {
      const projects = path.join(configDir, 'projects');
      for (const key of await readdir(projects).catch(() => [])) {
        for (const name of await readdir(path.join(projects, key)).catch(() => [])) {
          if (!name.endsWith('.jsonl') || held.has(name.slice(0, -'.jsonl'.length))) continue;
          const file = path.join(projects, key, name);
          const info = await stat(file).catch(() => null);
          if (info === null || info.mtimeMs > before) continue;
          const id = name.slice(0, -'.jsonl'.length);
          await rm(file, { force: true });
          await rm(path.join(projects, key, id), { recursive: true, force: true });
          this.parsed.delete(`${configDir}\0${id}`);
          this.found.delete(`${configDir}\0${id}`);
          removed++;
        }
      }
    }
    return removed;
  }
}
