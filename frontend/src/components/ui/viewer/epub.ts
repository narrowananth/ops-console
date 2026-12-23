import DOMPurify from 'dompurify';
import { byName, parseXml, type ZipFiles } from './zip';

/** A chapter of a book, in reading order: its own heading if it has one, and its body as sanitised HTML. */
export type Chapter = { title: string; html: string };
export type Book = { title: string; author: string | null; chapters: Chapter[] };

/** Tags a chapter keeps; images, styles, links and anything that loads or runs are dropped. */
const ALLOWED_TAGS = [
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'em',
  'strong',
  'i',
  'b',
  'u',
  's',
  'sub',
  'sup',
  'small',
  'span',
  'div',
  'section',
  'article',
  'blockquote',
  'pre',
  'code',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'figure',
  'figcaption',
];

/** The path `href` names, resolved from the folder of `from`, with its `#fragment` and URL escapes gone. */
function resolve(from: string, href: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const part of decodeURIComponent(href.split('#')[0] ?? '').split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

/** An EPUB's title, author and chapters in spine order, read from its package document. */
export async function readEpub(zip: ZipFiles): Promise<Book> {
  const container = await zip.text('META-INF/container.xml');
  if (container === null) throw new Error('The book has no META-INF/container.xml');
  const opfPath = byName(parseXml(container), 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('The book names no package document');
  const opfText = await zip.text(opfPath);
  if (opfText === null) throw new Error(`The book has no ${opfPath}`);
  const opf = parseXml(opfText);
  const manifest = new Map(
    byName(opf, 'item').map((item) => [
      item.getAttribute('id') ?? '',
      { href: resolve(opfPath, item.getAttribute('href') ?? ''), type: item.getAttribute('media-type') ?? '' },
    ]),
  );
  const chapters: Chapter[] = [];
  for (const ref of byName(opf, 'itemref')) {
    const item = manifest.get(ref.getAttribute('idref') ?? '');
    if (!item || !/html/.test(item.type)) continue;
    const source = await zip.text(item.href);
    if (source === null) continue;
    let doc: Document;
    try {
      doc = parseXml(source, 'application/xhtml+xml');
    } catch {
      doc = parseXml(source, 'text/html');
    }
    const body = byName(doc, 'body')[0];
    const html = DOMPurify.sanitize(body?.innerHTML ?? '', { ALLOWED_TAGS, ALLOWED_ATTR: [] });
    if (html.trim() === '') continue;
    const heading = byName(doc, 'h1')[0] ?? byName(doc, 'h2')[0] ?? byName(doc, 'title')[0];
    chapters.push({ title: heading?.textContent?.trim() || `Chapter ${chapters.length + 1}`, html });
  }
  return {
    title: byName(opf, 'title')[0]?.textContent?.trim() || 'Untitled',
    author: byName(opf, 'creator')[0]?.textContent?.trim() || null,
    chapters,
  };
}
