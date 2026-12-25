import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Agent, type ImportAgent } from '@ops-console/shared';
import { maskSecrets } from '../secrets/secret-values';

/** Where each agent CLI keeps its conversations on this machine. */
export type CliFolders = { claude: string; codex: string };

/** A past conversation as its file tells it. */
export type FoundConversation = {
  agent: ImportAgent;
  id: string;
  /** The file holding it. */
  file: string;
  /** Under the CLI's own folder, so a copy goes to the same place in an account's folder. */
  relative: string;
  cwd: string;
  title: string;
  branch: string | null;
  startedAt: string | null;
  lastActiveAt: string;
};

/** Enough of a conversation's start to find its folder, branch and first prompt. */
const HEAD_BYTES = 256 * 1024;
/** Files read per agent at most, newest first, so a machine with years of history answers quickly. */
const MAX_FILES = 2000;
const TITLE_CHARS = 80;

/** The first `HEAD_BYTES` of a file, cut at its last whole line. */
async function head(file: string): Promise<string[]> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    if (bytesRead === HEAD_BYTES) lines.pop();
    return lines.filter((line) => line.trim() !== '');
  } finally {
    await handle.close();
  }
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A prompt's first line, cut to fit a title; null for text the CLI adds itself (`<command-name>`, context blocks). */
export function titleOf(text: string | null): string | null {
  if (text === null) return null;
  const trimmed = maskSecrets(text).trim();
  if (trimmed === '' || trimmed.startsWith('<') || trimmed.startsWith('Caveat:')) return null;
  const line = trimmed.split('\n', 1)[0]?.trim() ?? '';
  if (line === '') return null;
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1).trimEnd()}…` : line;
}

/** The text of a message's content: a string, or the text parts of a list. */
function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (typeof part !== 'object' || part === null) continue;
    const text = str((part as Record<string, unknown>).text);
    if (text !== null && titleOf(text) !== null) return text;
  }
  return null;
}

/** Claude Code's transcript: `cwd`, `gitBranch` and `sessionId` on each entry, a `summary` line once named. */
export function readClaudeHead(
  lines: string[],
): Omit<FoundConversation, 'agent' | 'file' | 'relative' | 'lastActiveAt'> | null {
  let cwd: string | null = null;
  let id: string | null = null;
  let branch: string | null = null;
  let startedAt: string | null = null;
  let prompt: string | null = null;
  let summary: string | null = null;
  for (const line of lines) {
    const entry = parse(line);
    if (entry === null) continue;
    if (entry.type === 'summary' || entry.type === 'custom-title' || entry.type === 'ai-title') {
      summary ??= str(entry.summary) ?? str(entry.customTitle) ?? str(entry.aiTitle) ?? str(entry.title);
      continue;
    }
    if (entry.isSidechain === true) continue;
    cwd ??= str(entry.cwd);
    id ??= str(entry.sessionId);
    branch ??= str(entry.gitBranch);
    startedAt ??= str(entry.timestamp);
    if (prompt === null && entry.type === 'user' && entry.isMeta !== true) {
      const message = entry.message as Record<string, unknown> | undefined;
      prompt = titleOf(textOf(message?.content));
    }
  }
  if (cwd === null || id === null || prompt === null) return null;
  return { id, cwd, title: titleOf(summary) ?? prompt, branch: branch === 'HEAD' ? null : branch, startedAt };
}

/** Codex's rollout: a `session_meta` line first, then the items; the first user message names it. */
export function readCodexHead(
  lines: string[],
): Omit<FoundConversation, 'agent' | 'file' | 'relative' | 'lastActiveAt'> | null {
  let cwd: string | null = null;
  let id: string | null = null;
  let branch: string | null = null;
  let startedAt: string | null = null;
  let prompt: string | null = null;
  for (const line of lines) {
    const entry = parse(line);
    if (entry === null) continue;
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    if (entry.type === 'session_meta') {
      id ??= str(payload.id);
      cwd ??= str(payload.cwd);
      startedAt ??= str(payload.timestamp) ?? str(entry.timestamp);
      const git = payload.git as Record<string, unknown> | undefined;
      branch ??= str(git?.branch);
      continue;
    }
    if (prompt !== null) continue;
    if (entry.type === 'response_item' && payload.type === 'message' && payload.role === 'user') {
      prompt = titleOf(textOf(payload.content));
    } else if (entry.type === 'event_msg' && payload.type === 'user_message') {
      prompt = titleOf(str(payload.message));
    }
  }
  if (cwd === null || id === null || prompt === null) return null;
  return { id, cwd, title: prompt, branch, startedAt };
}

/** Every `.jsonl` file under `folder`, `depth` levels down at most, with its change time. */
async function jsonlFiles(folder: string, depth: number): Promise<{ file: string; mtimeMs: number }[]> {
  const found: { file: string; mtimeMs: number }[] = [];
  const walk = async (dir: string, left: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && left > 0) await walk(full, left - 1);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const info = await stat(full).catch(() => null);
        if (info !== null) found.push({ file: full, mtimeMs: info.mtimeMs });
      }
    }
  };
  await walk(folder, depth);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES);
}

export const folderExists = (folder: string) =>
  stat(folder).then(
    (info) => info.isDirectory(),
    () => false,
  );

/**
 * Reads the conversations each agent CLI kept: Claude Code's transcripts under `projects/<key>/` (its subagents' files in
 * `<id>/` are left out), Codex's rollouts under `sessions/<year>/<month>/<day>/`. Nothing is changed.
 */
export async function findConversations(folders: CliFolders): Promise<FoundConversation[]> {
  const found: FoundConversation[] = [];
  const claudeRoot = path.join(folders.claude, 'projects');
  for (const { file, mtimeMs } of await jsonlFiles(claudeRoot, 1)) {
    const read = readClaudeHead(await head(file).catch(() => []));
    if (read === null) continue;
    const relative = path.relative(folders.claude, file);
    found.push({ agent: Agent.Claude, file, relative, lastActiveAt: new Date(mtimeMs).toISOString(), ...read });
  }
  const codexRoot = path.join(folders.codex, 'sessions');
  for (const { file, mtimeMs } of await jsonlFiles(codexRoot, 3)) {
    if (!path.basename(file).startsWith('rollout-')) continue;
    const read = readCodexHead(await head(file).catch(() => []));
    if (read === null) continue;
    const relative = path.relative(folders.codex, file);
    found.push({ agent: Agent.Codex, file, relative, lastActiveAt: new Date(mtimeMs).toISOString(), ...read });
  }
  return found;
}
