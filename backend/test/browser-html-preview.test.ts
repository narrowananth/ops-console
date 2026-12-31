import { createSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, LookupFunction, TcpNetConnectOpts } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HtmlRenders } from '../src/agent/html-renders';
import { findChrome } from '../src/browser/browser-options';
import { commandLines } from '../src/processes/process-tree';
import { type AgentDaemon, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

/** A public address, which leads to a server of the test's own on this machine. */
const PUBLIC_ADDRESS = '203.0.113.7';

// Every name under example.com has the public address, and a connection to that address ends on this machine.
vi.mock('node:dns', async (original) => {
  const dns = await original<typeof import('node:dns')>();
  const lookup = (host: string, options: object, done: Parameters<LookupFunction>[2]) =>
    host.endsWith('.example.com')
      ? done(null, [{ address: PUBLIC_ADDRESS, family: 4 }])
      : dns.lookup(host, options, done as never);
  return { ...dns, lookup };
});
vi.mock('node:net', async (original) => {
  const net = await original<typeof import('node:net')>();
  const connect = (options: TcpNetConnectOpts) =>
    net.connect({
      ...options,
      lookup: (host, asked, done) =>
        (options.lookup as LookupFunction)(host, asked, (error, found) =>
          done(
            error,
            Array.isArray(found) && found[0]?.address === PUBLIC_ADDRESS
              ? [{ address: '127.0.0.1', family: 4 }]
              : found,
          ),
        ),
    });
  return { ...net, connect };
});

// The Chrome the console itself finds on this OS (OPS_CONSOLE_CHROME_PATH first), else Playwright's own.
const chromePath = [findChrome(), chromium.executablePath()].find(
  (candidate): candidate is string => Boolean(candidate) && existsSync(candidate as string),
);

// CI's runners have Google Chrome. Without it these tests would skip and pass, so it fails here.
it.runIf(!chromePath && Boolean(process.env.CI))('finds Google Chrome, so the preview tests run', () => {
  throw new Error('No Google Chrome found: the preview tests would skip. Install it or set OPS_CONSOLE_CHROME_PATH.');
});

const running: AgentDaemon[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(chrome = chromePath ?? null): Promise<HtmlRenders> {
  return (await startDaemon(chrome)).renders;
}

async function startDaemon(chrome = chromePath ?? null): Promise<{ daemon: AgentDaemon; renders: HtmlRenders }> {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  const renders = daemon.app.get(HtmlRenders);
  renders.chromePath = () => chrome;
  renders.previewLimitMs = 50_000;
  return { daemon, renders };
}

const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

describe.skipIf(!chromePath)('html_preview in a real Chrome', () => {
  it("runs Chrome in Chrome's own sandbox", async () => {
    const renders = await start();
    // Playwright puts the preview's profile in the temp folder, so a folder of this test's own names its Chrome.
    const temp = await tempDir();
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
    const busy = '<h1>Chart</h1><script>const end = Date.now() + 3000; while (Date.now() < end);</script>';
    const preview = renders.preview({ html: page(busy) }, false);
    const mine = await until(
      async () => (await commandLines()).filter((entry) => entry.command.includes(temp)),
      (found) => found.length > 0,
      'the preview Chrome to start',
    );
    expect(mine.some((entry) => entry.command.includes('--no-sandbox'))).toBe(false);
    const main = mine.find((entry) => !entry.command.includes('--type='));
    // Chrome obeys the last list of features to turn off, whoever wrote it.
    expect(main?.command.split('--disable-features=').at(-1)).toContain('MacAppCodeSignClone');
    expect((await preview).contentHeight).toBeGreaterThan(0);
  });

  it('closes the Chrome of a page that never yields, so the next pages still open', async () => {
    const { daemon, renders } = await startDaemon();
    const temp = await tempDir();
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
    const endless = page(
      '<h1>x</h1><script>addEventListener("load", () => setTimeout(() => { for (;;); }, 0));</script>',
    );
    const session = daemon.createSession();
    const publish = (callId: string, html: string) =>
      renders.publish(session, callId, { html, title: 'Chart', height: 300 }, false);
    // As many as may run at once.
    const hung = await Promise.all([publish('one', endless), publish('two', endless)]);
    expect(hung.map(({ heights }) => heights)).toEqual([[], []]);
    await until(
      async () => (await commandLines()).filter((entry) => entry.command.includes(temp)).length,
      (found) => found === 0,
      'the Chromes to close',
    );
    expect((await publish('three', page('<h1>Good</h1>'))).heights).not.toEqual([]);
  });

  describe('a page that reaches for other addresses', () => {
    /** The paths the public site was asked for, and what reached the server that only this machine may use. */
    let asked: string[];
    let local: string[];
    let site: string;
    let port: number;
    let servers: { close: () => void }[];

    async function listen(server: Server): Promise<number> {
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    }

    beforeEach(async () => {
      asked = [];
      local = [];
      servers = [];
      const own = createServer((request, response) => {
        local.push(request.url ?? '');
        response.end('<h1>Local page</h1>');
      });
      own.on('connection', () => local.push('connection'));
      port = await listen(own);
      const socket = createSocket('udp4');
      servers.push(socket);
      socket.on('message', () => local.push('packet'));
      await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
      const script = `new WebSocket('ws://127.0.0.1:${port}/socket');
        const call = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${socket.address().port}' }] });
        call.createDataChannel('data');
        call.setLocalDescription();`;
      const sitePort = await listen(
        createServer((request, response) => {
          asked.push(request.url ?? '');
          if (request.url === '/moved') response.writeHead(302, { location: `http://127.0.0.1:${port}/local` });
          else response.setHeader('content-type', 'text/html');
          response.end(`<script>${script}</script>`);
        }),
      );
      site = `http://site.example.com:${sitePort}`;
    });
    afterEach(() => {
      for (const server of servers) server.close();
    });

    /** The real Chrome, in which the name `site.example.com` has moved to this machine since the console looked it up. */
    async function moved(): Promise<string> {
      const chrome = path.join(await tempDir(), 'chrome');
      await writeFile(
        chrome,
        `#!/bin/sh\nexec "${chromePath}" "--host-resolver-rules=MAP site.example.com 127.0.0.1:${port}" "$@"\n`,
      );
      await chmod(chrome, 0o755);
      return chrome;
    }

    /** Runs the script in a page that then stays long enough for its requests to go out. */
    const preview = (renders: HtmlRenders, script: string) =>
      renders.preview(
        {
          html: page(
            `<h1>Chart</h1><script>${script}; const end = Date.now() + 2000; while (Date.now() < end);</script>`,
          ),
        },
        false,
      );

    it('reaches no loopback server through an IPv4 address written as IPv6', async () => {
      await preview(await start(), `open('http://[::ffff:127.0.0.1]:${port}/local')`);
      expect(local).toEqual([]);
    });

    it('follows no redirect to a local address', async () => {
      await preview(await start(), `open('${site}/moved')`);
      expect(asked).toEqual(['/moved']);
      expect(local).toEqual([]);
    });

    it('opens no WebSocket or WebRTC call to a local address, nor does a page it opened', async () => {
      await preview(await start(), `new WebSocket('wss://127.0.0.1:${port}/'); open('${site}/page')`);
      expect(local).toEqual([]);
      expect(asked).toContain('/page');
    });

    it.runIf(process.platform !== 'win32')(
      'goes to the address that was checked, though the name has moved',
      async () => {
        await preview(await start(await moved()), `open('${site}/page')`);
        expect(local).toEqual([]);
        expect(asked).toContain('/page');
      },
    );

    it('does not leave for another page', async () => {
      const { consoleMessages } = await preview(await start(), `location = '${site}/other'`);
      expect(asked).toEqual([]);
      expect(consoleMessages).toEqual([{ level: 'error', text: expect.stringContaining(`${site}/other`) }]);
    });
  });
});
