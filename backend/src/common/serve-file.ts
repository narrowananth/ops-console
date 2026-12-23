import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream';
import type { Request, Response } from 'express';
import { maskFile, masks } from '../secrets/masked-file';

/** A file a route sends: its type, size and change time, and its bytes from `start` to `end` inclusive. */
export type ServedFile = {
  type: string;
  size: number;
  modifiedMs: number;
  read(range?: { start: number; end: number }): Readable;
  /** Lets go of an open handle when no bytes are read, as for a 304. */
  close?(): void;
};

/**
 * What an agent-written file may do when a browser opens it by itself: nothing. It gets an opaque origin, so a script in
 * it can never act with the console's session, and loads nothing from anywhere. PDFs are left out, since Chrome shows
 * none in a sandboxed document; its viewer runs a PDF's script in a sandbox of its own.
 */
const FILE_POLICY =
  "sandbox; default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; frame-ancestors 'self'";

/** `bytes=start-end`, `bytes=start-` or `bytes=-suffix`, one range; null for none or a form this does not take. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start: number;
  let end: number;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/**
 * Sends a Session's attachment or output file. Every response is locked down (`FILE_POLICY`, no sniffing; bytes the
 * console would never show as a page download instead). An unmasked file answers `If-None-Match` with 304 and a
 * `Range` with 206, so a video seeks without loading whole. Text with stored secret values masked has a length and
 * content that change with the secrets, so it goes whole and uncached.
 */
export function serveFile(request: Request, response: Response, file: ServedFile): void {
  response.setHeader('Content-Type', file.type);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader(
    'Content-Security-Policy',
    file.type === 'application/pdf' ? "frame-ancestors 'self'" : FILE_POLICY,
  );
  response.setHeader('Content-Disposition', file.type === 'application/octet-stream' ? 'attachment' : 'inline');
  if (masks(file.type)) {
    const masked = maskFile({ stream: file.read(), type: file.type, size: file.size });
    response.setHeader('Cache-Control', 'no-store');
    response.status(200);
    pipeline(masked.stream, response, () => {});
    return;
  }
  const etag = `W/"${file.size.toString(16)}-${Math.floor(file.modifiedMs).toString(16)}"`;
  response.setHeader('Cache-Control', 'private, no-cache');
  response.setHeader('ETag', etag);
  response.setHeader('Last-Modified', new Date(file.modifiedMs).toUTCString());
  response.setHeader('Accept-Ranges', 'bytes');
  const match = request.headers['if-none-match'];
  if (match?.split(',').some((tag) => tag.trim() === etag || tag.trim() === '*')) {
    file.close?.();
    response.status(304).end();
    return;
  }
  const range = parseRange(request.headers.range, file.size);
  if (range === 'unsatisfiable') {
    file.close?.();
    response.setHeader('Content-Range', `bytes */${file.size}`);
    response.status(416).end();
    return;
  }
  if (range === null) {
    response.setHeader('Content-Length', String(file.size));
    response.status(200);
    pipeline(file.read(), response, () => {});
    return;
  }
  response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
  response.setHeader('Content-Length', String(range.end - range.start + 1));
  response.status(206);
  pipeline(file.read(range), response, () => {});
}
