import { inflateRawSync } from 'node:zlib';

/** A ZIP's limits for an extension package: past any of them the package is refused whole. */
export const ZIP_LIMITS = { entries: 5_000, uncompressedBytes: 100 * 1024 * 1024, ratio: 200, entryBytes: 256 * 1024 };

type Entry = { method: number; compressed: number; uncompressed: number; localOffset: number };

/**
 * The files of a ZIP (a `.vsix`), read from its central directory. Only stored and deflated entries are read, each up to
 * `ZIP_LIMITS.entryBytes`; ZIP64, a bad directory, too many files or a bomb-like ratio throw.
 */
export class ZipFile {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly bytes: Buffer) {
    const minimum = Math.max(0, bytes.length - 65_557);
    let end = bytes.length - 22;
    while (end >= minimum && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
    if (end < minimum) throw new Error('That extension package has no ZIP directory.');
    const count = bytes.readUInt16LE(end + 10);
    const size = bytes.readUInt32LE(end + 12);
    let offset = bytes.readUInt32LE(end + 16);
    if (offset + size > end) throw new Error('That extension package has an invalid ZIP directory.');
    if (count > ZIP_LIMITS.entries) throw new Error('That extension package has too many files.');
    let total = 0;
    for (let index = 0; index < count; index += 1) {
      if (bytes.readUInt32LE(offset) !== 0x02014b50)
        throw new Error('That extension package has an invalid ZIP directory.');
      const method = bytes.readUInt16LE(offset + 10);
      const compressed = bytes.readUInt32LE(offset + 20);
      const uncompressed = bytes.readUInt32LE(offset + 24);
      const nameLength = bytes.readUInt16LE(offset + 28);
      const extraLength = bytes.readUInt16LE(offset + 30);
      const commentLength = bytes.readUInt16LE(offset + 32);
      const localOffset = bytes.readUInt32LE(offset + 42);
      if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
        throw new Error('That extension package has unsupported ZIP64 metadata.');
      }
      total += uncompressed;
      if (total > ZIP_LIMITS.uncompressedBytes)
        throw new Error('That extension package expands beyond the safe limit.');
      if (uncompressed > 0 && (compressed === 0 || uncompressed / compressed > ZIP_LIMITS.ratio)) {
        throw new Error('That extension package has an unsafe compression ratio.');
      }
      const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength).replaceAll('\\', '/');
      this.entries.set(name, { method, compressed, uncompressed, localOffset });
      offset += 46 + nameLength + extraLength + commentLength;
    }
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** A file's text; throws when it is missing, too large or stored in a way this reader does not take. */
  text(name: string): string {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`${name} is missing from the extension package.`);
    if (entry.uncompressed > ZIP_LIMITS.entryBytes) throw new Error(`${name} is too large.`);
    const local = entry.localOffset;
    if (this.bytes.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name} has an invalid ZIP header.`);
    const start = local + 30 + this.bytes.readUInt16LE(local + 26) + this.bytes.readUInt16LE(local + 28);
    const data = this.bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) return data.toString('utf8');
    if (entry.method !== 8) throw new Error(`${name} uses a compression this reader does not take.`);
    return inflateRawSync(data, { maxOutputLength: ZIP_LIMITS.entryBytes }).toString('utf8');
  }
}
