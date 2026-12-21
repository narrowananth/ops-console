import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const MADE_ON_UNIX = 3;
const FILE_TYPE = 0o170000;
const SYMLINK = 0o120000;

/**
 * Unpacks a zip into `into`, keeping each file's Unix mode. Linux may have no `unzip`, and GNU tar reads no zip. Only
 * what the vendors' zips use: stored and deflated files under 4 GB, no links. The archive was checked before this runs.
 */
export async function unzip(zip: Buffer, into: string): Promise<void> {
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip archive');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('a zip64 archive is not supported');
  const root = path.resolve(into);
  for (let entry = 0; entry < count; entry++) {
    if (zip.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error('the zip directory is damaged');
    const madeOn = zip.readUInt8(at + 5);
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const skip = nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const mode = madeOn === MADE_ON_UNIX ? zip.readUInt32LE(at + 38) >>> 16 : 0;
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + skip;
    const target = path.resolve(root, name);
    if (!target.startsWith(root + path.sep)) throw new Error(`${name} points outside the archive`);
    if ((mode & FILE_TYPE) === SYMLINK) throw new Error(`${name} is a link, which is not supported`);
    if (name.endsWith('/')) {
      await mkdir(target, { recursive: true });
      continue;
    }
    if (zip.readUInt32LE(local) !== LOCAL_ENTRY) throw new Error(`${name} is damaged`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way that is not supported`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, method === 0 ? packed : inflateRawSync(packed), { mode: mode & 0o777 || 0o644 });
  }
}
