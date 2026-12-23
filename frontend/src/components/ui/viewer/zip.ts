/**
 * The files of a zip archive, read in the page: an Office file (`.docx`, `.xlsx`, `.pptx`, OpenDocument) and an EPUB
 * are zips of XML. Stored and deflated entries only, the two every one of those uses; deflate goes through the
 * browser's own `DecompressionStream`.
 */
export type ZipFiles = {
  names: string[];
  /** The entry's bytes; null when the archive has no such entry. */
  bytes(name: string): Promise<Uint8Array | null>;
  /** The entry as UTF-8 text; null when the archive has no such entry. */
  text(name: string): Promise<string | null>;
};

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;

type Entry = { method: number; compressed: number; offset: number };

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads the archive's directory; throws when the bytes are not a zip. */
export function readZip(buffer: ArrayBuffer): ZipFiles {
  const view = new DataView(buffer);
  let end = -1;
  for (let at = buffer.byteLength - 22; at >= Math.max(0, buffer.byteLength - 65_557); at--) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end === -1) throw new Error('This file is not a zip archive');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, Entry>();
  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== DIRECTORY_ENTRY) throw new Error('The archive’s directory is damaged');
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, at + 46, nameLength));
    entries.set(name, { method, compressed, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  const bytes = async (name: string): Promise<Uint8Array | null> => {
    const entry = entries.get(name.replace(/^\//, ''));
    if (!entry) return null;
    if (view.getUint32(entry.offset, true) !== LOCAL_HEADER) throw new Error(`The entry ${name} is damaged`);
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const data = new Uint8Array(buffer, start, entry.compressed);
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflate(data);
    throw new Error(`The entry ${name} is packed in a way the console cannot read`);
  };
  return {
    names: [...entries.keys()],
    bytes,
    text: async (name) => {
      const data = await bytes(name);
      return data === null ? null : decoder.decode(data);
    },
  };
}

/** Parses XML text; throws with the parser's reason when it is not XML. */
export function parseXml(text: string, type: DOMParserSupportedType = 'application/xml'): Document {
  const doc = new DOMParser().parseFromString(text, type);
  const error = doc.querySelector('parsererror');
  if (error && type !== 'text/html') throw new Error(error.textContent?.trim() || 'The XML could not be read');
  return doc;
}

/** The elements under `root` with local name `name`, in any namespace, in document order. */
export const byName = (root: Document | Element, name: string): Element[] => [
  ...root.getElementsByTagNameNS('*', name),
];
