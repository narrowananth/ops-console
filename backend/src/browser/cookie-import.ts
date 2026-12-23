import { execFile } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type CookieSource, ErrorCode } from '@ops-console/shared';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { ApiError } from '../common/errors';

const run = promisify(execFile);

/** A cookie as Chrome's `addCookies` takes it. */
export type ImportedCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Seconds since 1970; -1 for a cookie that ends with the browser. */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
};

/** Chrome or Edge: its folder under the OS's app data and its Keychain or keyring name. */
type Chromium = { browser: string; mac: string; linux: string; keychain: string; secretApp: string };

const CHROMIUMS: Chromium[] = [
  {
    browser: 'Google Chrome',
    mac: 'Google/Chrome',
    linux: 'google-chrome',
    keychain: 'Chrome Safe Storage',
    secretApp: 'chrome',
  },
  {
    browser: 'Microsoft Edge',
    mac: 'Microsoft Edge',
    linux: 'microsoft-edge',
    keychain: 'Microsoft Edge Safe Storage',
    secretApp: 'chromium',
  },
];

export type CookieImportOptions = {
  /** The home folder whose browsers are read; the operator's own by default. */
  home?: string;
  platform?: NodeJS.Platform;
  /**
   * The password a Chromium browser encrypts its cookies with, from the macOS Keychain or the Linux keyring. Reading it
   * shows the system's own trust prompt.
   */
  safeStoragePassword?: (keychain: string, secretApp: string) => Promise<string | null>;
};

async function defaultPassword(keychain: string, secretApp: string, platform: NodeJS.Platform) {
  try {
    if (platform === 'darwin') {
      const { stdout } = await run('security', ['find-generic-password', '-w', '-s', keychain]);
      return stdout.trim() || null;
    }
    const { stdout } = await run('secret-tool', ['lookup', 'application', secretApp]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

const exists = (file: string) =>
  stat(file).then(
    (info) => info.isFile(),
    () => false,
  );

/** Without Full Disk Access macOS refuses Safari's files. */
const isDenied = (error: unknown) =>
  error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EACCES');

const SAFARI_DENIED =
  "Safari's cookies need Full Disk Access for Ops Console: System Settings › Privacy & Security › Full Disk Access";

/** Reads and imports cookies from the browsers on this machine. */
export class CookieImporter {
  private readonly home: string;
  private readonly platform: NodeJS.Platform;

  constructor(private readonly options: CookieImportOptions = {}) {
    this.home = options.home ?? os.homedir();
    this.platform = options.platform ?? process.platform;
  }

  private chromiumRoot(browser: Chromium): string | null {
    if (this.platform === 'darwin') return path.join(this.home, 'Library/Application Support', browser.mac);
    if (this.platform === 'linux') return path.join(this.home, '.config', browser.linux);
    return null;
  }

  private firefoxRoot(): string | null {
    if (this.platform === 'darwin') return path.join(this.home, 'Library/Application Support/Firefox/Profiles');
    if (this.platform === 'linux') return path.join(this.home, '.mozilla/firefox');
    if (this.platform === 'win32') return path.join(this.home, 'AppData/Roaming/Mozilla/Firefox/Profiles');
    return null;
  }

  /**
   * Safari's cookie file, sandboxed first. One macOS refuses for want of Full Disk Access still counts, so the import
   * can say so.
   */
  private async safariFile(): Promise<string | null> {
    if (this.platform !== 'darwin') return null;
    for (const file of [
      path.join(this.home, 'Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies'),
      path.join(this.home, 'Library/Cookies/Cookies.binarycookies'),
    ]) {
      const found = await stat(file).then(
        (info) => info.isFile(),
        (error: unknown) => isDenied(error),
      );
      if (found) return file;
    }
    return null;
  }

  /** Every browser profile with a cookie file, as `<kind>:<file>` ids. Chrome and Edge on Windows are left out: DPAPI. */
  async sources(): Promise<CookieSource[]> {
    const found: CookieSource[] = [];
    for (const browser of CHROMIUMS) {
      const root = this.chromiumRoot(browser);
      if (!root) continue;
      const names = await readdir(root).catch(() => [] as string[]);
      for (const name of names.filter((one) => one === 'Default' || /^Profile \d+$/.test(one)).sort()) {
        for (const file of [path.join(root, name, 'Network/Cookies'), path.join(root, name, 'Cookies')]) {
          if (!(await exists(file))) continue;
          found.push({ id: `chromium:${browser.browser}:${file}`, browser: browser.browser, profile: name });
          break;
        }
      }
    }
    const firefox = this.firefoxRoot();
    if (firefox) {
      for (const name of (await readdir(firefox).catch(() => [] as string[])).sort()) {
        const file = path.join(firefox, name, 'cookies.sqlite');
        if (await exists(file)) {
          found.push({ id: `firefox:${file}`, browser: 'Firefox', profile: name.replace(/^[a-z0-9]+\./, '') });
        }
      }
    }
    const safari = await this.safariFile();
    if (safari) found.push({ id: `safari:${safari}`, browser: 'Safari', profile: 'Default' });
    return found;
  }

  /** The cookies of one source, for the sites in `domains` (all with none). */
  async read(sourceId: string, domains: string[]): Promise<ImportedCookie[]> {
    const source = (await this.sources()).find((one) => one.id === sourceId);
    if (!source) throw new ApiError(404, ErrorCode.NotFound, 'No such browser profile on this machine');
    const file = sourceId.replace(/^(chromium:[^:]+:|firefox:|safari:)/, '');
    const cookies = sourceId.startsWith('firefox:')
      ? await withCopy(file, readFirefox)
      : sourceId.startsWith('safari:')
        ? await readSafari(file)
        : await this.readChromium(source.browser, file);
    const wanted = domains.map((one) => one.toLowerCase().replace(/^\./, ''));
    return wanted.length === 0
      ? cookies
      : cookies.filter((cookie) => {
          const host = cookie.domain.toLowerCase().replace(/^\./, '');
          return wanted.some((site) => host === site || host.endsWith(`.${site}`));
        });
  }

  private async readChromium(browserName: string, file: string): Promise<ImportedCookie[]> {
    const browser = CHROMIUMS.find((one) => one.browser === browserName);
    if (!browser) return [];
    const password = await (this.options.safeStoragePassword ?? ((k, a) => defaultPassword(k, a, this.platform)))(
      browser.keychain,
      browser.secretApp,
    );
    // Linux Chromium with no keyring encrypts with a fixed password.
    const keys = {
      v10: pbkdf2Sync(
        this.platform === 'linux' ? 'peanuts' : (password ?? ''),
        'saltysalt',
        this.platform === 'darwin' ? 1003 : 1,
        16,
        'sha1',
      ),
      v11: password ? pbkdf2Sync(password, 'saltysalt', this.platform === 'darwin' ? 1003 : 1, 16, 'sha1') : null,
    };
    if (this.platform === 'darwin' && !password) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `${browserName}'s cookie key was not given: allow Ops Console in the Keychain prompt, then try again.`,
      );
    }
    return withCopy(file, (db) => readChromiumRows(db, keys));
  }
}

/** Opens a copy: the browser holds its own file locked while it runs. */
async function withCopy<T>(file: string, read: (db: Database.Database) => T): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ops-console-cookies-'));
  try {
    const copy = path.join(dir, 'cookies.sqlite');
    await copyFile(file, copy);
    for (const suffix of ['-wal', '-shm']) await copyFile(`${file}${suffix}`, `${copy}${suffix}`).catch(() => {});
    const db = new Database(copy, { readonly: true, fileMustExist: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, ErrorCode.ValidationFailed, 'The browser’s cookie file could not be read');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function readSafari(file: string): Promise<ImportedCookie[]> {
  const data = await readFile(file).catch((error: unknown) => {
    if (isDenied(error)) throw new ApiError(409, ErrorCode.InvalidState, SAFARI_DENIED);
    throw new ApiError(422, ErrorCode.ValidationFailed, 'The browser’s cookie file could not be read');
  });
  const cookies = parseBinaryCookies(data);
  if (!cookies) throw new ApiError(422, ErrorCode.ValidationFailed, 'The browser’s cookie file could not be read');
  const now = Date.now() / 1000;
  return cookies.filter((one) => one.expires === -1 || one.expires >= now);
}

/** Safari counts seconds since 2001. */
const MAC_EPOCH_OFFSET = 978_307_200;

/**
 * Safari's `Cookies.binarycookies`: `cook`, then big-endian page count and sizes. A page holds little-endian cookie
 * offsets; a cookie, its flags, offsets to NUL-ended strings, and expiry at byte 40 as a float64. Null when it is not one.
 */
export function parseBinaryCookies(data: Buffer): ImportedCookie[] | null {
  try {
    if (data.subarray(0, 4).toString('latin1') !== 'cook') return null;
    const pages = data.readUInt32BE(4);
    let start = 8 + pages * 4;
    const cookies: ImportedCookie[] = [];
    for (let index = 0; index < pages; index++) {
      const size = data.readUInt32BE(8 + index * 4);
      const page = data.subarray(start, start + size);
      start += size;
      if (page.readUInt32BE(0) !== 0x100) return null;
      const count = page.readUInt32LE(4);
      for (let one = 0; one < count; one++) {
        const offset = page.readUInt32LE(8 + one * 4);
        const record = page.subarray(offset, offset + page.readUInt32LE(offset));
        const flags = record.readUInt32LE(8);
        const text = (at: number) => {
          const from = record.readUInt32LE(at);
          const end = record.indexOf(0, from);
          if (end < 0) throw new RangeError('A cookie string runs past its record');
          return record.subarray(from, end).toString('utf8');
        };
        const expires = record.readDoubleLE(40) + MAC_EPOCH_OFFSET;
        // Safari does not write SameSite here; Lax is Chrome's own default.
        cookies.push(cookie(text(20), text(28), text(16), text(24), expires, flags & 4 ? 1 : 0, flags & 1, 1));
      }
    }
    return cookies;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

const SAME_SITE: Record<number, ImportedCookie['sameSite']> = { 0: 'None', 1: 'Lax', 2: 'Strict' };

const firefoxRow = z.object({
  name: z.string(),
  value: z.string(),
  host: z.string(),
  path: z.string(),
  expiry: z.number(),
  isSecure: z.number(),
  isHttpOnly: z.number(),
  sameSite: z.number(),
});

function readFirefox(db: Database.Database): ImportedCookie[] {
  const rows = z
    .array(firefoxRow)
    .parse(db.prepare('SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies').all());
  const now = Date.now() / 1000;
  return rows.flatMap((row) => {
    // Newer Firefox counts milliseconds.
    const expires = row.expiry > 1e11 ? row.expiry / 1000 : row.expiry;
    if (expires > 0 && expires < now) return [];
    return [cookie(row.name, row.value, row.host, row.path, expires, row.isHttpOnly, row.isSecure, row.sameSite)];
  });
}

const chromiumRow = z.object({
  name: z.string(),
  value: z.string(),
  encrypted_value: z.instanceof(Buffer),
  host_key: z.string(),
  path: z.string(),
  expires_utc: z.union([z.number(), z.bigint()]),
  is_secure: z.number(),
  is_httponly: z.number(),
  samesite: z.number(),
});

/** Chrome counts microseconds since 1601. */
const CHROME_EPOCH_OFFSET = 11_644_473_600;

function readChromiumRows(db: Database.Database, keys: { v10: Buffer; v11: Buffer | null }): ImportedCookie[] {
  const version = Number(
    (db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string } | undefined)?.value ?? 0,
  );
  const rows = z
    .array(chromiumRow)
    .parse(
      db
        .prepare(
          'SELECT name, value, encrypted_value, host_key, path, expires_utc, is_secure, is_httponly, samesite FROM cookies',
        )
        .all(),
    );
  const now = Date.now() / 1000;
  return rows.flatMap((row) => {
    const micro = Number(row.expires_utc);
    const expires = micro === 0 ? -1 : micro / 1e6 - CHROME_EPOCH_OFFSET;
    if (expires > 0 && expires < now) return [];
    const value = row.value || decrypt(row.encrypted_value, keys, version);
    if (value === null) return [];
    return [cookie(row.name, value, row.host_key, row.path, expires, row.is_httponly, row.is_secure, row.samesite)];
  });
}

/** A `v10` or `v11` value: AES-128-CBC; since version 24 the text starts with a 32-byte hash of the host. */
export function decrypt(data: Buffer, keys: { v10: Buffer; v11: Buffer | null }, version: number): string | null {
  const prefix = data.subarray(0, 3).toString();
  const key = prefix === 'v10' ? keys.v10 : prefix === 'v11' ? keys.v11 : null;
  if (!key) return null;
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    const plain = Buffer.concat([decipher.update(data.subarray(3)), decipher.final()]);
    return (version >= 24 ? plain.subarray(32) : plain).toString('utf8');
  } catch {
    return null;
  }
}

function cookie(
  name: string,
  value: string,
  domain: string,
  pathName: string,
  expires: number,
  httpOnly: number,
  secure: number,
  sameSite: number,
): ImportedCookie {
  const site = SAME_SITE[sameSite] ?? 'Lax';
  return {
    name,
    value,
    domain,
    path: pathName || '/',
    expires: expires > 0 ? Math.floor(expires) : -1,
    httpOnly: httpOnly === 1,
    // Chrome refuses `SameSite=None` without Secure.
    secure: secure === 1 || site === 'None',
    sameSite: site,
  };
}

/** Reads a cookie jar file the daemon wrote; a missing or broken one is empty. */
export async function readJar(file: string): Promise<ImportedCookie[]> {
  try {
    return z
      .array(
        z.object({
          name: z.string(),
          value: z.string(),
          domain: z.string(),
          path: z.string(),
          expires: z.number(),
          httpOnly: z.boolean(),
          secure: z.boolean(),
          sameSite: z.enum(['Strict', 'Lax', 'None']),
        }),
      )
      .parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return [];
  }
}
