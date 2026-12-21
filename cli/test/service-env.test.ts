import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServiceDiagnosis } from '../src/service';
import { readServiceEnv, restoreServiceEnv, setServiceEnv } from '../src/service-env';
import { serviceStatusLines } from '../src/service-status';
import { tempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const dir = await tempDir('service-env-');
  dirs.push(dir);
  return dir;
}

describe('service.env', () => {
  it('reads literal values and leaves out what the console sets itself', async () => {
    const dir = await folder();
    await writeFile(
      path.join(dir, 'service.env'),
      '# ports\nexport OPS_CONSOLE_PORT=4600\nGREETING="hello # world"\nPATH=/tmp\nOPS_CONSOLE_DATA_DIR=/x\n',
    );
    const env = readServiceEnv(dir);
    expect(env.values).toEqual({ OPS_CONSOLE_PORT: '4600', GREETING: 'hello # world' });
    expect(env.ignored).toEqual(['PATH', 'OPS_CONSOLE_DATA_DIR']);
    expect(readServiceEnv(path.join(dir, 'missing'))).toEqual({ values: {}, ignored: [] });
  });

  it('up --lan sets one line, keeps the rest, and puts the file back when the daemon refuses', async () => {
    const dir = await folder();
    const file = path.join(dir, 'service.env');
    await writeFile(file, '# mine\nOPS_CONSOLE_LAN=false\nFOO=bar\n');
    const before = await setServiceEnv(dir, 'OPS_CONSOLE_LAN', 'true');
    expect(await readFile(file, 'utf8')).toBe('# mine\nOPS_CONSOLE_LAN=true\nFOO=bar\n');
    await restoreServiceEnv(dir, before);
    expect(await readFile(file, 'utf8')).toBe('# mine\nOPS_CONSOLE_LAN=false\nFOO=bar\n');

    const fresh = await folder();
    const none = await setServiceEnv(fresh, 'OPS_CONSOLE_LAN', 'true');
    expect(await readFile(path.join(fresh, 'service.env'), 'utf8')).toBe('OPS_CONSOLE_LAN=true\n');
    await restoreServiceEnv(fresh, none);
    expect(readServiceEnv(fresh).values).toEqual({});
  });
});

describe('ops-console service status', () => {
  const base = { version: '2.3.0', unit: '/u/ops-console.service', logs: '/l/daemon.log' };
  const of = (state: ServiceDiagnosis['state'], detail = 'why'): ServiceDiagnosis => ({
    manager: 'systemd',
    state,
    detail,
  });

  it('names the version, unit, log and memory protection on a healthy Linux service', () => {
    expect(
      serviceStatusLines({ ...base, diagnosis: of('ok'), linux: { protectedService: true, oomScore: -900 } }),
    ).toEqual([
      'Ops Console service',
      '  Status: installed · ops-console@2.3.0',
      '  Unit: /u/ops-console.service',
      '  Logs: /l/daemon.log',
      '  Memory protection: on (ops-console service protect)',
      '  OOM score: -900',
    ]);
  });

  it('says what is wrong and what to run next', () => {
    const lines = serviceStatusLines({ ...base, diagnosis: of('linger-disabled', 'lingering is off') });
    expect(lines).toContain('  [linger-disabled] lingering is off');
    expect(lines.at(-1)).toMatch(/^ {2}Next: Run sudo loginctl enable-linger "\$\(id -un\)"/);
    expect(serviceStatusLines({ ...base, diagnosis: of('restart-pending') })[1]).toBe(
      '  Status: needs an update or repair',
    );
    expect(serviceStatusLines({ ...base, diagnosis: of('not-installed') })[1]).toBe('  Status: not installed');
    expect(
      serviceStatusLines({ ...base, diagnosis: of('ok'), linux: { protectedService: false, oomScore: null } }),
    ).toContain('  Memory protection: off. Run `ops-console service protect`.');
  });
});
