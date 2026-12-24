import { existsSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HtmlRenders } from '../src/agent/html-renders';
import { findChrome } from '../src/browser/browser-options';
import { commandLines } from '../src/processes/process-tree';
import { type AgentDaemon, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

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
  const daemon = await startAgentDaemon();
  running.push(daemon);
  const renders = daemon.app.get(HtmlRenders);
  renders.chromePath = () => chrome;
  return renders;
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
    expect((await preview).contentHeight).toBeGreaterThan(0);
  });

  describe('a page that reaches for other addresses', () => {
    /** An address that is public by its look, and leads to the test's own server in the Chrome of `mapped`. */
    const PUBLIC = 'http://203.0.113.7';
    let asked: string[];
    let port: number;
    let stop: () => void;

    beforeEach(async () => {
      asked = [];
      const server = createServer((request, response) => {
        asked.push(request.url ?? '');
        if (request.url === '/moved') response.writeHead(302, { location: `http://127.0.0.1:${port}/local` });
        response.end('<h1>Local page</h1>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
      stop = () => server.close();
    });
    afterEach(() => stop());

    /** The real Chrome, which takes the public address to the test's server. */
    async function mapped(): Promise<string> {
      const chrome = path.join(await tempDir(), 'chrome');
      await writeFile(
        chrome,
        `#!/bin/sh\nexec "${chromePath}" "--host-resolver-rules=MAP 203.0.113.7 127.0.0.1:${port}" "$@"\n`,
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
      expect(asked).toEqual([]);
    });

    it.runIf(process.platform !== 'win32')('follows no redirect to a local address', async () => {
      await preview(await start(await mapped()), `open('${PUBLIC}/moved')`);
      expect(asked).toEqual(['/moved']);
    });

    it.runIf(process.platform !== 'win32')('does not leave for another page', async () => {
      const { consoleMessages } = await preview(await start(await mapped()), `location = '${PUBLIC}/other'`);
      expect(asked).toEqual([]);
      expect(consoleMessages).toEqual([{ level: 'error', text: expect.stringContaining(`${PUBLIC}/other`) }]);
    });
  });
});
