import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type InstallProgress, installScript, readProgress, runInstall } from '../src/install-console';
import { statusPage, statusText } from '../src/status-page';

const html = (state: Parameters<typeof statusText>[0], platform: NodeJS.Platform) =>
  decodeURIComponent(statusPage(statusText(state, platform)));

describe('the status page with no console installed', () => {
  it('offers Install, and the command to run by hand', () => {
    const mac = html({ kind: 'not_installed' }, 'darwin');
    expect(mac).toContain('id="install"');
    expect(mac).toContain('install.sh | sh</pre>');
    expect(html({ kind: 'not_installed' }, 'win32')).toContain('install.ps1 | iex</pre>');
  });

  it('offers no Install where a console is installed', () => {
    expect(html({ kind: 'start_failed', output: 'port in use' }, 'darwin')).not.toContain('id="install"');
    expect(html({ kind: 'starting' }, 'darwin')).not.toContain('id="install"');
  });
});

describe("the install script's output", () => {
  it.each<[string, InstallProgress | null]>([
    [
      'Downloading ops-console-linux-arm64.tar.gz (391 MB)',
      { line: 'Downloading ops-console-linux-arm64.tar.gz (391 MB)' },
    ],
    ['########                       12.3%', { percent: 12 }],
    ['######################## 100.0%', { percent: 100 }],
    ['  120 of 391 MB, 30%', { percent: 30 }],
    ['  1,020 of 1,391 MB, 73%', { percent: 73 }],
    ['##O=#  #', null],
    ['  ', null],
  ])('reads %j', (piece, progress) => {
    expect(readProgress(piece)).toEqual(progress);
  });
});

// Real scripts through /bin/sh.
describe.skipIf(process.platform === 'win32')('running the install script', () => {
  const sh = (script: string) => ({ file: '/bin/sh', args: ['-c', script] });

  it('reports each line and percentage as it comes, and asks the script for no app, no opening and no terminal', async () => {
    const seen: InstallProgress[] = [];
    const run = runInstall(
      sh(
        'echo "$OPS_CONSOLE_PROGRESS$OPS_CONSOLE_NO_DESKTOP$OPS_CONSOLE_NO_OPEN"; printf "## 5.0%%\\r#### 40.0%%\\r" >&2; ( : </dev/tty ) 2>/dev/null || echo no terminal',
      ),
      process.env,
      (progress) => seen.push(progress),
    );
    expect(await run.done).toEqual({ code: 0, output: '111\nno terminal' });
    expect(seen).toContainEqual({ percent: 5 });
    expect(seen).toContainEqual({ percent: 40 });
  });

  it('answers a failure with its code and all it printed', async () => {
    const run = runInstall(sh('echo Downloading; echo "could not download" >&2; exit 3'), process.env, () => {});
    const { code, output } = await run.done;
    expect(code).toBe(3);
    expect(output.split('\n').sort()).toEqual(['Downloading', 'could not download']);
  });

  it('stops the script and what it started', async () => {
    const run = runInstall(sh('sleep 60 | cat; echo done'), process.env, () => {});
    run.stop();
    expect(await run.done).toEqual({ code: 1, output: '' });
  });

  it('fails when the script itself cannot be fetched, instead of running nothing', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'no-network-'));
    writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\necho "curl: (6) Could not resolve host" >&2\nexit 6\n', {
      mode: 0o755,
    });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const run = runInstall(installScript('linux'), env, () => {});
    expect(await run.done).toEqual({ code: 6, output: 'curl: (6) Could not resolve host' });
  });
});
