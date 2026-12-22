import { byName, parseXml, type ZipFiles } from './zip';

/** A run of text in an Office file: a paragraph (a heading when `level` is set), a table, or a reviewer's comment. */
export type OfficeBlock =
  | { type: 'paragraph'; text: string; level?: number }
  | { type: 'table'; rows: string[][] }
  | { type: 'comment'; author: string; text: string };

/** A page of the preview: a sheet, a slide, or the whole of a document. */
export type OfficeSection = { title: string | null; blocks: OfficeBlock[] };

/** Rows and columns past these are left out of a sheet; the file itself has them all. */
export const ROWS_SHOWN = 500;
export const COLUMNS_SHOWN = 60;

/** The Office formats the Viewer previews, by file name. */
export const OFFICE_NAME = /\.(docx|xlsx|pptx|odt|ods|odp)$/i;

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const textOf = (node: Element) => node.textContent ?? '';

/** A WordprocessingML paragraph's text, tabs and line breaks kept. */
function wordText(paragraph: Element): string {
  let text = '';
  const walk = (node: Element) => {
    for (const child of node.children) {
      if (child.localName === 't') text += textOf(child);
      else if (child.localName === 'tab') text += '\t';
      else if (child.localName === 'br' || child.localName === 'cr') text += '\n';
      else walk(child);
    }
  };
  walk(paragraph);
  return text;
}

async function docx(zip: ZipFiles): Promise<OfficeSection[]> {
  const source = await zip.text('word/document.xml');
  if (source === null) throw new Error('The document has no body');
  const body = byName(parseXml(source), 'body')[0];
  const blocks: OfficeBlock[] = [];
  for (const node of body?.children ?? []) {
    if (node.localName === 'p') {
      const style = byName(node, 'pStyle')[0]?.getAttributeNS(WORD, 'val');
      const heading = style?.match(/^(?:Heading|Title)(\d?)$/i);
      const text = wordText(node);
      if (text.trim() === '' && !heading) continue;
      blocks.push(heading ? { type: 'paragraph', text, level: Number(heading[1] || 1) } : { type: 'paragraph', text });
    } else if (node.localName === 'tbl') {
      blocks.push({
        type: 'table',
        rows: byName(node, 'tr').map((row) =>
          byName(row, 'tc').map((cell) => byName(cell, 'p').map(wordText).join('\n')),
        ),
      });
    }
  }
  const comments = await zip.text('word/comments.xml');
  if (comments !== null) {
    for (const comment of byName(parseXml(comments), 'comment')) {
      blocks.push({
        type: 'comment',
        author: comment.getAttributeNS(WORD, 'author') ?? '',
        text: byName(comment, 'p').map(wordText).join('\n'),
      });
    }
  }
  return [{ title: null, blocks }];
}

/** `B12` → column 1. */
function columnOf(reference: string): number {
  const letters = reference.match(/^[A-Z]+/i)?.[0].toUpperCase() ?? 'A';
  let column = 0;
  for (const letter of letters) column = column * 26 + (letter.charCodeAt(0) - 64);
  return column - 1;
}

/** A relationship target, as a path inside the archive, resolved from the folder of the part that names it. */
function resolve(from: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

async function relationships(zip: ZipFiles, part: string): Promise<Map<string, string>> {
  const folder = part.split('/').slice(0, -1).join('/');
  const name = part.split('/').at(-1);
  const source = await zip.text(`${folder}/_rels/${name}.rels`);
  const map = new Map<string, string>();
  if (source === null) return map;
  for (const rel of byName(parseXml(source), 'Relationship')) {
    map.set(rel.getAttribute('Id') ?? '', resolve(part, rel.getAttribute('Target') ?? ''));
  }
  return map;
}

/** Fills a sheet's ragged rows out to one width, cut to the shown size. */
function grid(cells: Map<number, Map<number, string>>): string[][] {
  const rows = [...cells.keys()].sort((a, b) => a - b).slice(0, ROWS_SHOWN);
  const width = Math.min(
    COLUMNS_SHOWN,
    Math.max(0, ...rows.map((row) => Math.max(-1, ...(cells.get(row)?.keys() ?? [])) + 1)),
  );
  return rows.map((row) => Array.from({ length: width }, (_, column) => cells.get(row)?.get(column) ?? ''));
}

async function xlsx(zip: ZipFiles): Promise<OfficeSection[]> {
  const workbook = await zip.text('xl/workbook.xml');
  if (workbook === null) throw new Error('The workbook has no sheets');
  const rels = await relationships(zip, 'xl/workbook.xml');
  const shared = await zip.text('xl/sharedStrings.xml');
  const strings =
    shared === null ? [] : byName(parseXml(shared), 'si').map((item) => byName(item, 't').map(textOf).join(''));
  const sections: OfficeSection[] = [];
  for (const sheet of byName(parseXml(workbook), 'sheet')) {
    const id = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const part = rels.get(id ?? '');
    const source = part ? await zip.text(part) : null;
    if (source === null) continue;
    const cells = new Map<number, Map<number, string>>();
    for (const row of byName(parseXml(source), 'row')) {
      const at = Number(row.getAttribute('r') ?? cells.size + 1) - 1;
      const line = new Map<number, string>();
      for (const cell of byName(row, 'c')) {
        const type = cell.getAttribute('t');
        const value = byName(cell, 'v')[0]?.textContent ?? '';
        const text =
          type === 's'
            ? (strings[Number(value)] ?? '')
            : type === 'inlineStr'
              ? byName(cell, 't').map(textOf).join('')
              : type === 'b'
                ? value === '1'
                  ? 'TRUE'
                  : 'FALSE'
                : value;
        line.set(columnOf(cell.getAttribute('r') ?? 'A'), text);
      }
      cells.set(at, line);
    }
    sections.push({ title: sheet.getAttribute('name'), blocks: [{ type: 'table', rows: grid(cells) }] });
  }
  return sections;
}

async function pptx(zip: ZipFiles): Promise<OfficeSection[]> {
  const slides = zip.names
    .map((name) => ({ name, at: Number(name.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1] ?? Number.NaN) }))
    .filter((slide) => !Number.isNaN(slide.at))
    .sort((a, b) => a.at - b.at);
  const sections: OfficeSection[] = [];
  for (const slide of slides) {
    const source = await zip.text(slide.name);
    if (source === null) continue;
    const blocks: OfficeBlock[] = byName(parseXml(source), 'p')
      .map((paragraph) => byName(paragraph, 't').map(textOf).join(''))
      .filter((text) => text.trim() !== '')
      .map((text) => ({ type: 'paragraph', text }));
    sections.push({ title: `Slide ${slide.at}`, blocks });
  }
  return sections;
}

const ODF_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const ODF_TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';

/** An OpenDocument paragraph's text, `text:s` spaces, tabs and line breaks kept; comments left for their own block. */
function odfText(node: Element): string {
  let text = '';
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
    else if (child instanceof Element) {
      if (child.localName === 'annotation') continue;
      if (child.localName === 's') text += ' '.repeat(Number(child.getAttributeNS(ODF_TEXT, 'c') ?? 1));
      else if (child.localName === 'tab') text += '\t';
      else if (child.localName === 'line-break') text += '\n';
      else text += odfText(child);
    }
  }
  return text;
}

function odfComment(annotation: Element): OfficeBlock {
  return {
    type: 'comment',
    author: byName(annotation, 'creator')[0]?.textContent ?? '',
    text: byName(annotation, 'p').map(odfText).join('\n'),
  };
}

function odfTable(table: Element): string[][] {
  const cells = new Map<number, Map<number, string>>();
  let row = 0;
  for (const line of byName(table, 'table-row')) {
    if (row >= ROWS_SHOWN) break;
    const repeatRows = Math.min(Number(line.getAttributeNS(ODF_TABLE, 'number-rows-repeated') ?? 1), ROWS_SHOWN - row);
    const values = new Map<number, string>();
    let column = 0;
    for (const cell of line.children) {
      if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue;
      const repeat = Math.min(Number(cell.getAttributeNS(ODF_TABLE, 'number-columns-repeated') ?? 1), COLUMNS_SHOWN);
      const text = byName(cell, 'p').map(odfText).join('\n');
      for (let at = 0; at < repeat && column < COLUMNS_SHOWN; at++, column++) if (text !== '') values.set(column, text);
    }
    // A repeated empty row is how a sheet pads itself out to its last million rows; only rows with text count.
    if (values.size > 0) for (let at = 0; at < repeatRows; at++) cells.set(row + at, values);
    row += repeatRows;
  }
  return grid(cells);
}

/** The blocks of an OpenDocument text body, in order, headings at their outline level. */
function odfBlocks(root: Element): OfficeBlock[] {
  const blocks: OfficeBlock[] = [];
  const walk = (node: Element) => {
    for (const child of node.children) {
      if (child.localName === 'h' || child.localName === 'p') {
        const text = odfText(child);
        if (text.trim() !== '')
          blocks.push(
            child.localName === 'h'
              ? { type: 'paragraph', text, level: Number(child.getAttributeNS(ODF_TEXT, 'outline-level') ?? 1) }
              : { type: 'paragraph', text },
          );
        for (const note of byName(child, 'annotation')) blocks.push(odfComment(note));
      } else if (child.localName === 'table') blocks.push({ type: 'table', rows: odfTable(child) });
      else if (child.localName === 'annotation') blocks.push(odfComment(child));
      else walk(child);
    }
  };
  walk(root);
  return blocks;
}

async function odf(zip: ZipFiles): Promise<OfficeSection[]> {
  const source = await zip.text('content.xml');
  if (source === null) throw new Error('The document has no content');
  const body = byName(parseXml(source), 'body')[0];
  const kind = [...(body?.children ?? [])][0];
  if (!kind) return [];
  if (kind.localName === 'spreadsheet')
    return byName(kind, 'table').map((table) => ({
      title: table.getAttributeNS(ODF_TABLE, 'name'),
      blocks: [{ type: 'table', rows: odfTable(table) }],
    }));
  if (kind.localName === 'presentation')
    return byName(kind, 'page').map((page, at) => ({
      title: page.getAttributeNS('urn:oasis:names:tc:opendocument:xmlns:drawing:1.0', 'name') ?? `Slide ${at + 1}`,
      blocks: odfBlocks(page),
    }));
  return [{ title: null, blocks: odfBlocks(kind) }];
}

/** An Office or OpenDocument file's text, tables and comments, by its name's extension. */
export function readOffice(zip: ZipFiles, name: string): Promise<OfficeSection[]> {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'docx') return docx(zip);
  if (extension === 'xlsx') return xlsx(zip);
  if (extension === 'pptx') return pptx(zip);
  return odf(zip);
}
