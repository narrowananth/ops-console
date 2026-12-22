import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, existsSync, openSync, readSync, statSync } from 'node:fs';
import { cp, mkdir, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ATTACHMENT_MAX_BYTES, type Attachment, ErrorCode } from '@ops-console/shared';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { imageTypeOf } from '../common/image-type';
import type { ServedFile } from '../common/serve-file';
import { DOCUMENT_EXTENSIONS, documentText } from './document-text';

/**
 * A saved file's name: the SHA-256 of its bytes (a uuid for files saved before) and the operator's extension. The same
 * file attached twice to one Session is kept once.
 */
const SAVED = /^(?:[0-9a-f]{64}|[0-9a-f-]{36})(\.[A-Za-z0-9]{1,16})?$/;
/** An upload still coming in: a hidden name the read route never serves. */
const PENDING = '.part';
/** An upload left half-written by a daemon that stopped goes after this long. */
const PENDING_TTL_MS = 60 * 60 * 1000;
/** Free disk an upload must leave behind, so attaching a video never fills the disk the database lives on. */
export const ATTACHMENT_DISK_HEADROOM = 512 * 1024 * 1024;

/** What a save may take: the file's most bytes and the free disk it must leave. Tests set small ones. */
export type SaveLimits = { maxBytes: number; headroom: number };
const LIMITS: SaveLimits = { maxBytes: ATTACHMENT_MAX_BYTES, headroom: ATTACHMENT_DISK_HEADROOM };

/** How the console shows a file: images, PDFs, video and audio as themselves, text as text, the rest as bytes. */
const TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
};
const TEXT = new Set([
  '.conf',
  '.css',
  '.csv',
  '.diff',
  '.go',
  '.ini',
  '.java',
  '.js',
  '.json',
  '.jsonl',
  '.jsx',
  '.kt',
  '.log',
  '.md',
  '.mjs',
  '.patch',
  '.py',
  '.rb',
  '.rs',
  '.scss',
  '.sh',
  '.sql',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
  '.tsv',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
]);

/** The media type the agent is told for a file, from its extension. A label only: nothing is served with it. */
const MEDIA_TYPES: Record<string, string> = {
  '.7z': 'application/x-7z-compressed',
  '.avi': 'video/x-msvideo',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.flac': 'audio/flac',
  '.gz': 'application/gzip',
  '.heic': 'image/heic',
  '.html': 'text/html',
  '.json': 'application/json',
  '.key': 'application/vnd.apple.keynote',
  '.m4v': 'video/x-m4v',
  '.md': 'text/markdown',
  '.mkv': 'video/x-matroska',
  '.epub': 'application/epub+zip',
  '.ipynb': 'application/x-ipynb+json',
  '.numbers': 'application/vnd.apple.numbers',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.pages': 'application/vnd.apple.pages',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rtf': 'application/rtf',
  '.svg': 'image/svg+xml',
  '.tar': 'application/x-tar',
  '.tgz': 'application/gzip',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
};

/** The type a message tells the agent for a file: a known extension, else plain text for text, else bytes. */
function mediaType(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return MEDIA_TYPES[ext] ?? TYPES[ext] ?? (TEXT.has(ext) ? 'text/plain' : 'application/octet-stream');
}

/** The type a file is served with: never one a browser renders as a page or runs (HTML, SVG). The viewer shows those in a sandbox. */
export function fileType(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return TYPES[ext] ?? (TEXT.has(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
}

/** The first bytes of a file, enough to tell an image's type. */
function headOf(file: string): Buffer {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * The type a saved file is served with. An image's type comes from its bytes: a `.png` holding a JPEG is served as
 * one, and a file named as an image that holds none is served as bytes.
 */
function servedType(file: string): string {
  const named = fileType(file);
  if (!named.startsWith('image/')) return named;
  return imageTypeOf(headOf(file)) ?? 'application/octet-stream';
}

/** The extension a saved file keeps: the operator's, when it is a plain one. */
const keptExtension = (name: string) => {
  const ext = path.extname(name);
  return /^\.[A-Za-z0-9]{1,16}$/.test(ext) ? ext : '';
};

const tooLarge = (name: string, max: number) =>
  new ApiError(
    413,
    ErrorCode.ValidationFailed,
    `${name} is larger than ${Math.round(max / 1024 / 1024)} MB: attach a smaller file`,
  );

/**
 * Saves `body` as `name` in `folder` under the hash of its bytes. Refused when it is empty, larger than the limit, or
 * would leave less free disk than the headroom; nothing is left behind then. `declared` is the size the sender gave,
 * checked before a byte is read.
 */
export async function saveAttachment(
  folder: string,
  name: string,
  body: Readable,
  declared: number | null,
  limits: SaveLimits = LIMITS,
): Promise<Attachment> {
  const shown = path.basename(name);
  if (declared !== null && declared > limits.maxBytes) throw tooLarge(shown, limits.maxBytes);
  await mkdir(folder, { recursive: true });
  const disk = await statfs(folder);
  if (disk.bavail * disk.bsize - (declared ?? 0) < limits.headroom) {
    throw new ApiError(
      507,
      ErrorCode.InvalidState,
      `Not enough free disk to attach ${shown}: free some space on the disk holding the console's data folder`,
    );
  }
  const pending = path.join(folder, `.${crypto.randomUUID()}${PENDING}`);
  const hash = createHash('sha256');
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > limits.maxBytes) return done(tooLarge(shown, limits.maxBytes));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(body, count, createWriteStream(pending));
    if (size === 0) throw new ApiError(400, ErrorCode.ValidationFailed, `${shown} is empty: nothing to attach`);
  } catch (error) {
    await rm(pending, { force: true });
    throw error;
  }
  const file = path.join(folder, `${hash.digest('hex')}${keptExtension(shown)}`);
  // The same bytes under the same extension are one file already: keep the one there.
  if (existsSync(file)) await rm(pending, { force: true });
  else await rename(pending, file);
  const saved: Attachment = { name: shown, path: file, size, type: imageTypeOf(headOf(file)) ?? mediaType(shown) };
  if (!DOCUMENT_EXTENSIONS.has(path.extname(file).toLowerCase())) return saved;
  // An agent reads text and pictures, not Office's zips: the document's words go in a file beside it.
  const text = await documentText(file);
  if (text === null) return saved;
  const textPath = `${file.slice(0, -path.extname(file).length)}.txt`;
  await writeFile(textPath, text);
  return { ...saved, text_path: textPath };
}

/**
 * Files the operator attaches to a Session's messages, one folder per Session under the data folder. The agent reads
 * them by path; each is saved under the hash of its bytes, so the operator's file name never picks where it goes and the
 * same file attached twice is kept once.
 */
@Injectable()
export class Attachments implements OnModuleInit {
  constructor(@Inject(DATA_DIR) private readonly dataDir: string) {}

  /** Clears uploads a daemon that stopped left half-written. */
  async onModuleInit(): Promise<void> {
    await this.sweepPending(Date.now() - PENDING_TTL_MS);
  }

  folder(sessionId: string): string {
    return path.join(this.dataDir, 'attachments', sessionId);
  }

  /** The Session's folder when it has attachments; a run lets the agent read there. */
  existingFolder(sessionId: string): string | null {
    const folder = this.folder(sessionId);
    return existsSync(folder) ? folder : null;
  }

  /** Saves an upload; `declared` is its Content-Length when the sender gave one. */
  save(sessionId: string, name: string, body: Readable, declared: number | null = null): Promise<Attachment> {
    return saveAttachment(this.folder(sessionId), name, body, declared);
  }

  /** Attaches a file already on this machine to the Session, as an upload of it would, under `name`. */
  async adopt(sessionId: string, file: string, name = path.basename(file)): Promise<Attachment> {
    const { size } = await stat(file);
    return saveAttachment(this.folder(sessionId), name, createReadStream(file), size);
  }

  /** Copies every file of one Session to another, as a fork does: the fork's messages name its own copies. */
  async copy(fromSessionId: string, toSessionId: string): Promise<void> {
    const from = this.folder(fromSessionId);
    if (!existsSync(from)) return;
    await cp(from, this.folder(toSessionId), {
      recursive: true,
      filter: (source) => !source.endsWith(PENDING),
    });
  }

  /** Deletes the Session's attached files with the Session, so nothing is left behind in the data folder. */
  async remove(sessionId: string): Promise<void> {
    await rm(this.folder(sessionId), { recursive: true, force: true });
  }

  /** Removes uploads still pending that were last written before `before` (epoch ms). */
  async sweepPending(before: number): Promise<void> {
    const root = path.join(this.dataDir, 'attachments');
    for (const session of await readdir(root).catch(() => [] as string[])) {
      const folder = path.join(root, session);
      for (const name of await readdir(folder).catch(() => [] as string[])) {
        if (!name.endsWith(PENDING)) continue;
        const file = path.join(folder, name);
        const info = await stat(file).catch(() => null);
        if (info && info.mtimeMs < before) await rm(file, { force: true });
      }
    }
  }

  /** A saved file of the Session's, to show the operator; a name not saved here is `not_found`. */
  read(sessionId: string, file: string): ServedFile {
    const full = path.join(this.folder(sessionId), file);
    if (!SAVED.test(file) || !existsSync(full)) throw new ApiError(404, ErrorCode.NotFound, 'No such attached file');
    const info = statSync(full);
    return {
      type: servedType(full),
      size: info.size,
      modifiedMs: info.mtimeMs,
      read: (range) => createReadStream(full, range),
    };
  }
}
