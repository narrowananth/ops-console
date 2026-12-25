import { createReadStream, type FSWatcher, watch } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  BUILT_IN_THEME_IDS,
  EMPTY_THEME_DEFAULTS,
  ErrorCode,
  isPublishableThemeId,
  MAX_THEME_BACKGROUND_BYTES,
  MAX_THEME_FILE_BYTES,
  MAX_THEME_FILES,
  MAX_THEME_TOTAL_BYTES,
  type PublishedTheme,
  type PublishedThemeFile,
  publishedThemeFileHasColors,
  publishedThemeFileSchema,
  STANDARD_THEME_ID,
  THEME_BACKGROUND_EXTENSIONS,
  THEME_DEFAULTS_FILE,
  THEMES_DIR,
  type ThemeDefaults,
  type ThemeDefaultsInput,
  type ThemesState,
  themeDefaultsSchema,
} from '@ops-console/shared';
import { AgentRuntime } from '../agent/runtime';
import type { ThemeTools } from '../agent/theme-tools';
import { DATA_DIR } from '../common/data-dir';
import { ApiError, validationFailed } from '../common/errors';
import type { ServedFile } from '../common/serve-file';
import { WsHub } from '../common/ws-hub';

const SETTLE_MS = 100;
const IMAGE_TYPES: Record<(typeof THEME_BACKGROUND_EXTENSIONS)[number], string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

/** The image kind its first bytes say, or null for anything else. */
function imageExtension(head: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Ids the Environment theme may name besides a Published theme: the standard theme and the built-ins. */
const BUILT_IN_IDS: ReadonlySet<string> = new Set([STANDARD_THEME_ID, ...BUILT_IN_THEME_IDS]);

/**
 * Published themes: `<id>.json` files in the data folder's `themes/`, with an optional background image beside each, and
 * the Environment theme and mode in `theme-defaults.json`. Every browser of this console draws them; a change on disk,
 * by the API, the CLI or by hand, sends `themes.changed`.
 */
@Injectable()
export class ThemesService implements ThemeTools, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('themes');
  readonly dir: string;
  private readonly defaultsFile: string;
  private watchers: FSWatcher[] = [];
  private settle: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(WsHub) private readonly hub: WsHub,
    @Optional() @Inject(AgentRuntime) runtime: AgentRuntime | null = null,
  ) {
    runtime?.setThemeTools(this);
    this.dir = path.join(dataDir, THEMES_DIR);
    this.defaultsFile = path.join(dataDir, THEME_DEFAULTS_FILE);
  }

  async onApplicationBootstrap(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const changed = () => {
      if (this.settle) clearTimeout(this.settle);
      this.settle = setTimeout(() => this.emit(), SETTLE_MS);
    };
    try {
      this.watchers = [
        watch(this.dir, changed),
        watch(this.dataDir, (_kind, name) => {
          if (name === THEME_DEFAULTS_FILE) changed();
        }),
      ];
    } catch (error) {
      this.log.warn(`cannot watch the themes folder: ${(error as Error).message}`);
    }
  }

  onModuleDestroy(): void {
    for (const watcher of this.watchers) watcher.close();
    if (this.settle) clearTimeout(this.settle);
  }

  async state(): Promise<ThemesState> {
    return { defaults: await this.defaults(), themes: await this.published(), themes_dir: this.dir };
  }

  /** Writes `<id>.json`; an id the console reserves, or a file with no colours, is refused. */
  async publish(id: string, file: PublishedThemeFile): Promise<ThemesState> {
    if (!isPublishableThemeId(id)) throw validationFailed(`"${id}" cannot be a Published theme's id`);
    if (!publishedThemeFileHasColors(file)) {
      throw validationFailed('a Published theme needs a canvas and an accent, or colors');
    }
    const text = `${JSON.stringify({ version: 1, ...file }, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_THEME_FILE_BYTES) throw validationFailed('the theme file is too large');
    await this.writeAtomic(path.join(this.dir, `${id}.json`), text);
    return this.changed();
  }

  async unpublish(id: string): Promise<ThemesState> {
    if (!isPublishableThemeId(id)) throw new ApiError(404, ErrorCode.NotFound, 'No such Published theme');
    await rm(path.join(this.dir, `${id}.json`), { force: true });
    for (const extension of THEME_BACKGROUND_EXTENSIONS)
      await rm(path.join(this.dir, `${id}.${extension}`), { force: true });
    const defaults = await this.defaults();
    if (defaults.theme === id) await this.writeDefaults({ ...defaults, theme: '', theme_set_at: now() });
    return this.changed();
  }

  async setDefaults(input: ThemeDefaultsInput, byAgent = false): Promise<ThemesState> {
    if (input.theme_id !== undefined && input.theme !== undefined) await this.publish(input.theme_id, input.theme);
    const defaults = await this.defaults();
    const next: ThemeDefaults = { ...defaults, set_by_agent: byAgent };
    if (input.theme_id !== undefined) {
      const known =
        BUILT_IN_IDS.has(input.theme_id) || (await this.published()).some((theme) => theme.id === input.theme_id);
      if (!known) throw new ApiError(404, ErrorCode.NotFound, `No theme "${input.theme_id}" is published or built in`);
      next.theme = input.theme_id === STANDARD_THEME_ID ? '' : input.theme_id;
      next.theme_set_at = now();
    }
    if (input.appearance !== undefined) {
      next.appearance = input.appearance;
      next.appearance_set_at = now();
    }
    await this.writeDefaults(next);
    return this.changed();
  }

  /** Back to the standard theme as the Environment theme, and no Environment mode. */
  async clearDefaults(): Promise<ThemesState> {
    await this.writeDefaults({ ...EMPTY_THEME_DEFAULTS, theme_set_at: now() });
    return this.changed();
  }

  /** Saves an image as the theme's background, replacing any other. */
  async setBackground(id: string, body: Readable): Promise<ThemesState> {
    if (!(await this.published()).some((theme) => theme.id === id)) {
      throw new ApiError(404, ErrorCode.NotFound, 'No such Published theme');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      size += (chunk as Buffer).length;
      if (size > MAX_THEME_BACKGROUND_BYTES) throw validationFailed('a background image holds at most 16 MB');
      chunks.push(chunk as Buffer);
    }
    const bytes = Buffer.concat(chunks);
    const extension = imageExtension(bytes);
    if (!extension) throw validationFailed('a background image is a JPEG, PNG or WebP file');
    for (const other of THEME_BACKGROUND_EXTENSIONS) await rm(path.join(this.dir, `${id}.${other}`), { force: true });
    await this.writeAtomic(path.join(this.dir, `${id}.${extension}`), bytes);
    return this.changed();
  }

  async removeBackground(id: string): Promise<ThemesState> {
    if (!isPublishableThemeId(id)) throw new ApiError(404, ErrorCode.NotFound, 'No such Published theme');
    for (const extension of THEME_BACKGROUND_EXTENSIONS)
      await rm(path.join(this.dir, `${id}.${extension}`), { force: true });
    return this.changed();
  }

  async background(id: string): Promise<ServedFile> {
    const found = isPublishableThemeId(id) ? await this.backgroundFile(id) : null;
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'That theme has no background image');
    return {
      type: IMAGE_TYPES[found.extension],
      size: found.size,
      modifiedMs: found.modifiedMs,
      read: (range?: { start: number; end: number }) => createReadStream(found.file, range),
    };
  }

  private async backgroundFile(id: string) {
    for (const extension of THEME_BACKGROUND_EXTENSIONS) {
      const file = path.join(this.dir, `${id}.${extension}`);
      const info = await stat(file).catch(() => null);
      if (info?.isFile() && info.size <= MAX_THEME_BACKGROUND_BYTES) {
        return { file, extension, size: info.size, modifiedMs: info.mtimeMs };
      }
    }
    return null;
  }

  private async defaults(): Promise<ThemeDefaults> {
    const text = await readFile(this.defaultsFile, 'utf8').catch(() => null);
    if (text === null) return EMPTY_THEME_DEFAULTS;
    try {
      const parsed = themeDefaultsSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : EMPTY_THEME_DEFAULTS;
    } catch {
      return EMPTY_THEME_DEFAULTS;
    }
  }

  /** The readable theme files, by name, up to the count and total size browsers keep; the rest are skipped. */
  private async published(): Promise<PublishedTheme[]> {
    const names = (await readdir(this.dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .slice(0, MAX_THEME_FILES);
    const themes: PublishedTheme[] = [];
    let total = 0;
    for (const name of names) {
      const id = name.slice(0, -'.json'.length);
      if (!isPublishableThemeId(id)) continue;
      const file = path.join(this.dir, name);
      const info = await stat(file).catch(() => null);
      if (!info?.isFile() || info.size > MAX_THEME_FILE_BYTES || total + info.size > MAX_THEME_TOTAL_BYTES) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        this.log.warn(`${name} is not JSON; skipped`);
        continue;
      }
      const parsed = publishedThemeFileSchema.safeParse(raw);
      if (!parsed.success || !publishedThemeFileHasColors(parsed.data)) {
        this.log.warn(`${name} is not a theme file; skipped`);
        continue;
      }
      total += info.size;
      const background = await this.backgroundFile(id);
      themes.push({
        ...parsed.data,
        id,
        ...(background ? { background: `${background.size}-${Math.round(background.modifiedMs)}` } : {}),
      });
    }
    return themes;
  }

  private async writeDefaults(defaults: ThemeDefaults): Promise<void> {
    await this.writeAtomic(this.defaultsFile, `${JSON.stringify(defaults, null, 2)}\n`);
  }

  private async writeAtomic(file: string, data: string | Buffer): Promise<void> {
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, data);
    await rename(temp, file);
  }

  private async changed(): Promise<ThemesState> {
    this.emit();
    return this.state();
  }

  private emit(): void {
    this.hub.publish({ event: 'themes.changed', at: now(), data: {} });
  }
}

const now = () => new Date().toISOString();
