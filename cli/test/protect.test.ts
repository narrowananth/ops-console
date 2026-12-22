import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DROP_IN, type ProtectHost, protect, protectedService, protectPlan, unprotect } from '../src/protect';
import { tempDir } from './helpers';

const cleanups: string[] = [];
afterEach(async () => {
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * A machine whose `/etc/systemd/system` and `~/.config/systemd/user` are temp folders. "sudo" runs the root script
 * with `sh`, a `systemctl` that answers MainPID 0 first on PATH, and records each script.
 */
async function host(options: { remote?: string[]; sudoWorks?: boolean; answers?: boolean[] } = {}) {
  const root = await tempDir('protect-');
  cleanups.push(root);
  const bin = path.join(root, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\n[ "$1" = show ] && echo 0\nexit 0\n');
  await chmod(path.join(bin, 'systemctl'), 0o755);
  const lines: string[] = [];
  const scripts: string[] = [];
  const answers = [...(options.answers ?? [])];
  const place = {
    uid: 1000,
    systemDir: path.join(root, 'etc/systemd/system'),
    userUnitDir: path.join(root, 'home/.config/systemd/user'),
    service: 'ops-console.service',
  };
  const fake: ProtectHost = {
    place,
    out: (line) => lines.push(line),
    ask: async (_question, yes) => answers.shift() ?? yes,
    sudo: (script) => {
      scripts.push(script);
      if (options.sudoWorks === false) return false;
      return spawnSync('/bin/sh', ['-c', script], { env: { PATH: `${bin}:/usr/bin:/bin` } }).status === 0;
    },
    reloadUser: () => lines.push('(user manager reloaded)'),
    remoteUnits: () => options.remote ?? [],
    memoryController: () => true,
    exists: existsSync,
  };
  return { fake, place, root, lines, scripts };
}

// systemd's drop-ins are Linux's; the fake sudo runs its script with /bin/sh, which Windows lacks.
describe.skipIf(process.platform === 'win32')('ops-console service protect', () => {
  it('writes the root drop-ins through one sudo script and the user ones as the operator', async () => {
    const { fake, place, lines, scripts } = await host();
    expect(await protect(fake, false)).toBe(0);
    expect(scripts).toHaveLength(1);
    const managerDropIn = path.join(place.systemDir, 'user@1000.service.d', DROP_IN);
    expect(await readFile(managerDropIn, 'utf8')).toContain('[Service]\nMemoryLow=2G\nOOMScoreAdjust=-900\n');
    expect(await readFile(path.join(place.systemDir, 'user.slice.d', DROP_IN), 'utf8')).toContain('MemoryLow=2G');
    const daemon = path.join(place.userUnitDir, 'ops-console.service.d', DROP_IN);
    expect(await readFile(daemon, 'utf8')).toContain('OOMScoreAdjust=-900');
    const manager = path.join(path.dirname(place.userUnitDir), 'user.conf.d', DROP_IN);
    expect(await readFile(manager, 'utf8')).toContain('[Manager]\nDefaultOOMScoreAdjust=200');
    expect(protectedService(place)).toBe(true);
    expect(lines.join('\n')).toContain('Drop-ins it writes, as root through sudo:');
    expect(lines.join('\n')).toContain(`${managerDropIn}: MemoryLow=2G OOMScoreAdjust=-900`);
    expect(lines.join('\n')).toContain('ops-console service restart');
  });

  it('protects tailscaled and ssh only when the operator says so', async () => {
    const declined = await host({ remote: ['tailscaled.service', 'ssh.service'], answers: [false] });
    await protect(declined.fake, false);
    expect(existsSync(path.join(declined.place.systemDir, 'tailscaled.service.d', DROP_IN))).toBe(false);

    const agreed = await host({ remote: ['tailscaled.service'] });
    await protect(agreed.fake, true);
    expect(await readFile(path.join(agreed.place.systemDir, 'tailscaled.service.d', DROP_IN), 'utf8')).toContain(
      'MemoryLow=256M\nOOMScoreAdjust=-900',
    );
    expect(await readFile(path.join(agreed.place.systemDir, 'system.slice.d', DROP_IN), 'utf8')).toContain(
      'MemoryLow=512M',
    );
  });

  it('takes the drop-ins it wrote as the operator back when sudo fails', async () => {
    const { fake, place, lines } = await host({ sudoWorks: false });
    expect(await protect(fake, true)).toBe(1);
    expect(existsSync(path.join(place.userUnitDir, 'ops-console.service.d', DROP_IN))).toBe(false);
    expect(existsSync(path.join(path.dirname(place.userUnitDir), 'user.conf.d', DROP_IN))).toBe(false);
    expect(lines.join('\n')).toContain('nothing changed');
  });

  it('undoes everything, keeping shared drop-ins while another user is protected', async () => {
    const { fake, place, lines } = await host({ remote: ['tailscaled.service'] });
    await protect(fake, true);
    // Another user protected the same machine.
    await mkdir(path.join(place.systemDir, 'user@1001.service.d'), { recursive: true });
    await writeFile(path.join(place.systemDir, 'user@1001.service.d', DROP_IN), '[Service]\n');
    lines.length = 0;

    expect(await unprotect(fake, true)).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('Removes:');
    expect(text).toContain(
      `${path.join(place.systemDir, 'user.slice.d', DROP_IN)} (kept while another user is protected)`,
    );
    expect(existsSync(path.join(place.systemDir, 'user@1000.service.d', DROP_IN))).toBe(false);
    expect(existsSync(path.join(place.systemDir, 'user.slice.d', DROP_IN))).toBe(true);
    expect(existsSync(path.join(place.systemDir, 'tailscaled.service.d', DROP_IN))).toBe(true);
    expect(protectedService(place)).toBe(false);

    // The last protected user takes the shared ones too.
    await rm(path.join(place.systemDir, 'user@1001.service.d'), { recursive: true });
    await unprotect(fake, true);
    expect(existsSync(path.join(place.systemDir, 'user.slice.d', DROP_IN))).toBe(false);
  });

  it('says so when there is nothing to undo', async () => {
    const { fake, lines } = await host();
    expect(await unprotect(fake, true)).toBe(0);
    expect(lines).toContain('Nothing to remove: this machine is not protected.');
  });

  it('plans the manager drop-in for the operator uid only', () => {
    const plan = protectPlan(
      { uid: 42, systemDir: '/etc/systemd/system', userUnitDir: '/home/a/.config/systemd/user', service: 'x.service' },
      null,
    );
    expect(plan.system.map((file) => file.unit)).toEqual(['user.slice', 'user-42.slice', 'user@42.service']);
    expect(plan.oomUnits).toEqual(['user@42.service']);
  });
});
