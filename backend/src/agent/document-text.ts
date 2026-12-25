import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { z } from 'zod';

const inflate = promisify(inflateRaw);

/** The documents whose text the console reads out for the agent, by extension. */
export const DOCUMENT_EXTENSIONS = new Set([
  '.docx',
  '.epub',
  '.ipynb',
  '.odp',
  '.ods',
  '.odt',
  '.pptx',
  '.rtf',
  '.xlsx',
]);

/** A document larger than this is left to the agent as it is. */
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
/** One file inside a document's zip may unpack to at most this much. */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
/** Everything read from one document unpacks to at most this much: the document may name one file many times. */
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
/** What one read counts for at least, so that very many reads of a tiny file reach the limit too. */
const MIN_READ_BYTES = 16 * 1024;
/** A notebook larger than this is left to the agent as it is: its JSON is parsed in one go, which nothing can pause. */
const MAX_NOTEBOOK_BYTES = 16 * 1024 * 1024;
/** Tags and runs of text read before the daemon gets to answer other requests. */
const TOKENS_PER_PAUSE = 5000;
/** The same for an RTF, which is read by character. */
const CHARACTERS_PER_PAUSE = 100_000;
/** An RTF whose groups nest deeper than this is not one a word processor wrote. */
const MAX_RTF_DEPTH = 1000;
/** The text kept: a longer one is cut, and says so. */
export const MAX_DOCUMENT_TEXT = 2_000_000;

/**
 * The text of an Office, OpenDocument, RTF, EPUB or notebook file, for an agent that cannot read the format itself.
 * Null for any other file, one too large, or one that does not read as its format.
 */
export async function documentText(file: string): Promise<string | null> {
  const ext = path.extname(file).toLowerCase();
  if (!DOCUMENT_EXTENSIONS.has(ext)) return null;
  const bytes = await readFile(file);
  if (bytes.length > (ext === '.ipynb' ? MAX_NOTEBOOK_BYTES : MAX_DOCUMENT_BYTES)) return null;
  let text: string | null;
  try {
    text = await textOf(ext, bytes);
  } catch {
    // A damaged or mislabelled file: the agent gets the file alone.
    return null;
  }
  if (text === null) return null;
  const tidy = text
    .slice(0, MAX_DOCUMENT_TEXT)
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (tidy === '') return null;
  return text.length > MAX_DOCUMENT_TEXT ? `${tidy}\n\n[Text cut at ${MAX_DOCUMENT_TEXT} characters]` : tidy;
}

async function textOf(ext: string, bytes: Buffer): Promise<string | null> {
  if (ext === '.rtf') return rtfText(bytes.toString('latin1'));
  if (ext === '.ipynb') return notebookText(bytes.toString('utf8'));
  const zip = readZip(bytes);
  if (ext === '.docx') return docxText(zip);
  if (ext === '.xlsx') return xlsxText(zip);
  if (ext === '.pptx') return pptxText(zip);
  if (ext === '.epub') return epubText(zip);
  return odfText(zip);
}

// ---- zip ----

type Zip = { names: string[]; read: (name: string) => Promise<string | null> };

/**
 * The files of a zip, by name, each read and unpacked on demand, up to one limit for the whole zip. ZIP64 and encrypted
 * archives do not read.
 */
export function readZip(bytes: Buffer): Zip {
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip');
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, { method: number; size: number; offset: number; flags: number }>();
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory');
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const offset = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    entries.set(name, { method, size, offset, flags });
    at += 46 + nameLength + extraLength + commentLength;
  }
  let left = MAX_UNPACKED_BYTES;
  return {
    names: [...entries.keys()],
    read: async (name) => {
      const entry = entries.get(name);
      if (!entry || entry.flags & 1) return null;
      const local = entry.offset;
      if (bytes.readUInt32LE(local) !== 0x04034b50) throw new Error('bad local header');
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const packed = bytes.subarray(start, start + entry.size);
      if (entry.method !== 0 && entry.method !== 8) return null;
      const body = entry.method === 0 ? packed : await inflate(packed, { maxOutputLength: MAX_ENTRY_BYTES });
      left -= Math.max(body.length, MIN_READ_BYTES);
      if (left < 0) throw new Error('unpacks to too much');
      return body.toString('utf8');
    },
  };
}

// ---- XML ----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (name.startsWith('#x')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}

type Tag = { name: string; closing: boolean; selfClosing: boolean; attributes: string };

/**
 * Walks XML: each tag and each run of text between tags, decoded, until `enough` says that no more is needed. Comments,
 * CDATA and declarations are skipped. One left open runs to the end, so its end is looked for once. Text comes in parts,
 * each entity at the start of its own.
 */
async function walkXml(
  xml: string,
  onTag: (tag: Tag) => void,
  onText: (text: string) => void,
  enough: () => boolean = () => false,
): Promise<void> {
  const token =
    /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<[?!][^>]*(?:>|$)|<(\/?)([\w:.-]+)([^>]*?)(\/?)(?:>|$)|(&[^<&]*|[^<&]+)/g;
  let read = 0;
  for (const match of xml.matchAll(token)) {
    if (enough()) return;
    if (++read % TOKENS_PER_PAUSE === 0) await pause();
    if (match[1] !== undefined) onText(match[1]);
    else if (match[3] !== undefined) {
      onTag({ name: match[3], closing: match[2] === '/', selfClosing: match[5] === '/', attributes: match[4] ?? '' });
    } else if (match[6] !== undefined) onText(decodeEntities(match[6]));
  }
}

const attribute = (attributes: string, name: string) =>
  new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, '\\$&')}\\s*=\\s*("([^"]*)"|'([^']*)')`)
    .exec(attributes)
    ?.slice(2, 4)
    .find((value) => value !== undefined);

// ---- Word ----

async function docxText(zip: Zip): Promise<string | null> {
  const xml = await zip.read('word/document.xml');
  if (xml === null) return null;
  let out = '';
  let inText = false;
  await walkXml(
    xml,
    (tag) => {
      if (tag.name === 'w:t') inText = !tag.closing && !tag.selfClosing;
      else if (tag.name === 'w:tab' && !tag.closing) out += '\t';
      else if ((tag.name === 'w:br' || tag.name === 'w:cr') && !tag.closing) out += '\n';
      else if (tag.name === 'w:p' && (tag.closing || tag.selfClosing)) out += '\n';
      else if (tag.name === 'w:tc' && tag.closing) out += '\t';
      else if (tag.name === 'w:tr' && tag.closing) out += '\n';
    },
    (text) => {
      if (inText) out += text;
    },
    () => out.length > MAX_DOCUMENT_TEXT,
  );
  return out.replace(/\t\n/g, '\n');
}

// ---- PowerPoint ----

const numbered = (names: string[], pattern: RegExp) =>
  names
    .flatMap((name) => {
      const found = pattern.exec(name);
      return found ? [{ name, number: Number(found[1]) }] : [];
    })
    .sort((a, b) => a.number - b.number);

async function pptxText(zip: Zip): Promise<string | null> {
  const slides = numbered(zip.names, /^ppt\/slides\/slide(\d+)\.xml$/);
  if (slides.length === 0) return null;
  const parts: string[] = [];
  let size = 0;
  for (const slide of slides) {
    if (size > MAX_DOCUMENT_TEXT) break;
    const xml = (await zip.read(slide.name)) ?? '';
    let out = '';
    let inText = false;
    await walkXml(
      xml,
      (tag) => {
        if (tag.name === 'a:t') inText = !tag.closing && !tag.selfClosing;
        else if (tag.name === 'a:br' && !tag.closing) out += '\n';
        else if (tag.name === 'a:p' && (tag.closing || tag.selfClosing)) out += '\n';
        else if (tag.name === 'a:tc' && tag.closing) out += '\t';
        else if (tag.name === 'a:tr' && tag.closing) out += '\n';
      },
      (text) => {
        if (inText) out += text;
      },
      () => out.length > MAX_DOCUMENT_TEXT,
    );
    const notes = await zip.read(`ppt/notesSlides/notesSlide${slide.number}.xml`);
    let said = '';
    if (notes) {
      let inNote = false;
      await walkXml(
        notes,
        (tag) => {
          if (tag.name === 'a:t') inNote = !tag.closing && !tag.selfClosing;
          else if (tag.name === 'a:p' && tag.closing) said += '\n';
        },
        (text) => {
          if (inNote) said += text;
        },
        () => said.length > MAX_DOCUMENT_TEXT,
      );
    }
    // The notes slide repeats the slide number as its only text when no note was written.
    const note = said.trim() === String(slide.number) ? '' : said.trim();
    const part = `## Slide ${slide.number}\n\n${out.trim()}${note ? `\n\nNotes:\n${note}` : ''}`;
    size += part.length;
    parts.push(part);
  }
  return parts.join('\n\n');
}

// ---- Excel ----

/** The columns of a sheet, A to XFD; a cell past them is not Excel's. */
const MAX_COLUMNS = 16_384;

/** The zero-based column of a cell reference: `A1` is 0, `AB7` is 27. Four letters are past the last one already. */
const columnOf = (reference: string) =>
  [...(/^[A-Z]{1,4}/.exec(reference)?.[0] ?? '')].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

async function xlsxText(zip: Zip): Promise<string | null> {
  const workbook = await zip.read('xl/workbook.xml');
  if (workbook === null) return null;
  const rels = (await zip.read('xl/_rels/workbook.xml.rels')) ?? '';
  const targets = new Map<string, string>();
  await walkXml(
    rels,
    (tag) => {
      if (tag.name !== 'Relationship') return;
      const id = attribute(tag.attributes, 'Id');
      const target = attribute(tag.attributes, 'Target');
      if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    },
    () => {},
  );
  const sheets: { name: string; file: string }[] = [];
  await walkXml(
    workbook,
    (tag) => {
      if (tag.name !== 'sheet') return;
      const name = attribute(tag.attributes, 'name') ?? `Sheet ${sheets.length + 1}`;
      const id = attribute(tag.attributes, 'r:id');
      const file = id ? targets.get(id) : undefined;
      if (file) sheets.push({ name: decodeEntities(name), file });
    },
    () => {},
  );
  const shared: string[] = [];
  const strings = await zip.read('xl/sharedStrings.xml');
  if (strings) {
    let current: string | null = null;
    let inText = false;
    let inPhonetic = false;
    await walkXml(
      strings,
      (tag) => {
        if (tag.name === 'si') {
          if (tag.closing) {
            shared.push(current ?? '');
            current = null;
          } else current = '';
        } else if (tag.name === 'rPh') inPhonetic = !tag.closing && !tag.selfClosing;
        else if (tag.name === 't') inText = !tag.closing && !tag.selfClosing;
      },
      (text) => {
        if (inText && !inPhonetic && current !== null) current += text;
      },
    );
  }
  const parts: string[] = [];
  // Each cell's text and the tabs before it. Past the limit no cell is read: a few bytes of file can stand for a long
  // shared string or a far column.
  let size = 0;
  for (const sheet of sheets) {
    if (size > MAX_DOCUMENT_TEXT) break;
    const xml = await zip.read(sheet.file);
    if (xml === null) continue;
    const rows: string[] = [];
    let row: string[] = [];
    // The columns of the row up to its last cell, empty ones too.
    let width = 0;
    let cell: { column: number; type: string; value: string } | null = null;
    let inValue = false;
    await walkXml(
      xml,
      (tag) => {
        if (tag.name === 'row') {
          if (tag.closing || tag.selfClosing) {
            if (row.length > 0) rows.push(row.join('\t'));
            row = [];
            width = 0;
          }
        } else if (tag.name === 'c') {
          if (!tag.closing) {
            const reference = attribute(tag.attributes, 'r') ?? '';
            cell = {
              column: reference ? columnOf(reference) : width,
              type: attribute(tag.attributes, 't') ?? 'n',
              value: '',
            };
          }
          if ((tag.closing || tag.selfClosing) && cell) {
            const shown =
              cell.type === 's'
                ? (shared[Number(cell.value)] ?? '')
                : cell.type === 'b'
                  ? cell.value === '1'
                    ? 'TRUE'
                    : 'FALSE'
                  : cell.value;
            width = Math.max(width, cell.column + 1);
            if (shown !== '' && cell.column < MAX_COLUMNS && size <= MAX_DOCUMENT_TEXT) {
              size += Math.max(cell.column - row.length, 0) + shown.length + 1;
              while (row.length < cell.column) row.push('');
              row[cell.column] = shown.replace(/[\t\n]+/g, ' ');
            }
            cell = null;
          }
        } else if (tag.name === 'v' || tag.name === 't') inValue = !tag.closing && !tag.selfClosing;
      },
      (text) => {
        if (inValue && cell) cell.value += text;
      },
    );
    parts.push(`## Sheet: ${sheet.name}\n\n${rows.join('\n')}`);
  }
  return parts.join('\n\n');
}

// ---- OpenDocument ----

async function odfText(zip: Zip): Promise<string | null> {
  const xml = await zip.read('content.xml');
  if (xml === null) return null;
  let out = '';
  let inBody = false;
  let skip = 0;
  await walkXml(
    xml,
    (tag) => {
      if (tag.name === 'office:body') inBody = !tag.closing;
      if (!inBody) return;
      // Notes' citations and annotations sit inside a paragraph; their words would break into its sentence.
      if (tag.name === 'text:note-citation' || tag.name === 'office:annotation') {
        if (!tag.selfClosing) skip += tag.closing ? -1 : 1;
        return;
      }
      if (tag.closing && (tag.name === 'text:p' || tag.name === 'text:h')) out += '\n';
      else if (tag.name === 'text:tab' && !tag.closing) out += '\t';
      else if (tag.name === 'text:line-break' && !tag.closing) out += '\n';
      else if (tag.name === 'text:s' && !tag.closing)
        out += ' '.repeat(Math.min(Number(attribute(tag.attributes, 'text:c') ?? 1), MAX_DOCUMENT_TEXT));
      else if (tag.name === 'table:table-cell' && (tag.closing || tag.selfClosing)) out += '\t';
      else if (tag.name === 'table:table-row' && tag.closing) out += '\n';
      else if (tag.name === 'draw:page' && !tag.closing)
        out += `\n## ${decodeEntities(attribute(tag.attributes, 'draw:name') ?? 'Slide')}\n\n`;
      else if (tag.name === 'table:table' && !tag.closing && !tag.selfClosing) {
        const name = attribute(tag.attributes, 'table:name');
        if (name) out += `\n## Sheet: ${decodeEntities(name)}\n\n`;
      }
    },
    (text) => {
      if (inBody && skip === 0) out += text;
    },
    () => out.length > MAX_DOCUMENT_TEXT,
  );
  return out.replace(/(?<!\t)\t+\n/g, '\n');
}

// ---- EPUB ----

const BLOCK = new Set([
  'p',
  'div',
  'br',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'blockquote',
  'pre',
]);

/** The words of an HTML or XHTML page: tags dropped, blocks on lines of their own, scripts and styles left out. */
export async function htmlText(html: string): Promise<string> {
  let out = '';
  let hidden = 0;
  await walkXml(
    html,
    (tag) => {
      const name = tag.name.toLowerCase();
      if (name === 'script' || name === 'style' || name === 'head') {
        if (!tag.selfClosing) hidden += tag.closing ? -1 : 1;
        return;
      }
      if (BLOCK.has(name)) out += '\n';
      if (/^h[1-6]$/.test(name) && !tag.closing) out += `${'#'.repeat(Number(name[1]))} `;
      if ((name === 'td' || name === 'th') && tag.closing) out += '\t';
    },
    (text) => {
      if (hidden <= 0) out += text.replace(/\s+/g, ' ');
    },
    () => out.length > MAX_DOCUMENT_TEXT,
  );
  return out
    .split('\n')
    .map((line) => line.trim())
    .join('\n');
}

async function epubText(zip: Zip): Promise<string | null> {
  const container = await zip.read('META-INF/container.xml');
  if (container === null) return null;
  let opfPath: string | null = null;
  await walkXml(
    container,
    (tag) => {
      if (tag.name === 'rootfile' && opfPath === null) opfPath = attribute(tag.attributes, 'full-path') ?? null;
    },
    () => {},
  );
  if (opfPath === null) return null;
  const opf = await zip.read(opfPath);
  if (opf === null) return null;
  const base = path.posix.dirname(opfPath);
  const manifest = new Map<string, string>();
  const spine: string[] = [];
  await walkXml(
    opf,
    (tag) => {
      const local = tag.name.replace(/^.*:/, '');
      if (local === 'item') {
        const id = attribute(tag.attributes, 'id');
        const href = attribute(tag.attributes, 'href');
        if (id && href) manifest.set(id, path.posix.join(base, decodeURIComponent(href)));
      } else if (local === 'itemref') {
        const id = attribute(tag.attributes, 'idref');
        if (id) spine.push(id);
      }
    },
    () => {},
  );
  const chapters: string[] = [];
  let size = 0;
  for (const id of spine) {
    if (size > MAX_DOCUMENT_TEXT) break;
    const file = manifest.get(id);
    const page = file ? await zip.read(file) : null;
    if (!page) continue;
    const chapter = (await htmlText(page)).trim();
    size += chapter.length;
    chapters.push(chapter);
  }
  return chapters.filter(Boolean).join('\n\n');
}

// ---- RTF ----

/** Windows-1252 for the bytes 0x80–0x9F; the rest of the range reads as Latin-1. */
const CP1252: Record<number, string> = {
  128: '€',
  130: '‚',
  131: 'ƒ',
  132: '„',
  133: '…',
  134: '†',
  135: '‡',
  136: 'ˆ',
  137: '‰',
  138: 'Š',
  139: '‹',
  140: 'Œ',
  142: 'Ž',
  145: '‘',
  146: '’',
  147: '“',
  148: '”',
  149: '•',
  150: '–',
  151: '—',
  152: '˜',
  153: '™',
  154: 'š',
  155: '›',
  156: 'œ',
  158: 'ž',
  159: 'Ÿ',
};

/** Groups whose words are not the document's: fonts, colours, styles, metadata and pictures. */
const RTF_SKIPPED = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'object']);

export async function rtfText(rtf: string): Promise<string | null> {
  if (!rtf.startsWith('{\\rtf')) return null;
  let out = '';
  // Per open group: whether its words are skipped and how many characters follow a \u as its fallback.
  const groups: { skip: boolean; uc: number }[] = [{ skip: false, uc: 1 }];
  let pendingSkip = 0;
  const top = () => groups[groups.length - 1] as { skip: boolean; uc: number };
  const emit = (text: string) => {
    if (top().skip) return;
    if (pendingSkip > 0) {
      const dropped = Math.min(pendingSkip, text.length);
      pendingSkip -= dropped;
      text = text.slice(dropped);
    }
    out += text;
  };
  let nextPause = CHARACTERS_PER_PAUSE;
  for (let index = 0; index < rtf.length && out.length <= MAX_DOCUMENT_TEXT; index++) {
    if (index >= nextPause) {
      nextPause = index + CHARACTERS_PER_PAUSE;
      await pause();
    }
    const char = rtf[index] as string;
    if (char === '{') {
      if (groups.length > MAX_RTF_DEPTH) return null;
      groups.push({ ...top() });
      // `{\*\destination …}` is one a reader that does not know it skips.
      if (rtf.startsWith('\\*', index + 1)) top().skip = true;
    } else if (char === '}') {
      if (groups.length > 1) groups.pop();
    } else if (char === '\\') {
      const next = rtf[index + 1] ?? '';
      if (next === '\\' || next === '{' || next === '}') {
        emit(next);
        index++;
      } else if (next === "'") {
        const code = Number.parseInt(rtf.slice(index + 2, index + 4), 16);
        emit(CP1252[code] ?? String.fromCharCode(code));
        index += 3;
      } else if (next === '\n' || next === '\r') {
        emit('\n');
        index++;
      } else if (next === '~') {
        emit(' ');
        index++;
      } else {
        const word = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(index + 1, index + 40));
        if (!word) {
          index++;
          continue;
        }
        index += word[0].length;
        const [, name, value] = word;
        if (name && RTF_SKIPPED.has(name)) top().skip = true;
        else if (name === 'par' || name === 'line' || name === 'row') emit('\n');
        else if (name === 'tab' || name === 'cell') emit('\t');
        else if (name === 'uc') top().uc = Number(value ?? 1);
        else if (name === 'u' && value !== undefined) {
          const code = Number(value);
          emit(String.fromCharCode(code < 0 ? code + 65_536 : code));
          pendingSkip = top().uc;
        }
      }
    } else if (char !== '\n' && char !== '\r') emit(char);
  }
  return out;
}

// ---- Jupyter ----

const sourceSchema = z.union([z.string(), z.array(z.string())]);
const cellSchema = z
  .object({
    cell_type: z.string(),
    source: sourceSchema.optional(),
    outputs: z
      .array(
        z
          .object({
            text: sourceSchema.optional(),
            data: z.record(z.string(), z.unknown()).optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();
const notebookSchema = z.object({
  // Each cell is checked as it is read, so a file of a million wrong ones ends at the first.
  cells: z.array(z.unknown()),
  metadata: z
    .object({ kernelspec: z.object({ language: z.string().optional() }).loose().optional() })
    .loose()
    .optional(),
});

const joined = (source: z.infer<typeof sourceSchema> | undefined) =>
  Array.isArray(source) ? source.join('') : (source ?? '');

export async function notebookText(json: string): Promise<string | null> {
  const parsed = notebookSchema.safeParse(JSON.parse(json));
  if (!parsed.success) return null;
  const language = parsed.data.metadata?.kernelspec?.language ?? '';
  const parts: string[] = [];
  let size = 0;
  for (const [index, raw] of parsed.data.cells.entries()) {
    if (size > MAX_DOCUMENT_TEXT) break;
    if ((index + 1) % TOKENS_PER_PAUSE === 0) await pause();
    const cell = cellSchema.safeParse(raw);
    if (!cell.success) return null;
    const part = cellText(cell.data, index + 1, language);
    size += part.length;
    parts.push(part);
  }
  return parts.join('\n\n');
}

function cellText(cell: z.infer<typeof cellSchema>, number: number, language: string): string {
  const source = joined(cell.source).trimEnd();
  if (cell.cell_type !== 'code') return `## Cell ${number} (${cell.cell_type})\n\n${source}`;
  const outputs = (cell.outputs ?? [])
    .map((output) => {
      const plain = output.data?.['text/plain'];
      const parsedPlain = sourceSchema.safeParse(plain);
      return joined(output.text) || (parsedPlain.success ? joined(parsedPlain.data) : '');
    })
    .filter(Boolean)
    .join('\n')
    .trimEnd();
  return `## Cell ${number} (code)\n\n\`\`\`${language}\n${source}\n\`\`\`${outputs ? `\n\nOutput:\n\n\`\`\`\n${outputs}\n\`\`\`` : ''}`;
}
