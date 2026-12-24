// Follows t3code's packages/shared/src/openVsxThemes.ts (MIT, Copyright (c) 2026 T3 Tools Inc.); see NOTICE.
import { createHash } from 'node:crypto';
import {
  isVsCodeThemeFile,
  numberedThemeName,
  type OpenVsxSort,
  type OpenVsxThemeExtension,
  pairVsCodeThemes,
  parseJsonc,
  parseVsCodeThemeFile,
  resolveThemeLabelCollisions,
  type ThemeDefinition,
  themeIdFromName,
  truncateThemeName,
} from '@ops-console/shared';
import { ZipFile } from './zip';

const MAX_VSIX_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const REQUEST_MS = 10_000;
const MAX_THEMES_PER_EXTENSION = 40;
const MAX_INCLUDE_DEPTH = 8;
const MAX_TOKEN_RULES = 2_000;
const SUPPORTED_LICENSES = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MPL-2.0',
  'Unlicense',
]);

type Detail = OpenVsxThemeExtension & { manifest_url: string; sha256_url: string; vsix_url: string };
type ThemeContribution = { label?: unknown; uiTheme?: unknown; path?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An Open VSX request failed or answered something unusable; the message is safe to show. */
export class OpenVsxError extends Error {}

const shortHash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);

/**
 * Open VSX's theme search and import, run by the daemon so a browser on any device can use them. Every address it
 * follows is on the registry's own origin, every download is capped and an import checks the package's SHA-256.
 */
export class OpenVsx {
  constructor(private readonly base = 'https://open-vsx.org') {}

  async search(query: string, sort: OpenVsxSort): Promise<OpenVsxThemeExtension[]> {
    const url = new URL('/api/-/search', this.base);
    if (query.trim()) url.searchParams.set('query', query.trim());
    url.searchParams.set('category', 'Themes');
    url.searchParams.set('sortBy', sort);
    url.searchParams.set('sortOrder', 'desc');
    url.searchParams.set('size', '16');
    const body = await this.json(url.toString(), 'Open VSX search is unavailable right now.');
    if (!isRecord(body) || !Array.isArray(body.extensions))
      throw new OpenVsxError('Open VSX answered an unreadable search.');
    const names = body.extensions.flatMap((one) =>
      isRecord(one) && typeof one.namespace === 'string' && typeof one.name === 'string'
        ? [`${one.namespace}.${one.name}`]
        : [],
    );
    const details = await Promise.allSettled(names.slice(0, 16).map((id) => this.detail(id)));
    const found = details.flatMap((result) => (result.status === 'fulfilled' && result.value ? [result.value] : []));
    if (names.length > 0 && details.every((result) => result.status === 'rejected')) {
      throw new OpenVsxError('Open VSX theme details are unavailable right now.');
    }
    return found.slice(0, 8).map(({ manifest_url: _m, sha256_url: _s, vsix_url: _v, ...extension }) => extension);
  }

  /** The extension's colour themes as definitions, each in the extension's collection. */
  async import(id: string): Promise<ThemeDefinition[]> {
    const extension = await this.detail(id);
    if (!extension) throw new OpenVsxError('That extension has no colour themes under a licence the console can use.');
    const bytes = await this.bytes(extension.vsix_url, MAX_VSIX_BYTES, 'That Open VSX theme could not be downloaded.');
    const checksum = (await this.text(extension.sha256_url, 'That Open VSX theme has no readable checksum.'))
      .trim()
      .split(/\s+/)[0];
    if (!checksum || !/^[a-f\d]{64}$/i.test(checksum))
      throw new OpenVsxError('That Open VSX theme has an invalid checksum.');
    if (createHash('sha256').update(bytes).digest('hex') !== checksum.toLowerCase()) {
      throw new OpenVsxError('That Open VSX theme failed its integrity check.');
    }
    let zip: ZipFile;
    try {
      zip = new ZipFile(bytes);
    } catch (error) {
      throw new OpenVsxError((error as Error).message);
    }
    const manifest = parseObject(zip.text('extension/package.json'), 'The extension manifest');
    if (
      typeof manifest.publisher !== 'string' ||
      typeof manifest.name !== 'string' ||
      `${manifest.publisher}.${manifest.name}`.toLowerCase() !== extension.id.toLowerCase() ||
      manifest.version !== extension.version
    ) {
      throw new OpenVsxError('That extension package does not match the Open VSX theme picked.');
    }
    if (
      typeof manifest.license !== 'string' ||
      manifest.license.trim().toLowerCase() !== extension.license.toLowerCase()
    ) {
      throw new OpenVsxError('That extension package does not match its advertised licence.');
    }
    const contributions = themeContributions(manifest);
    if (contributions.length === 0) throw new OpenVsxError('That extension has no colour themes.');
    if (contributions.length > MAX_THEMES_PER_EXTENSION) {
      throw new OpenVsxError('That extension has too many colour themes to import safely.');
    }
    const parsed: { theme: ThemeDefinition; sourceName: string; sourcePath: string }[] = [];
    const cache = new Map<string, Record<string, unknown>>();
    for (const contribution of contributions) {
      try {
        if (typeof contribution.path !== 'string') throw new Error('theme path is missing');
        const filePath = packagePath(contribution.path);
        const value = loadTheme(zip, filePath, cache, new Set());
        const type = contributionType(contribution.uiTheme);
        const label =
          typeof contribution.label === 'string' && contribution.label.trim()
            ? contribution.label.trim()
            : extension.name;
        const decorated = { ...value, displayName: label, ...(type ? { type } : {}) };
        if (!isVsCodeThemeFile(decorated)) throw new Error('not a VS Code colour theme');
        parsed.push({
          theme: parseVsCodeThemeFile(decorated),
          sourceName: filePath.split('/').at(-1) ?? filePath,
          sourcePath: filePath,
        });
      } catch {
        throw new OpenVsxError('One or more colour themes in that extension could not be imported safely.');
      }
    }
    const key = extension.id.toLowerCase();
    const themeId = (source: string) => `ovx-theme-${shortHash(`${key}:${source}`)}`;
    const seenPaths = new Map<string, number>();
    const resolved = resolveThemeLabelCollisions(parsed).map((theme, index) => {
      const source = parsed[index]?.sourcePath ?? String(index);
      const seen = seenPaths.get(source) ?? 0;
      seenPaths.set(source, seen + 1);
      return { ...theme, id: themeId(seen === 0 ? source : `${source}\0${seen}`) };
    });
    const paired = pairVsCodeThemes(resolved, {
      pairedId: (light, dark) => themeId([light.id, dark.id].sort().join(':')),
    });
    const labels = new Set<string>();
    const collection = {
      id: extension.collection_id,
      label: truncateThemeName(extension.name).trim() || extension.id.slice(0, 48),
    };
    return paired.map((theme) => {
      let label = theme.label;
      for (let suffix = 2; labels.has(themeIdFromName(label)) && suffix < 100; suffix += 1) {
        label = numberedThemeName(theme.label, ` ${suffix}`);
      }
      labels.add(themeIdFromName(label));
      return { ...theme, label, collection };
    });
  }

  private async detail(id: string): Promise<Detail | null> {
    const [namespace = '', name = ''] = id.split('.');
    const value = await this.json(
      new URL(`/api/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`, this.base).toString(),
      'Open VSX theme details are unavailable.',
    );
    if (!isRecord(value) || !isRecord(value.files))
      throw new OpenVsxError('Open VSX answered malformed theme details.');
    const text = (field: unknown) => (typeof field === 'string' ? field.trim() : '');
    const files = value.files;
    const ns = text(value.namespace);
    const extensionName = text(value.name);
    const version = text(value.version);
    const license = text(value.license);
    const manifestUrl = this.trusted(files.manifest);
    const sha256Url = this.trusted(files.sha256);
    const vsixUrl = this.trusted(files.download);
    if (!ns || !extensionName || !version || !manifestUrl || !sha256Url || !vsixUrl) {
      throw new OpenVsxError('Open VSX answered malformed theme details.');
    }
    if (!SUPPORTED_LICENSES.has(license)) return null;
    const manifest = parseObject(
      await this.text(manifestUrl, 'That extension has no readable manifest.'),
      'The manifest',
    );
    if (themeContributions(manifest).length === 0) return null;
    const fullId = `${ns}.${extensionName}`;
    const collection = `open-vsx:${fullId.toLowerCase()}`;
    return {
      id: fullId,
      collection_id: /^[a-z0-9][a-z0-9.:-]{0,127}$/.test(collection) ? collection : `open-vsx:${shortHash(fullId)}`,
      name: text(value.displayName) || extensionName,
      publisher: ns,
      description: text(value.description),
      download_count: typeof value.downloadCount === 'number' ? value.downloadCount : 0,
      icon_url: this.trusted(files.icon),
      source_url: publicUrl(value.repository) ?? publicUrl(value.homepage),
      version,
      license,
      manifest_url: manifestUrl,
      sha256_url: sha256Url,
      vsix_url: vsixUrl,
    };
  }

  /** An address on the registry's own origin, or null. */
  private trusted(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.origin === new URL(this.base).origin ? url.toString() : null;
    } catch {
      return null;
    }
  }

  private async bytes(url: string, limit: number, failure: string): Promise<Buffer> {
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_MS * 3) });
    } catch {
      throw new OpenVsxError(failure);
    }
    if (!response.ok) throw new OpenVsxError(failure);
    if (Number(response.headers.get('content-length')) > limit)
      throw new OpenVsxError('Open VSX sent more than expected.');
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > limit) throw new OpenVsxError('Open VSX sent more than expected.');
    return body;
  }

  private async text(url: string, failure: string): Promise<string> {
    return (await this.bytes(url, MAX_JSON_BYTES, failure)).toString('utf8');
  }

  private async json(url: string, failure: string): Promise<unknown> {
    const text = await this.text(url, failure);
    try {
      return JSON.parse(text);
    } catch {
      throw new OpenVsxError(failure);
    }
  }
}

function publicUrl(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : isRecord(value) && typeof value.url === 'string' ? value.url : null;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseObject(source: string, what: string): Record<string, unknown> {
  const value = parseJsonc(source);
  if (!isRecord(value)) throw new OpenVsxError(`${what} is not valid JSON.`);
  return value;
}

function themeContributions(manifest: Record<string, unknown>): ThemeContribution[] {
  const contributes = isRecord(manifest.contributes) ? manifest.contributes : null;
  return Array.isArray(contributes?.themes) ? (contributes.themes.filter(isRecord) as ThemeContribution[]) : [];
}

function contributionType(uiTheme: unknown): string | null {
  if (uiTheme === 'vs') return 'light';
  if (uiTheme === 'vs-dark') return 'dark';
  return uiTheme === 'hc-black' || uiTheme === 'hc-light' ? uiTheme : null;
}

/** A path inside the package, relative to `from`'s folder; one that leaves the package throws. */
export function packagePath(relative: string, from = 'extension/'): string {
  if (relative.length > 1024 || relative.includes('\0') || relative.startsWith('/') || /^[a-zA-Z]:/.test(relative)) {
    throw new Error('Theme path is not a safe relative package path.');
  }
  const segments = from.split('/').slice(0, -1);
  for (const segment of relative.replaceAll('\\', '/').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length <= 1) throw new Error('Theme path leaves the extension package.');
      segments.pop();
    } else segments.push(segment);
  }
  if (segments[0] !== 'extension') segments.unshift('extension');
  return segments.join('/');
}

function loadTheme(
  zip: ZipFile,
  filePath: string,
  cache: Map<string, Record<string, unknown>>,
  ancestors: Set<string>,
): Record<string, unknown> {
  if (ancestors.size >= MAX_INCLUDE_DEPTH) throw new Error('Theme includes are nested too deeply.');
  if (ancestors.has(filePath)) throw new Error('Theme includes contain a cycle.');
  const cached = cache.get(filePath);
  if (cached) return cached;
  const raw = parseObject(zip.text(filePath), filePath);
  const value: Record<string, unknown> = {
    colors: isRecord(raw.colors) ? raw.colors : {},
    ...(Array.isArray(raw.tokenColors) ? { tokenColors: raw.tokenColors.slice(0, MAX_TOKEN_RULES) } : {}),
  };
  if (typeof raw.tokenColors === 'string' && raw.tokenColors.trim()) {
    const rules = parsePlistTheme(zip.text(packagePath(raw.tokenColors, filePath)));
    value.tokenColors = rules;
    // VS Code takes a token file's unscoped rule as the editor's text colour.
    const unscoped = rules.findLast((rule) => isRecord(rule) && !rule.scope && isRecord(rule.settings));
    const foreground = isRecord(unscoped) && isRecord(unscoped.settings) ? unscoped.settings.foreground : undefined;
    if (typeof foreground === 'string') value.colors = { ...(value.colors as object), 'editor.foreground': foreground };
  }
  if (typeof raw.include !== 'string') {
    cache.set(filePath, value);
    return value;
  }
  const base = loadTheme(zip, packagePath(raw.include, filePath), cache, new Set([...ancestors, filePath]));
  const merged = {
    ...base,
    ...value,
    colors: { ...(base.colors as object), ...(value.colors as object) },
    tokenColors: [base.tokenColors, value.tokenColors].flatMap((rules) => (Array.isArray(rules) ? rules : [])),
  };
  cache.set(filePath, merged);
  return merged;
}

/**
 * A TextMate `.tmTheme` plist's `settings` array. Reads `dict`, `array`, `key` and `string` elements, which is all a
 * colour theme holds. A comment or declaration left open runs to the end of the file.
 */
export function parsePlistTheme(source: string): unknown[] {
  const tokens =
    source.replace(/<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!DOCTYPE[^>]*(?:>|$)/g, '').match(/<[^<>]+>|[^<]+/g) ??
    [];
  let at = 0;
  const decode = (text: string) =>
    text
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  const skipSpace = () => {
    while (at < tokens.length && !(tokens[at] ?? '').startsWith('<') && !(tokens[at] ?? '').trim()) at += 1;
  };
  const textUntil = (close: string) => {
    let text = '';
    while (at < tokens.length && tokens[at] !== close) text += tokens[at++] ?? '';
    at += 1;
    return decode(text);
  };
  const value = (): unknown => {
    skipSpace();
    const open = tokens[at++] ?? '';
    if (/^<dict\s*\/>$/.test(open)) return {};
    if (/^<array\s*\/>$/.test(open)) return [];
    if (/^<string\s*\/>$/.test(open)) return '';
    if (open === '<dict>') {
      const entries: Record<string, unknown> = {};
      for (skipSpace(); at < tokens.length && tokens[at] !== '</dict>'; skipSpace()) {
        if (tokens[at] !== '<key>') throw new Error('not a TextMate theme');
        at += 1;
        entries[textUntil('</key>')] = value();
      }
      at += 1;
      return entries;
    }
    if (open === '<array>') {
      const items: unknown[] = [];
      for (skipSpace(); at < tokens.length && tokens[at] !== '</array>'; skipSpace()) items.push(value());
      at += 1;
      return items;
    }
    if (open === '<string>') return textUntil('</string>');
    const name = /^<(\w+)/.exec(open)?.[1];
    if (name && !open.endsWith('/>')) textUntil(`</${name}>`);
    return undefined;
  };
  skipSpace();
  if (!(tokens[at] ?? '').startsWith('<plist')) throw new Error('not a TextMate theme');
  at += 1;
  const theme = value();
  if (!isRecord(theme) || !Array.isArray(theme.settings)) throw new Error('not a TextMate theme');
  return theme.settings.slice(0, MAX_TOKEN_RULES);
}
