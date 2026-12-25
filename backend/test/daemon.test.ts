import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentMayOpen } from '../src/browser/addresses';
import { Scheduler } from '../src/scheduler/scheduler';
import { startAgentDaemon } from './agent-fixtures';
import { removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

/** A folder of another user that this one may write to: the OS refuses to change its mode. */
const NOT_OURS = 'shared-by-another-user';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const chmod: typeof fs.chmod = async (file, mode) => {
    if (path.basename(String(file)) === NOT_OURS) throw new Error(`EPERM: operation not permitted, chmod '${file}'`);
    await fs.chmod(file, mode);
  };
  return { ...fs, chmod };
});

const running: TestDaemon[] = [];
async function start(...args: Parameters<typeof startTestDaemon>) {
  const daemon = await startTestDaemon(...args);
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe('daemon', () => {
  it('logs how long each part took to stop', async () => {
    const daemon = await startAgentDaemon();
    await daemon.stop();
    const timed = daemon.log.filter((line) => /\[daemon\] \w+ stopped in \d+ ms$/.test(line));
    expect(timed.some((line) => line.includes('AgentRuntime stopped in'))).toBe(true);
    expect(daemon.log.at(-1)).toContain('stopped');
  });

  it('answers health with the session token and refuses without it', async () => {
    const daemon = await start();

    const ok = await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'ok', version: '1.2.3-test' });

    const missing = await request(daemon.url).get('/api/health');
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: { code: 'unauthorized', message: expect.any(String) } });

    const wrong = await request(daemon.url).get('/api/health').set('Authorization', 'Bearer nope');
    expect(wrong.status).toBe(401);

    const unknownPath = await request(daemon.url).get('/api/nothing-here');
    expect(unknownPath.status).toBe(401);
    expect(unknownPath.body.error.code).toBe('unauthorized');
  });

  it('listens on 127.0.0.1 only', async () => {
    const daemon = await start();
    expect((daemon.app.getHttpServer().address() as net.AddressInfo).address).toBe('127.0.0.1');
  });

  it('serves the UI, falls back to index.html for client routes, and 404s unknown /api paths', async () => {
    // Installed, the UI sits under ~/.ops-console, a dot folder.
    const uiDir = path.join(await tempDir(), '.ops-console', 'public');
    await mkdir(uiDir, { recursive: true });
    await writeFile(path.join(uiDir, 'index.html'), '<html>shell</html>');
    await mkdir(path.join(uiDir, 'assets'));
    await writeFile(path.join(uiDir, 'assets', 'app.js'), 'console.log(1)');
    const daemon = await start({ uiDir });

    expect((await request(daemon.url).get('/')).text).toContain('shell');
    expect((await request(daemon.url).get('/workspace/sessions/abc')).text).toContain('shell');
    expect((await request(daemon.url).get('/assets/app.js')).text).toContain('console.log(1)');

    const unknown = await request(daemon.url).get('/api/nothing-here').set('Authorization', `Bearer ${daemon.token}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('not_found');
    await removeDir(uiDir);
  });

  it('keeps the agent’s browser off the port it listens on, while it runs', async () => {
    const daemon = await startTestDaemon();
    expect(agentMayOpen(daemon.url)).toBe(false);
    expect(agentMayOpen(`http://localhost:${daemon.port}/sessions`)).toBe(false);
    await daemon.stop();
    expect(agentMayOpen(daemon.url)).toBe(true);
  });

  it('holds the page to the script it was built with, and an agent’s page to a sandbox', async () => {
    const uiDir = await tempDir();
    const inline = "\n  document.title = 'first paint';\n";
    await writeFile(path.join(uiDir, 'index.html'), `<html><script>${inline}</script>shell</html>`);
    await writeFile(path.join(uiDir, 'agent-page.html'), 'frame');
    const daemon = await start({ uiDir });
    const policy = async (at: string) =>
      String((await request(daemon.url).get(at)).headers['content-security-policy']).split('; ');

    const hash = createHash('sha256').update(inline).digest('base64');
    // macOS and Windows read the last one as `index.html`.
    for (const at of ['/', '/index.html', '/sessions?session=abc', '/Index.HTML']) {
      const directives = await policy(at);
      expect(directives).toEqual(
        expect.arrayContaining(["object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"]),
      );
      const scripts = directives.find((one) => one.startsWith('script-src '))?.split(' ');
      expect(scripts).toEqual(expect.arrayContaining(["'self'", `'sha256-${hash}'`]));
      expect(scripts).not.toContain("'unsafe-inline'");
      expect(scripts).not.toContain("'unsafe-eval'");
    }
    expect(await policy('/agent-page.html')).toEqual(['sandbox allow-scripts allow-forms', "frame-ancestors 'self'"]);
  });

  it('writes a 0600 runtime file on start and removes it on a clean stop', async () => {
    const dataDir = await tempDir();
    const daemon = await startTestDaemon({ dataDir });
    const file = path.join(dataDir, 'runtime.json');

    const runtime = JSON.parse(await readFile(file, 'utf8'));
    expect(runtime).toEqual({
      pid: process.pid,
      port: daemon.port,
      version: '1.2.3-test',
      started_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      token: daemon.token,
    });
    // Windows keeps no POSIX mode: the file sits in the user's own profile folder.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

    await daemon.stop();
    await expect(stat(file)).rejects.toThrow(/ENOENT/);
  });

  // Windows keeps no POSIX mode.
  it.skipIf(process.platform === 'win32')(
    'keeps the data folder to the operator, a new one and an open one',
    async () => {
      const mode = async (dir: string) => (await stat(dir)).mode & 0o777;
      const fresh = path.join(await tempDir(), 'data');
      await start({ dataDir: fresh });
      expect(await mode(fresh)).toBe(0o700);

      const open = await tempDir();
      await chmod(open, 0o755);
      await start({ dataDir: open });
      expect(await mode(open)).toBe(0o700);
    },
  );

  it('starts on a data folder it cannot close to others, and says so in its log', async () => {
    const dataDir = path.join(await tempDir(), NOT_OURS);
    const daemon = await start({ dataDir });
    expect((await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`)).status).toBe(
      200,
    );
    expect(daemon.log.join('\n')).toContain(`could not close ${dataDir} to other users of this computer: EPERM`);
  });

  it('issues a new token on every start', async () => {
    const dataDir = await tempDir();
    const first = await startTestDaemon({ dataDir });
    await first.stop();
    const second = await start({ dataDir });
    expect(second.token).not.toBe(first.token);
    expect(second.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('exits with a log line naming the port when the port is taken', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = (blocker.address() as net.AddressInfo).port;
    const log: string[] = [];

    await expect(startTestDaemon({ port, log })).rejects.toThrow(String(port));
    expect(log.join('\n')).toMatch(new RegExp(`port ${port}.*in use`));
    blocker.close();
  });

  it('logs why a start failed and frees the data folder even when a cleanup throws', async () => {
    const dataDir = await tempDir();
    // A folder where the runtime file is first written fails the start after every part is up.
    await mkdir(path.join(dataDir, 'runtime.json.tmp'));
    const stop = vi.spyOn(Scheduler.prototype, 'stop').mockImplementation(() => {
      throw new Error('close went wrong');
    });
    const log: string[] = [];

    await expect(startTestDaemon({ dataDir, log })).rejects.toThrow(/runtime\.json/);
    stop.mockRestore();

    expect(log.join('\n')).toContain('close went wrong');
    expect(log.at(-1)).toMatch(/failed to start: .*runtime\.json/);
    await expect(stat(path.join(dataDir, 'daemon.lock'))).rejects.toThrow(/ENOENT/);
    await rm(path.join(dataDir, 'runtime.json.tmp'), { recursive: true });
    await start({ dataDir });
  });

  it('removes the token a crashed daemon left behind before it listens', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, 'runtime.json'), '{"token":"dummy"}');
    await mkdir(path.join(dataDir, 'open-pages'));
    await writeFile(path.join(dataDir, 'open-pages', 'a.html'), 'dummy');
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = (blocker.address() as net.AddressInfo).port;

    // The port is taken, so the daemon gets as far as listening and no further.
    await expect(startTestDaemon({ dataDir, port })).rejects.toThrow(String(port));
    blocker.close();

    await expect(stat(path.join(dataDir, 'runtime.json'))).rejects.toThrow(/ENOENT/);
    await expect(stat(path.join(dataDir, 'open-pages'))).rejects.toThrow(/ENOENT/);
  });

  it('refuses to start on a data folder another running daemon holds, and names it', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir });
    const log: string[] = [];

    await expect(startTestDaemon({ dataDir, log })).rejects.toThrow(/already running/);
    expect(log.join('\n')).toContain(dataDir);
    expect(log.join('\n')).toContain(`pid ${process.pid}`);

    const stillServing = await request(first.url).get('/api/health').set('Authorization', `Bearer ${first.token}`);
    expect(stillServing.status).toBe(200);
  });

  it('takes over a lock left by a daemon that no longer runs', async () => {
    const dataDir = await tempDir();
    const deadPid = 2 ** 22 + 12345;
    await writeFile(path.join(dataDir, 'daemon.lock'), String(deadPid));

    const daemon = await start({ dataDir });
    const health = await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`);
    expect(health.status).toBe(200);
  });

  it('takes over a lock whose pid a different process took after a crash', async () => {
    const dataDir = await tempDir();
    // This test process runs, but it started long after the time the lock names.
    await writeFile(path.join(dataDir, 'daemon.lock'), `${process.pid}\n${Date.parse('2020-01-01T00:00:00Z')}\n`);

    const daemon = await start({ dataDir });
    const health = await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`);
    expect(health.status).toBe(200);
  });

  it('refuses a damaged database with what to do about it, and lets go of the lock', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, 'state.db'), 'not a database, just text that fills a page'.repeat(200));
    const log: string[] = [];

    await expect(startTestDaemon({ dataDir, log })).rejects.toThrow(/damaged \(SQLITE_NOTADB\)/);
    const text = log.join('\n');
    expect(text).toContain('move state.db');
    expect(text).toContain('ops-console doctor');
    await expect(stat(path.join(dataDir, 'daemon.lock'))).rejects.toThrow(/ENOENT/);
  });

  it('allows a fresh start on the same folder after a clean stop', async () => {
    const dataDir = await tempDir();
    const first = await startTestDaemon({ dataDir });
    await first.stop();
    await expect(stat(path.join(dataDir, 'daemon.lock'))).rejects.toThrow(/ENOENT/);
    await start({ dataDir });
  });

  it('logs start and stop but never the session token', async () => {
    const daemon = await startTestDaemon();
    await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}`);
    await request(daemon.url).get('/api/health').set('Authorization', `Bearer ${daemon.token}x`);
    await daemon.stop();

    const text = daemon.log.join('\n');
    expect(text).toMatch(/migration/);
    expect(text).toMatch(/started/);
    expect(text).toMatch(/stopped/);
    expect(text).not.toContain(daemon.token);
  });
});
