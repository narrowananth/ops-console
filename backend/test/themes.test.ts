import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { ActionKind, STANDARD_THEME_ID, type ThemesState, WS_PROTOCOL, type WsEvent } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ConsoleTools } from '../src/agent/drivers/console-tools';
import { SET_THEME_TOOL, themeTools } from '../src/agent/theme-tools';
import { parsePlistTheme } from '../src/themes/open-vsx';
import { ThemesModule } from '../src/themes/themes.module';
import { ThemesService } from '../src/themes/themes.service';
import { ZipFile } from '../src/themes/zip';
import { startAgentDaemon } from './agent-fixtures';
import { cpuTime, removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const running: { daemon: TestDaemon; dataDir: string }[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const { daemon, dataDir } of running.splice(0)) {
    await daemon.stop();
    await removeDir(dataDir);
  }
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

async function start(openVsx?: string, agent = false) {
  const dataDir = await tempDir();
  const modules = [ThemesModule.forRoot({ openVsx })];
  const daemon = agent ? await startAgentDaemon({ dataDir, modules }) : await startTestDaemon({ dataDir, modules });
  running.push({ daemon, dataDir });
  const auth = (call: request.Test) => call.set('Authorization', `Bearer ${daemon.token}`);
  return {
    daemon,
    dataDir,
    get: () => auth(request(daemon.url).get('/api/themes')),
    put: (url: string, body: object) => auth(request(daemon.url).put(`/api/themes${url}`)).send(body),
    del: (url: string) => auth(request(daemon.url).delete(`/api/themes${url}`)),
    auth,
  };
}

const short = { name: 'Harbour', appearance: 'dark', canvas: '#101820', accent: '#3aa0ff' } as const;

/** A ZIP with stored (uncompressed) entries, as a `.vsix` may be. */
function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A fake Open VSX with one MIT theme extension and one GPL one. */
async function fakeOpenVsx(): Promise<string> {
  const manifest = (name: string, license: string) =>
    JSON.stringify({
      publisher: 'acme',
      name,
      version: '1.0.0',
      license,
      contributes: { themes: [{ label: 'Acme Night', uiTheme: 'vs-dark', path: './themes/night.json' }] },
    });
  const theme = JSON.stringify({
    name: 'Acme Night',
    type: 'dark',
    colors: { 'editor.background': '#14161b', 'editor.foreground': '#d6d6d6', 'button.background': '#4078f2' },
  });
  const vsix = storedZip({ 'extension/package.json': manifest('night', 'MIT'), 'extension/themes/night.json': theme });
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (body: string | Buffer, type = 'application/json') => {
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    };
    const url = new URL(req.url ?? '/', base);
    const detail = (name: string, license: string) =>
      send(
        JSON.stringify({
          namespace: 'acme',
          name,
          version: '1.0.0',
          license,
          displayName: `Acme ${name}`,
          downloadCount: 7,
          files: {
            manifest: `${base}/files/${name}/package.json`,
            sha256: `${base}/files/${name}/sha256`,
            download: `${base}/files/${name}/vsix`,
          },
        }),
      );
    if (url.pathname === '/api/-/search') {
      return send(
        JSON.stringify({
          extensions: [
            { namespace: 'acme', name: 'night' },
            { namespace: 'acme', name: 'gpl' },
          ],
        }),
      );
    }
    if (url.pathname === '/api/acme/night') return detail('night', 'MIT');
    if (url.pathname === '/api/acme/gpl') return detail('gpl', 'GPL-3.0');
    if (url.pathname === '/files/night/package.json') return send(manifest('night', 'MIT'));
    if (url.pathname === '/files/gpl/package.json') return send(manifest('gpl', 'GPL-3.0'));
    if (url.pathname === '/files/night/sha256')
      return send(createHash('sha256').update(vsix).digest('hex'), 'text/plain');
    if (url.pathname === '/files/night/vsix') return send(vsix, 'application/octet-stream');
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Published themes', () => {
  it('publishes a theme file, lists it, and removes it with its background', async () => {
    const themes = await start();
    expect((await themes.get()).body.data).toMatchObject({ themes: [], defaults: { theme: '', appearance: '' } });

    const published = await themes.put('/harbour', short);
    expect(published.status).toBe(200);
    expect((published.body.data as ThemesState).themes).toEqual([{ id: 'harbour', version: 1, ...short }]);
    expect(JSON.parse(await readFile(path.join(themes.dataDir, 'themes', 'harbour.json'), 'utf8'))).toMatchObject({
      version: 1,
      name: 'Harbour',
    });

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
    const withImage = await themes
      .auth(request(themes.daemon.url).put('/api/themes/harbour/background'))
      .set('Content-Type', 'application/octet-stream')
      .send(png);
    expect(withImage.status).toBe(200);
    expect((withImage.body.data as ThemesState).themes[0]?.background).toMatch(/^24-/);
    const image = await themes.auth(request(themes.daemon.url).get('/api/themes/harbour/background'));
    expect(image.headers['content-type']).toBe('image/png');

    const removed = await themes.del('/harbour');
    expect((removed.body.data as ThemesState).themes).toEqual([]);
    expect((await themes.auth(request(themes.daemon.url).get('/api/themes/harbour/background'))).status).toBe(404);
  });

  it('refuses a reserved id, a theme with no colours, and an image that is not one', async () => {
    const themes = await start();
    expect((await themes.put('/dark', short)).status).toBe(400);
    expect((await themes.put('/plain', { name: 'Plain', appearance: 'light' })).status).toBe(400);
    await themes.put('/harbour', short);
    const text = await themes
      .auth(request(themes.daemon.url).put('/api/themes/harbour/background'))
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('not an image'));
    expect(text.status).toBe(400);
  });

  it('skips a file on disk that is not a theme, and tells browsers when the folder changes', async () => {
    const themes = await start();
    const socket = new WebSocket(`${themes.daemon.url.replace('http', 'ws')}/ws`, [WS_PROTOCOL, themes.daemon.token]);
    const changed = new Promise<WsEvent>((resolve) =>
      socket.on('message', (raw) => {
        const event = JSON.parse(String(raw)) as WsEvent;
        if (event.event === 'themes.changed') resolve(event);
      }),
    );
    await new Promise((done) => socket.once('open', done));
    await writeFile(path.join(themes.dataDir, 'themes', 'broken.json'), '{ nope');
    await writeFile(path.join(themes.dataDir, 'themes', 'byhand.json'), JSON.stringify(short));
    await changed;
    socket.close();
    expect((await themes.get()).body.data.themes.map((theme: { id: string }) => theme.id)).toEqual(['byhand']);
  });

  it('sets and clears the Environment theme and mode, and refuses a theme nobody published', async () => {
    const themes = await start();
    expect((await themes.put('/defaults', { theme_id: 'nowhere' })).status).toBe(404);
    const set = await themes.put('/defaults', { theme_id: 'harbour', theme: short, appearance: 'dark' });
    expect(set.status).toBe(200);
    expect(set.body.data.defaults).toMatchObject({ theme: 'harbour', appearance: 'dark' });
    expect(set.body.data.defaults.theme_set_at).not.toBe('');
    const standard = await themes.put('/defaults', { theme_id: STANDARD_THEME_ID });
    expect(standard.body.data.defaults.theme).toBe('');
    const cleared = await themes.del('/defaults');
    expect(cleared.body.data.defaults).toMatchObject({ theme: '', appearance: '' });
  });
});

describe('theme tools', () => {
  it('read_theme gives the guide and the Published themes; set_theme publishes and picks one', async () => {
    const themes = await start();
    const service = themes.daemon.app.get(ThemesService);
    const [read, set] = themeTools(service);
    const call = async (one: typeof read, args: object) => {
      const answer = await one?.handler(args as never, {});
      if (!answer) throw new Error('no tool');
      return { text: (answer.content[0] as { text: string }).text, isError: answer.isError === true };
    };
    const before = JSON.parse((await call(read, {})).text);
    expect(before.guide).toBeTruthy();
    expect(before.built_in).toContain(STANDARD_THEME_ID);

    const done = await call(set, { theme_id: 'harbour', theme: short, appearance: 'dark' });
    expect(done.isError).toBe(false);
    expect((await themes.get()).body.data.defaults).toMatchObject({
      theme: 'harbour',
      appearance: 'dark',
      set_by_agent: true,
    });
    // The operator's own set, from the page or the CLI, takes the mark away.
    expect((await themes.put('/defaults', { appearance: 'light' })).body.data.defaults.set_by_agent).toBe(false);

    const refused = await call(set, {});
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toMatch(/^The theme was not changed/);
  });

  it('is registered with the agent and records set_theme in the Action Log', async () => {
    const themes = await start(undefined, true);
    const tools = themes.daemon.app.get(ConsoleTools, { strict: false });
    expect(tools.themeTools).toBe(themes.daemon.app.get(ThemesService));
    const logged = tools.loggedCall({} as never, SET_THEME_TOOL, { theme_id: 'harbour', appearance: 'light' }, 'step');
    expect(logged).toEqual({
      kind: ActionKind.Query,
      target: 'theme',
      command: 'set_theme use theme harbour, mode light',
    });
    const withCss = { theme_id: 'harbour', theme: { ...short, css: '.card { opacity: 0.9; }' } };
    expect(tools.loggedCall({} as never, SET_THEME_TOOL, withCss, 'step')?.command).toBe(
      'set_theme publish and use theme harbour with Custom CSS',
    );
  });
});

describe('Open VSX', () => {
  it('lists only themes under a permissive licence, and imports one after checking its checksum', async () => {
    const themes = await start(await fakeOpenVsx());
    const found = await themes.auth(request(themes.daemon.url).get('/api/themes/open-vsx?query=acme'));
    expect(found.status).toBe(200);
    expect(found.body.data.map((one: { id: string }) => one.id)).toEqual(['acme.night']);

    const imported = await themes
      .auth(request(themes.daemon.url).post('/api/themes/open-vsx/imports'))
      .send({ id: 'acme.night' });
    expect(imported.status).toBe(200);
    expect(imported.body.data).toHaveLength(1);
    expect(imported.body.data[0]).toMatchObject({ name: 'Acme Night', appearance: 'dark' });
    expect(imported.body.data[0].id).toMatch(/^ovx-theme-/);

    const gpl = await themes
      .auth(request(themes.daemon.url).post('/api/themes/open-vsx/imports'))
      .send({ id: 'acme.gpl' });
    expect(gpl.status).toBe(502);
  });

  it('reads the rules of a TextMate theme file, and gives up on a damaged one in a moment', async () => {
    const rules = '<dict><key>scope</key><string>a &amp; b</string><!-- <dict> --><key>settings</key><dict/></dict>';
    const file = (body: string) =>
      `<?xml version="1.0"?><!DOCTYPE plist><plist><dict><key>settings</key><array>${body}</array></dict></plist>`;
    expect(parsePlistTheme(file(rules))).toEqual([{ scope: 'a & b', settings: {} }]);
    for (const open of ['<', '<!--', '<?', '<!DOCTYPE'])
      expect(await cpuTime(() => expect(() => parsePlistTheme(open.repeat(100_000))).toThrow()), open).toBeLessThan(
        1000,
      );
  });

  it('reads stored ZIP entries and refuses a buffer with no directory', () => {
    expect(new ZipFile(storedZip({ 'a.txt': 'hello' })).text('a.txt')).toBe('hello');
    expect(() => new ZipFile(Buffer.from('nothing here, not a zip at all'))).toThrow(/no ZIP directory/);
  });
});
