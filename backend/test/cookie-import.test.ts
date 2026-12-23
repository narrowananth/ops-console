import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CookieImporter } from '../src/browser/cookie-import';

const SAFARI = 'Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies';
/** Seconds from 1970 to 2001, where Safari counts from. */
const MAC_EPOCH = 978_307_200;

type Fixture = { domain: string; name: string; path: string; value: string; flags: number; expires: number };

/** One cookie record as Safari writes it: header, then domain, name, path and value strings. */
function record(one: Fixture): Buffer {
  const strings = [one.domain, one.name, one.path, one.value].map((text) => Buffer.from(`${text}\0`));
  const head = Buffer.alloc(56);
  let at = head.length;
  const offsets = strings.map((text) => {
    const here = at;
    at += text.length;
    return here;
  });
  head.writeUInt32LE(at, 0);
  head.writeUInt32LE(one.flags, 8);
  for (const [index, offset] of offsets.entries()) head.writeUInt32LE(offset, 16 + index * 4);
  head.writeDoubleLE(one.expires - MAC_EPOCH, 40);
  head.writeDoubleLE(Date.now() / 1000 - MAC_EPOCH, 48);
  return Buffer.concat([head, ...strings]);
}

function page(cookies: Fixture[]): Buffer {
  const records = cookies.map(record);
  const head = Buffer.alloc(8 + records.length * 4 + 4);
  head.writeUInt32BE(0x100, 0);
  head.writeUInt32LE(records.length, 4);
  let at = head.length;
  records.forEach((one, index) => {
    head.writeUInt32LE(at, 8 + index * 4);
    at += one.length;
  });
  return Buffer.concat([head, ...records]);
}

function binarycookies(pages: Fixture[][]): Buffer {
  const bodies = pages.map(page);
  const head = Buffer.alloc(8 + bodies.length * 4);
  head.write('cook', 0, 'latin1');
  head.writeUInt32BE(bodies.length, 4);
  for (const [index, one] of bodies.entries()) head.writeUInt32BE(one.length, 8 + index * 4);
  return Buffer.concat([head, ...bodies, Buffer.alloc(8)]);
}

function home(): string {
  return mkdtempSync(path.join(tmpdir(), 'ops-console-cookie-import-'));
}

function writeSafari(dir: string, data: Buffer, file = SAFARI): string {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, data);
  return full;
}

const later = Math.floor(Date.now() / 1000) + 86_400;

describe('importing cookies from Safari', () => {
  it('reads every page of Safari’s cookie file, for the sites asked', async () => {
    const dir = home();
    const file = writeSafari(
      dir,
      binarycookies([
        [
          { domain: '.example.com', name: 'sid', path: '/', value: 'abc', flags: 5, expires: later },
          { domain: 'app.example.com', name: 'theme', path: '/app', value: 'dark', flags: 0, expires: later },
        ],
        [
          { domain: 'example.org', name: 'old', path: '/', value: 'x', flags: 0, expires: 1_000_000_000 },
          { domain: 'example.org', name: 'lang', path: '/', value: 'en', flags: 1, expires: later },
        ],
      ]),
    );
    const importer = new CookieImporter({ home: dir, platform: 'darwin' });

    const sources = await importer.sources();
    expect(sources).toEqual([{ id: `safari:${file}`, browser: 'Safari', profile: 'Default' }]);
    expect(await importer.read(`safari:${file}`, [])).toEqual([
      {
        name: 'sid',
        value: 'abc',
        domain: '.example.com',
        path: '/',
        expires: later,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
      {
        name: 'theme',
        value: 'dark',
        domain: 'app.example.com',
        path: '/app',
        expires: later,
        httpOnly: false,
        secure: false,
        sameSite: 'Lax',
      },
      {
        name: 'lang',
        value: 'en',
        domain: 'example.org',
        path: '/',
        expires: later,
        httpOnly: false,
        secure: true,
        sameSite: 'Lax',
      },
    ]);
    expect((await importer.read(`safari:${file}`, ['example.com'])).map((one) => one.name)).toEqual(['sid', 'theme']);
  });

  it('falls back to the cookie file outside Safari’s container', async () => {
    const dir = home();
    const file = writeSafari(dir, binarycookies([[]]), 'Library/Cookies/Cookies.binarycookies');
    expect(await new CookieImporter({ home: dir, platform: 'darwin' }).sources()).toEqual([
      { id: `safari:${file}`, browser: 'Safari', profile: 'Default' },
    ]);
  });

  // Windows ignores a chmod, so the file stays readable there; Safari only runs on macOS anyway.
  it.skipIf(process.platform === 'win32')('asks for Full Disk Access when macOS refuses the file', async () => {
    const dir = home();
    const file = writeSafari(dir, binarycookies([[]]));
    chmodSync(file, 0);
    const importer = new CookieImporter({ home: dir, platform: 'darwin' });
    await expect(importer.read(`safari:${file}`, [])).rejects.toThrow(
      "Safari's cookies need Full Disk Access for Ops Console: System Settings › Privacy & Security › Full Disk Access",
    );
  });

  it('refuses a file that is not Safari’s format', async () => {
    const dir = home();
    const file = writeSafari(dir, Buffer.from('not cookies'));
    await expect(new CookieImporter({ home: dir, platform: 'darwin' }).read(`safari:${file}`, [])).rejects.toThrow(
      'could not be read',
    );
  });

  it('lists Safari only on macOS', async () => {
    const dir = home();
    writeSafari(dir, binarycookies([[]]));
    expect(await new CookieImporter({ home: dir, platform: 'linux' }).sources()).toEqual([]);
  });
});

describe('the browsers cookies come from', () => {
  it('lists Chrome, Edge, Firefox and Safari, and no other browser', async () => {
    const dir = home();
    const support = path.join(dir, 'Library/Application Support');
    for (const folder of [
      'Google/Chrome',
      'Microsoft Edge',
      'BraveSoftware/Brave-Browser',
      'Vivaldi',
      'Arc/User Data',
    ]) {
      mkdirSync(path.join(support, folder, 'Default'), { recursive: true });
      writeFileSync(path.join(support, folder, 'Default/Cookies'), '');
    }
    mkdirSync(path.join(support, 'Firefox/Profiles/abc123.default-release'), { recursive: true });
    writeFileSync(path.join(support, 'Firefox/Profiles/abc123.default-release/cookies.sqlite'), '');
    writeSafari(dir, binarycookies([[]]));

    const sources = await new CookieImporter({ home: dir, platform: 'darwin' }).sources();
    expect(sources.map((one) => `${one.browser} · ${one.profile}`)).toEqual([
      'Google Chrome · Default',
      'Microsoft Edge · Default',
      'Firefox · default-release',
      'Safari · Default',
    ]);
  });
});
