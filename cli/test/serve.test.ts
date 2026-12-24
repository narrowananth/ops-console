import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonSpec } from '../src/daemon-spec';
import { serve } from '../src/serve';
import { tempDir } from './helpers';

/** A daemon stand-in that writes the environment it got to a file and exits with the code it is told. */
async function fakeDaemon(code = 0): Promise<{ spec: DaemonSpec; seen: () => Promise<Record<string, string>> }> {
  const dir = await tempDir('serve-');
  const out = path.join(dir, 'env.json');
  const script = path.join(dir, 'main.js');
  await writeFile(
    script,
    `require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env)); process.exit(${code});`,
  );
  return {
    spec: {
      program: process.execPath,
      args: [script],
      env: { OPS_CONSOLE_DATA_DIR: dir, OPS_CONSOLE_LOG_FILE: path.join(dir, 'daemon.log') },
      logFile: path.join(dir, 'daemon.log'),
      workingDir: dir,
    },
    seen: async () => JSON.parse(await readFile(out, 'utf8')),
  };
}

function host(spec: DaemonSpec, running: { pid: number; port: number } | null = null) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    host: { spec, running: async () => running, out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('ops-console serve', () => {
  it('runs the daemon in the foreground with the service environment, without the service log', async () => {
    const daemon = await fakeDaemon();
    // As in a terminal the running console opened.
    vi.stubEnv('OPS_CONSOLE_LOG_FILE', '/tmp/of-the-running-daemon.log');
    const { host: h, out } = host(daemon.spec);
    expect(await serve(['--port', '4999'], h)).toBe(0);
    const env = await daemon.seen();
    expect(env.OPS_CONSOLE_DATA_DIR).toBe(daemon.spec.env.OPS_CONSOLE_DATA_DIR);
    expect(env.OPS_CONSOLE_PORT).toBe('4999');
    expect(env.OPS_CONSOLE_LOG_FILE).toBeUndefined();
    expect(out.join('\n')).toContain('Ctrl-C stops it');
  });

  it("exits with the daemon's code", async () => {
    const daemon = await fakeDaemon(3);
    expect(await serve([], host(daemon.spec).host)).toBe(3);
  });

  it('refuses while a daemon already runs', async () => {
    const daemon = await fakeDaemon();
    const { host: h, err } = host(daemon.spec, { pid: 42, port: 4545 });
    expect(await serve([], h)).toBe(1);
    expect(err.join('\n')).toContain('already running (pid 42, port 4545)');
  });

  it('rejects a bad port or an unknown option', async () => {
    const daemon = await fakeDaemon();
    expect(await serve(['--port', 'x'], host(daemon.spec).host)).toBe(2);
    expect(await serve(['--fast'], host(daemon.spec).host)).toBe(2);
  });
});
