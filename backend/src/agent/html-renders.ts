import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  clampHtmlRenderHeight,
  ErrorCode,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_MAX_IMAGE_BYTES,
  HTML_RENDER_MAX_PAGE_BYTES,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MEASURE_WIDTHS,
  type HtmlRender,
  injectHtmlRenderBootstrap,
  privateAddressesIn,
} from '@ops-console/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { Browser } from 'playwright-core';
import { chromeSandbox, disableFeatures, findChrome, ownChrome, startFailure } from '../browser/browser-options';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { htmlRenders } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { startPublicProxy } from './public-proxy';
import { SessionsService } from './sessions.service';

const MIB = 1024 * 1024;
const HTML_FILE_EXTENSION = /\.html?$/i;
// Judge the bytes, not the name: a renamed key file does not start like a page.
const HTML_DOCUMENT_START = /^\s*<(?:!doctype\s+html|html)[\s>]/i;
const MIN_PREVIEW_WIDTH = 240;
const MAX_PREVIEW_WIDTH = 1600;
const MAX_CONCURRENT_BROWSERS = 2;
const MEASURE_TIMEOUT_MS = 6000;
const MAX_CONSOLE_MESSAGES = 50;
/** The page's height as its frame reports it, run in the page. */
const PAGE_HEIGHT =
  '(() => { const root = document.documentElement; return Math.ceil(root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height); })()';

/** Rounds up, so a size just over a limit never reads as the limit. */
const formatMib = (bytes: number) => `${(Math.ceil((bytes * 10) / MIB) / 10).toFixed(1)} MiB`;

/** A page the tools refuse, with words that tell the agent what to change. */
export class HtmlRenderRefusal extends Error {}

export type HtmlRenderSource = { html: string } | { path: string };

export type HtmlPreview = {
  png: string;
  width: number;
  contentHeight: number;
  capturedHeight: number;
  consoleMessages: { level: 'log' | 'info' | 'warning' | 'error'; text: string }[];
  missingImages?: string[];
};

// --- Viewport height units: a frame that grows to fit the page makes a `vh` page grow again and again. ---

const TAG_BODY = String.raw`(?:=[\t\n\f\r ]*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|[^>])*`;
const HTML_CSS_SOURCE = new RegExp(
  String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<script(?=[\s/>])(${TAG_BODY})(?:>|$)([\s\S]*?)(?:<\/script\s*>|$)|<style(?=[\s/>])${TAG_BODY}(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|<[a-z](${TAG_BODY})`,
  'gi',
);
const TAG_STYLE =
  /\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))|=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)/gi;
const SCRIPT_STYLE =
  /<!--[\s\S]*?(?:-->|$)|<style(?=[\s/>])[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))/gi;
// vb and vmax follow the frame height too; vmin stays, as the frame width caps it.
const VIEWPORT_HEIGHT_LENGTH = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])`;
const VIEWPORT_HEIGHT_UNIT = new RegExp(String.raw`(?<![\w.+/\\-])${VIEWPORT_HEIGHT_LENGTH}`, 'i');
const CSS_VIEWPORT_HEIGHT_UNIT = new RegExp(
  String.raw`\\[\s\S][\w-]*|url\((?!\s*["'])[^)]*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?|((?<![\w.+\\-])${VIEWPORT_HEIGHT_LENGTH})`,
  'gi',
);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** An attribute's text with its character references decoded. */
export function decodeHtmlAttribute(value: string): string {
  return value.replace(
    /&(?:([a-z][a-z\d]*);|#(?:(\d+)|x([a-f\d]+));?)/gi,
    (reference, name?: string, decimal?: string, hex?: string) => {
      if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? reference;
      const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return '�';
      return String.fromCodePoint(codePoint);
    },
  );
}

const findInCss = (css: string): string | undefined => {
  for (const [, found] of css.matchAll(CSS_VIEWPORT_HEIGHT_UNIT)) if (found !== undefined) return found;
  return undefined;
};

const findInStyleAttributes = (tag: string): string | undefined => {
  for (const [, ...values] of tag.matchAll(TAG_STYLE)) {
    for (const css of values) {
      const found = css === undefined ? undefined : findInCss(decodeHtmlAttribute(css));
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

const findInScript = (script: string): string | undefined => {
  for (const [, ...captures] of script.matchAll(SCRIPT_STYLE)) {
    for (const css of captures) {
      const found = css === undefined ? undefined : VIEWPORT_HEIGHT_UNIT.exec(css)?.[0];
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

/** The first viewport height length in the page's styles, style attributes and scripts; undefined when it has none. */
export function viewportHeightIn(html: string): string | undefined {
  for (const [, scriptTag, script, sheet, tag] of html.matchAll(HTML_CSS_SOURCE)) {
    const found =
      script !== undefined
        ? (findInStyleAttributes(scriptTag ?? '') ?? findInScript(script))
        : tag !== undefined
          ? findInStyleAttributes(tag)
          : findInCss(sheet ?? '');
    if (found !== undefined) return found;
  }
  return undefined;
}

// --- Local images, inlined as data: URLs so a page keeps them when the files move. ---

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};
const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME_TYPES).join('|');
const ABSOLUTE_PATH = String.raw`(?:file:\/\/(?=\/(?![\\/]))|file:\/\/\/(?=[a-z]:[\\/]))?(?:/(?![\\/])|[a-z]:[\\/])`;
const LOCAL_IMAGE_PATTERN = new RegExp(
  String.raw`(["'\x60])(${ABSOLUTE_PATH}(?:(?!\1)[^\r\n]){0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#(?:(?!\1)[^\r\n]){0,2048})?\1` +
    String.raw`|url\(\s*(${ABSOLUTE_PATH}[^\r\n"'\x60()]{0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#[^\s"'\x60()]{0,2048})?\s*\)`,
  'gid',
);
const HTML_TAG_END = `(?:[^"'<>]|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)`;
const HTML_TOKEN = new RegExp(
  String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?)(?=([a-z][^\s"'<>/=]*))\2${HTML_TAG_END}|<[!/?]${HTML_TAG_END}`,
  'gi',
);
const HTML_TAG_ATTR = /([^\s"'<>/=]+)(?:\s*=\s*("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*))?/g;
const PLAIN_TEXT_ATTR = /^(?:title|alt|placeholder|aria-label|aria-description)$/i;
const CODE_ELEMENT = /^(?:script|style)$/;
const TEXT_ELEMENT = /^(?:textarea|title|xmp|iframe|noembed|noframes|noscript)$/;
const FOREIGN_ELEMENT = /^(?:svg|math)$/;
const blank = (source: string) => source.replace(/[^\r\n]+/g, (run) => ' '.repeat(run.length));
const blankPlainTextAttrs = (tag: string) =>
  tag.replace(HTML_TAG_ATTR, (attr, name: string, value: string | undefined) =>
    value && PLAIN_TEXT_ATTR.test(name) ? attr.slice(0, -value.length) + blank(value) : attr,
  );
const isNetworkPath = (value: string) => /^[\\/]{2}/.test(value);

type ImageReference = { start: number; end: number; path: string };

/** The local image paths in tags, styles and scripts; text content and text attributes such as `title` are not images. */
export function findLocalImages(html: string): ImageReference[] {
  const images: ImageReference[] = [];
  const scan = (offset: number, source: string, inTag: boolean) => {
    for (const match of source.matchAll(LOCAL_IMAGE_PATTERN)) {
      const span = match.indices?.[2] ?? match.indices?.[3];
      if (!span) continue;
      const start = offset + span[0];
      const end = offset + span[1];
      const raw = html.slice(start, end);
      const decoded = inTag ? decodeHtmlAttribute(raw) : raw;
      if (decoded === raw || !isNetworkPath(decoded)) images.push({ start, end, path: decoded });
    }
  };
  let foreignDepth = 0;
  const tokens = new RegExp(HTML_TOKEN);
  for (let token = tokens.exec(html); token; token = tokens.exec(html)) {
    const [source, closing, rawName] = token;
    const name = rawName?.toLowerCase();
    if (!name) continue;
    if (closing) {
      if (foreignDepth > 0 && FOREIGN_ELEMENT.test(name)) foreignDepth -= 1;
      continue;
    }
    scan(token.index, blankPlainTextAttrs(source), true);
    const selfClosing = source.replace(HTML_TAG_ATTR, '').endsWith('/>');
    if (FOREIGN_ELEMENT.test(name)) {
      if (!selfClosing) foreignDepth += 1;
      continue;
    }
    if (foreignDepth === 0 && name === 'plaintext') break;
    const code = CODE_ELEMENT.test(name);
    if ((!code && !TEXT_ELEMENT.test(name)) || (foreignDepth > 0 && selfClosing)) continue;
    const bodyStart = token.index + source.length;
    const close = new RegExp(
      String.raw`</(${name}${foreignDepth > 0 && !code ? '|svg|math' : ''})(?=[\s/>])${HTML_TAG_END}`,
      'gi',
    );
    close.lastIndex = bodyStart;
    const end = close.exec(html);
    const bodyEnd = end?.index ?? html.length;
    if (code) scan(bodyStart, html.slice(bodyStart, bodyEnd), false);
    tokens.lastIndex = end?.[1]?.toLowerCase() === name ? bodyEnd + (end?.[0].length ?? 0) : bodyEnd;
  }
  return images;
}

/** A reference as file paths to try: the literal text first, then its percent-decoded form. */
function filePathCandidates(reference: string): string[] {
  const local = /^file:\/\/\/[a-z]:[\\/]/i.test(reference)
    ? reference.slice('file:///'.length)
    : /^file:\/\/\/(?![\\/])/i.test(reference)
      ? reference.slice('file://'.length)
      : reference;
  const literal = /^[a-z]:/i.test(local) ? local.replaceAll('\\\\', '\\') : local;
  if (/^file:/i.test(literal)) return [];
  let decoded = literal;
  try {
    decoded = decodeURIComponent(literal);
  } catch {
    // Not percent-encoded: the literal path is the only one.
  }
  return [literal, ...(decoded !== literal ? [decoded] : [])].filter(
    (candidate) => !candidate.includes('\0') && !isNetworkPath(candidate),
  );
}

const dataUriPrefix = (file: string) =>
  `data:${IMAGE_MIME_TYPES[file.slice(file.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'};base64,`;

const after = (text: string, token: string, from: number) => {
  const at = text.indexOf(token, from);
  return at === -1 ? -1 : at + token.length;
};

function afterDoctype(text: string, from: number): number {
  let inSubset = false;
  let at = from;
  while (at !== -1 && at < text.length) {
    const char = text[at];
    if (char === '"' || char === "'") at = after(text, char, at + 1);
    else if (inSubset && text.startsWith('<!--', at)) at = after(text, '-->', at + 4);
    else if (inSubset && text.startsWith('<?', at)) at = after(text, '?>', at + 2);
    else if (char === '>' && !inSubset) return at + 1;
    else {
      if (char === '[') inSubset = true;
      else if (char === ']') inSubset = false;
      at += 1;
    }
  }
  return -1;
}

function hasSvgRoot(text: string): boolean {
  let at = 0;
  while (at !== -1) {
    while (/\s/.test(text.charAt(at))) at += 1;
    if (text.startsWith('<?', at)) at = after(text, '?>', at + 2);
    else if (text.startsWith('<!--', at)) at = after(text, '-->', at + 4);
    else if (text.slice(at, at + 9).toLowerCase() === '<!doctype') at = afterDoctype(text, at + 9);
    else return /^<svg[ \t\r\n/>]/.test(text.slice(at, at + 5));
  }
  return false;
}

/** The bytes start like an image, so a renamed secret or a link to one is never inlined. */
export function isImageBytes(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 12).toString('latin1');
  if (
    head.startsWith('\x89PNG') ||
    head.startsWith('\xff\xd8\xff') ||
    head.startsWith('GIF8') ||
    head.startsWith('\0\0\x01\0') ||
    (head.startsWith('BM') && head.slice(6, 10) === '\0\0\0\0') ||
    (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') ||
    /^ftyp(?:avif|avis|mif1)$/.test(head.slice(4, 12))
  )
    return true;
  return hasSvgRoot(bytes.subarray(0, 4096).toString('utf8'));
}

/** Inlines each local image the page names; `missing` lists the paths that are not readable images. */
export async function inlineLocalImages(
  html: string,
  localImages: boolean,
): Promise<{ html: string; missing: string[] }> {
  const references = findLocalImages(html);
  const paths = [...new Set(references.map((reference) => reference.path))];
  if (!localImages && paths.length > 0) {
    throw new HtmlRenderRefusal(
      `Embed these images as data: URIs instead of local paths: ${paths.join(', ')}. Only a Session in Full access may name a local image path.`,
    );
  }
  const files = await Promise.all(
    paths.map(async (reference) => {
      for (const candidate of filePathCandidates(reference)) {
        const info = await stat(candidate).catch(() => null);
        if (info?.isFile()) return { reference, file: candidate, size: info.size };
      }
      return { reference, file: null, size: null };
    }),
  );
  const oversized = files.find((file) => file.size !== null && file.size > HTML_RENDER_MAX_IMAGE_BYTES);
  if (oversized?.size != null) {
    throw new HtmlRenderRefusal(
      `${oversized.reference} is ${formatMib(oversized.size)}; each local image must be at most ${formatMib(HTML_RENDER_MAX_IMAGE_BYTES)}.`,
    );
  }
  const sizes = new Map(files.map((file) => [file.reference, file.size]));
  const pageBytes = references.reduce((total, reference) => {
    const size = sizes.get(reference.path);
    return size == null
      ? total
      : total +
          dataUriPrefix(reference.path).length +
          Math.ceil(size / 3) * 4 -
          Buffer.byteLength(html.slice(reference.start, reference.end));
  }, Buffer.byteLength(html));
  if (pageBytes > HTML_RENDER_MAX_PAGE_BYTES) {
    throw new HtmlRenderRefusal(
      `With its images inlined the page is ${formatMib(pageBytes)}; the limit is ${formatMib(HTML_RENDER_MAX_PAGE_BYTES)}. Use smaller images.`,
    );
  }
  const dataUris = new Map<string, string>();
  for (const file of files) {
    if (file.file === null) continue;
    // A file that grew after the size check is read only up to the limit.
    const handle = await open(file.file, constants.O_RDONLY).catch(() => null);
    if (handle === null) continue;
    try {
      const buffer = Buffer.alloc(HTML_RENDER_MAX_IMAGE_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const bytes = buffer.subarray(0, bytesRead);
      if (bytesRead > HTML_RENDER_MAX_IMAGE_BYTES) {
        throw new HtmlRenderRefusal(
          `${file.reference} is over ${formatMib(HTML_RENDER_MAX_IMAGE_BYTES)}; each local image must be at most that.`,
        );
      }
      if (isImageBytes(bytes)) dataUris.set(file.reference, dataUriPrefix(file.reference) + bytes.toString('base64'));
    } finally {
      await handle.close();
    }
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const reference of references) {
    const uri = dataUris.get(reference.path);
    if (uri === undefined) continue;
    parts.push(html.slice(cursor, reference.start), uri);
    cursor = reference.end;
  }
  parts.push(html.slice(cursor));
  const inlined = parts.join('');
  if (Buffer.byteLength(inlined) > HTML_RENDER_MAX_PAGE_BYTES) {
    throw new HtmlRenderRefusal(
      `With its images inlined the page is ${formatMib(Buffer.byteLength(inlined))}; the limit is ${formatMib(HTML_RENDER_MAX_PAGE_BYTES)}. Use smaller images.`,
    );
  }
  return { html: inlined, missing: paths.filter((reference) => !dataUris.has(reference)) };
}

/** Runs `work` once one of the browser places is free. */
class Places {
  private free = MAX_CONCURRENT_BROWSERS;
  private readonly waiting: (() => void)[] = [];

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.free === 0) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.free -= 1;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

const rowToRender = (row: typeof htmlRenders.$inferSelect): HtmlRender => ({
  call_id: row.callId,
  title: row.title,
  height: row.height,
  heights: JSON.parse(row.heights) as [number, number][],
  created_at: row.createdAt,
});

/**
 * HTML renders: the agent's `html_preview` and `html_render` calls, and the pages they published. A page is checked,
 * its local images inlined and the console's bootstrap put first, then kept as a file with its row; the daemon measures
 * it in Chrome at the widths a frame may have, so a frame opens at the right height.
 */
@Injectable()
export class HtmlRenders {
  private readonly logger = new Logger('html-renders');
  private readonly places = new Places();
  /** The Chrome to use; tests set one, or none to skip measuring. */
  chromePath: () => string | null = () => findChrome();
  /** The longest a preview may take; tests set a longer one, for a busy machine. */
  previewLimitMs = 20_000;

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) sessions: SessionsService,
  ) {
    sessions.onRemoved((id) => rm(this.folder(id), { recursive: true, force: true }));
  }

  private folder(sessionId: string): string {
    return path.join(this.dataDir, 'html-renders', sessionId);
  }

  private file(sessionId: string, callId: string): string {
    return path.join(this.folder(sessionId), `${callId.replace(/[^\w-]/g, '_')}.html`);
  }

  /** The page the call passed: its text, or the file at `path`, which only a Session in Full access may pass. */
  async source(input: { html?: string; path?: string }, localImages: boolean): Promise<string> {
    if (input.html !== undefined && input.path === undefined) return input.html;
    if (input.path === undefined || input.html !== undefined)
      throw new HtmlRenderRefusal('Pass exactly one of html or path.');
    if (!localImages)
      throw new HtmlRenderRefusal('Pass html instead of path: only a Session in Full access may pass a path.');
    return this.readPageFile(input.path);
  }

  private async readPageFile(filePath: string): Promise<string> {
    const unreadable = new HtmlRenderRefusal(
      `${filePath} is not a readable HTML document. Pass an absolute path to a regular .html file that starts with <!doctype html> or <html>, or pass html instead.`,
    );
    const [first] = filePathCandidates(filePath).filter((candidate) => path.isAbsolute(candidate));
    if (first === undefined) throw unreadable;
    let real: string;
    try {
      real = await realpath(first);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HtmlRenderRefusal(
          `${filePath} does not exist. Write the file first or fix the path, or pass html instead.`,
        );
      }
      throw unreadable;
    }
    // The resolved file, so a link named .html reaches nothing else; never a file of the console's own.
    const dataDir = await realpath(this.dataDir).catch(() => this.dataDir);
    if (!HTML_FILE_EXTENSION.test(real) || real === dataDir || real.startsWith(`${dataDir}${path.sep}`))
      throw unreadable;
    const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
    if (handle === null) throw unreadable;
    try {
      const info = await handle.stat();
      // A second hard link could give any file an .html name.
      if (!info.isFile() || info.nlink !== 1) throw unreadable;
      if (info.size > HTML_RENDER_MAX_PAGE_BYTES) {
        throw new HtmlRenderRefusal(
          `${filePath} is ${formatMib(info.size)}; a page must be at most ${formatMib(HTML_RENDER_MAX_PAGE_BYTES)}.`,
        );
      }
      const html = (await handle.readFile()).toString('utf8');
      if (!HTML_DOCUMENT_START.test(html)) throw unreadable;
      return html;
    } finally {
      await handle.close();
    }
  }

  /** The page as it is kept and shown: checked, with its local images inlined and the bootstrap first. */
  async prepare(html: string, localImages: boolean): Promise<{ html: string; missing: string[] }> {
    const found = viewportHeightIn(html);
    if (found !== undefined) {
      throw new HtmlRenderRefusal(
        `The page uses a viewport height unit (${found}). The frame grows to fit the page, so a size that follows the viewport makes it grow again and again. Let content set the height, or use fixed pixel heights.`,
      );
    }
    const local = privateAddressesIn(html);
    if (local.length > 0) {
      throw new HtmlRenderRefusal(
        `The page names local or private network addresses, which a page cannot reach: ${local.join(', ')}. Inline the data, or use a public https address.`,
      );
    }
    // The bootstrap goes in first, so its head scan never runs over inlined image data.
    return inlineLocalImages(injectHtmlRenderBootstrap(html), localImages);
  }

  /** Publishes the page for `callId` and answers its reference. */
  async publish(
    sessionId: string,
    callId: string,
    input: { html?: string; path?: string; title: string; height: number },
    localImages: boolean,
  ): Promise<HtmlRender> {
    const source = await this.source(input, localImages);
    const prepared = await this.prepare(source, localImages);
    if (prepared.missing.length > 0) {
      throw new HtmlRenderRefusal(
        `These local images could not be read: ${prepared.missing.join(', ')}. Use absolute paths to existing image files, or remove them.`,
      );
    }
    const file = this.file(sessionId, callId);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, prepared.html);
    const heights = await this.measure(prepared.html);
    const row = {
      callId,
      sessionId,
      title: input.title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || 'HTML',
      height: clampHtmlRenderHeight(input.height),
      heights: JSON.stringify(heights),
    };
    try {
      this.store.db.insert(htmlRenders).values(row).onConflictDoUpdate({ target: htmlRenders.callId, set: row }).run();
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
    this.store.emit('agent_page.published', { session_id: sessionId, call_id: callId, kind: 'html_render' });
    return this.get(sessionId, callId);
  }

  /** The Session's published pages, oldest first. */
  list(sessionId: string): HtmlRender[] {
    return this.store.db
      .select()
      .from(htmlRenders)
      .where(eq(htmlRenders.sessionId, sessionId))
      .orderBy(asc(htmlRenders.createdAt))
      .all()
      .map(rowToRender);
  }

  get(sessionId: string, callId: string): HtmlRender {
    const row = this.store.db
      .select()
      .from(htmlRenders)
      .where(and(eq(htmlRenders.sessionId, sessionId), eq(htmlRenders.callId, callId)))
      .get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'No such page');
    return rowToRender(row);
  }

  /** The published page's HTML. */
  async document(sessionId: string, callId: string): Promise<string> {
    this.get(sessionId, callId);
    return readFile(this.file(sessionId, callId), 'utf8').catch(() => {
      throw new ApiError(404, ErrorCode.NotFound, 'No such page');
    });
  }

  /**
   * Runs `work` in a page of a Chrome of its own. After `limitMs`, the wait for a place included, it fails with `late`
   * and the Chrome closes: a page that never yields answers nothing, and would keep its place for good.
   */
  private async withPage<T>(
    { width, scheme, limitMs, late }: { width: number; scheme: 'light' | 'dark'; limitMs: number; late: Error },
    work: (page: import('playwright-core').Page) => Promise<T>,
  ): Promise<T> {
    const executable = this.chromePath();
    if (executable === null) {
      throw new ApiError(
        503,
        ErrorCode.ChromeMissing,
        'Chrome is not installed on this machine, so the page cannot be previewed.',
      );
    }
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const timeUp = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        over = true;
        reject(late);
      }, limitMs);
      timer.unref();
    });
    const run = async (): Promise<T> => {
      if (over) throw late;
      // Local and private addresses stay out of reach, as in the Session's frame.
      const proxy = await startPublicProxy();
      let browser: Browser | undefined;
      try {
        // Loaded with the first page: Playwright's code takes over 50 ms of the daemon's start to read.
        const { chromium } = await import('playwright-core');
        browser = await chromium
          .launch({
            executablePath: await ownChrome(executable, this.dataDir),
            headless: true,
            chromiumSandbox: chromeSandbox(),
            proxy: { server: proxy.url },
            args: [
              // WebRTC sends UDP past a proxy unless told otherwise.
              '--webrtc-ip-handling-policy=disable_non_proxied_udp',
              // The entries of Playwright's own list that change how a page loads: `page.route` breaks redirects without two.
              disableFeatures(
                'HttpsUpgrades',
                'PaintHolding',
                'AvoidCorsURLLoaderRestartOnRedirect',
                'BlockOriginHeaderModificationOnRedirect',
              ),
            ],
          })
          .catch((error: unknown) => {
            throw new ApiError(503, ErrorCode.ChromeMissing, startFailure(error));
          });
        return await Promise.race([timeUp, this.inPage(browser, width, scheme, work)]);
      } finally {
        await browser?.close().catch(() => undefined);
        proxy.stop();
      }
    };
    try {
      return await Promise.race([timeUp, this.places.run(run)]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async inPage<T>(
    browser: Browser,
    width: number,
    scheme: 'light' | 'dark',
    work: (page: import('playwright-core').Page) => Promise<T>,
  ): Promise<T> {
    const context = await browser.newContext({
      viewport: { width, height: 600 },
      colorScheme: scheme,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    // The page comes in through `setContent`, so a navigation of its top frame is the page leaving.
    await page.route('**/*', (route, request) =>
      request.isNavigationRequest() && request.frame() === page.mainFrame()
        ? route.abort('blockedbyclient')
        : route.fallback(),
    );
    return work(page);
  }

  /** The page's height at each width a frame may have; `[]` when Chrome is missing or slow. */
  private async measure(html: string): Promise<[number, number][]> {
    if (this.chromePath() === null) return [];
    try {
      const heights: [number, number][] = [];
      await this.withPage(
        {
          width: HTML_RENDER_MEASURE_WIDTHS[0],
          scheme: 'dark',
          limitMs: MEASURE_TIMEOUT_MS,
          late: new Error('measuring took too long'),
        },
        async (page) => {
          await page.setContent(html, { waitUntil: 'load' });
          for (const width of HTML_RENDER_MEASURE_WIDTHS) {
            await page.setViewportSize({ width, height: 600 });
            const height = await page.evaluate<number>(PAGE_HEIGHT);
            heights.push([width, clampHtmlRenderHeight(height)]);
          }
        },
      );
      return heights.sort(([left], [right]) => left - right);
    } catch (error) {
      this.logger.warn(`could not measure an HTML render; publishing it without heights: ${String(error)}`);
      return [];
    }
  }

  /** `html_preview`: the page in Chrome at `width`, as a PNG with its height and console output. */
  async preview(
    input: { html?: string; path?: string; width?: number; appearance?: 'light' | 'dark' },
    localImages: boolean,
  ): Promise<HtmlPreview> {
    const width = Math.min(
      MAX_PREVIEW_WIDTH,
      Math.max(MIN_PREVIEW_WIDTH, Math.round(input.width ?? HTML_RENDER_COLUMN_WIDTH)),
    );
    const source = await this.source(input, localImages);
    const found = viewportHeightIn(source);
    if (found !== undefined) {
      throw new HtmlRenderRefusal(
        `The page uses a viewport height unit (${found}). Let content set the height, or use fixed pixel heights.`,
      );
    }
    const inlined = await inlineLocalImages(injectHtmlRenderBootstrap(source), localImages);
    const consoleMessages: HtmlPreview['consoleMessages'] = [];
    const note = (level: HtmlPreview['consoleMessages'][number]['level'], text: string) => {
      if (consoleMessages.length < MAX_CONSOLE_MESSAGES) consoleMessages.push({ level, text: text.slice(0, 2000) });
    };
    const shot = await this.withPage(
      {
        width,
        scheme: input.appearance ?? 'dark',
        limitMs: this.previewLimitMs,
        late: new HtmlRenderRefusal(`The preview took longer than ${this.previewLimitMs / 1000} seconds.`),
      },
      async (page) => {
        page.on('console', (message) => {
          const type = message.type();
          note(
            type === 'error' ? 'error' : type === 'warning' ? 'warning' : type === 'info' ? 'info' : 'log',
            message.text(),
          );
        });
        page.on('pageerror', (error) => note('error', error.message));
        page.on('requestfailed', (request) =>
          note('error', `Failed to load ${request.url()}: ${request.failure()?.errorText ?? 'failed'}`),
        );
        await page.setContent(inlined.html, { waitUntil: 'load' });
        const contentHeight = await page.evaluate<number>(PAGE_HEIGHT);
        const capturedHeight = Math.min(contentHeight, 4000);
        await page.setViewportSize({ width, height: Math.max(1, capturedHeight) });
        const png = await page.screenshot({
          type: 'png',
          clip: { x: 0, y: 0, width, height: Math.max(1, capturedHeight) },
        });
        return { png: png.toString('base64'), contentHeight, capturedHeight };
      },
    );
    return {
      ...shot,
      width,
      consoleMessages,
      ...(inlined.missing.length === 0 ? {} : { missingImages: inlined.missing }),
    };
  }
}
