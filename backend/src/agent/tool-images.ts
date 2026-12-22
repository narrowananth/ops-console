import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@ops-console/shared';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { IMAGE_LIMIT, imageExtension, imageTypeOf, strictBase64 } from '../common/image-type';
import type { ServedFile } from '../common/serve-file';

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
/** A kept image's name: the hash of its bytes and the extension of its sniffed type. */
const KEPT = /^[0-9a-f]{40}\.(png|jpg|gif|webp)$/;

/** Keeps an image a tool returned (base64 in the transcript) and answers with the name it is served by; null to skip it. */
export type KeepImage = (data: string) => string | null;

/**
 * Images from tool results (a browser screenshot, a read PNG), saved once each under the hash of their bytes, so the
 * work log shows them without the transcript's base64 riding along with every message. The same screenshot read again
 * is the same file.
 */
@Injectable()
export class ToolImages {
  constructor(@Inject(DATA_DIR) private readonly dataDir: string) {}

  private folder(): string {
    return path.join(this.dataDir, 'tool-images');
  }

  readonly keep: KeepImage = (data) => {
    const bytes = strictBase64(data);
    if (bytes === null || bytes.length > IMAGE_LIMIT) return null;
    const type = imageTypeOf(bytes);
    const extension = type === null ? null : imageExtension(type);
    if (extension === null) return null;
    const name = `${createHash('sha1').update(bytes).digest('hex')}${extension}`;
    const file = path.join(this.folder(), name);
    if (!existsSync(file)) {
      mkdirSync(this.folder(), { recursive: true });
      writeFileSync(file, bytes);
    }
    return name;
  };

  read(name: string): ServedFile {
    const file = path.join(this.folder(), name);
    if (!KEPT.test(name) || !existsSync(file)) throw new ApiError(404, ErrorCode.NotFound, 'No such tool image');
    const info = statSync(file);
    return {
      // Only sniffed images are saved, under their type's extension.
      type: TYPES[path.extname(name)] ?? 'application/octet-stream',
      size: info.size,
      modifiedMs: info.mtimeMs,
      read: (range) => createReadStream(file, range),
    };
  }
}
