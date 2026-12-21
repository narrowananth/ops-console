import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * `ops-console service protect` (Linux): systemd drop-ins that keep the daemon, and optionally Tailscale and SSH,
 * alive when memory runs out. The OOM killer picks the agents first: the user manager starts what it runs at
 * `DefaultOOMScoreAdjust=200`, the daemon itself runs at -900, and the daemon raises the agents it starts to 300.
 */
export const DROP_IN = '90-ops-console-protect.conf';
export const PROTECTED_ADJUST = -900;
/** Remote units the operator may also protect, so they can still reach the machine. */
export const REMOTE_UNITS = ['tailscaled.service', 'ssh.service', 'sshd.service'];

export type DropIn = {
  /** The unit (or manager config) folder the drop-in sits in, as `<unit>.d`. */
  unit: string;
  path: string;
  section: 'Slice' | 'Scope' | 'Service' | 'Manager';
  props: Record<string, string>;
  /** Shared by every protected user: removed only once no user is protected. */
  shared: boolean;
};

export type ProtectPlan = { system: DropIn[]; user: DropIn[]; oomUnits: string[] };

export type ProtectPlace = {
  uid: number;
  /** `/etc/systemd/system`, or a test folder. */
  systemDir: string;
  /** `~/.config/systemd/user`. */
  userUnitDir: string;
  /** The daemon's unit name. */
  service: string;
};

const dropIn = (
  dir: string,
  unit: string,
  section: DropIn['section'],
  props: Record<string, string>,
  shared = false,
): DropIn => ({ unit, path: path.posix.join(dir, `${unit}.d`, DROP_IN), section, props, shared });

/** The drop-ins protect writes; `remote` the units of `REMOTE_UNITS` that exist here. */
export function protectPlan(place: ProtectPlace, remote: string[] | null): ProtectPlan {
  const { uid, systemDir, userUnitDir } = place;
  const userManager = `user@${uid}.service`;
  const system: DropIn[] = [
    dropIn(systemDir, 'user.slice', 'Slice', { MemoryLow: '2G' }, true),
    dropIn(systemDir, `user-${uid}.slice`, 'Slice', { MemoryLow: '2G' }),
    dropIn(systemDir, userManager, 'Service', { MemoryLow: '2G', OOMScoreAdjust: String(PROTECTED_ADJUST) }),
  ];
  const oomUnits = [userManager];
  if (remote !== null) {
    system.push(dropIn(systemDir, 'system.slice', 'Slice', { MemoryLow: '512M' }, true));
    for (const unit of remote) {
      system.push(
        dropIn(systemDir, unit, 'Service', { MemoryLow: '256M', OOMScoreAdjust: String(PROTECTED_ADJUST) }, true),
      );
      oomUnits.push(unit);
    }
  }
  const configDir = path.posix.dirname(userUnitDir);
  const user: DropIn[] = [
    {
      unit: 'user.conf',
      path: path.posix.join(configDir, 'user.conf.d', DROP_IN),
      section: 'Manager',
      props: { DefaultOOMScoreAdjust: '200' },
      shared: false,
    },
    dropIn(userUnitDir, 'app.slice', 'Slice', { MemoryLow: '1536M' }),
    dropIn(userUnitDir, 'init.scope', 'Scope', { MemoryLow: '256M' }),
    dropIn(userUnitDir, place.service, 'Service', { OOMScoreAdjust: String(PROTECTED_ADJUST) }),
  ];
  return { system, user, oomUnits };
}

export function dropInText(file: DropIn): string {
  const lines = Object.entries(file.props).map(([key, value]) => `${key}=${value}`);
  return `# Written by ops-console service protect; ops-console service protect --undo removes it.\n[${file.section}]\n${lines.join('\n')}\n`;
}

export const describe = (file: DropIn) =>
  `${file.path}: ${Object.entries(file.props)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ')}`;

/** Single quotes for `sh`: nothing inside expands. */
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The root script: each drop-in through a heredoc, a reload, then the new scores into the running units. */
export function applyScript(plan: ProtectPlan): string {
  const lines = ['set -e'];
  for (const file of plan.system) {
    lines.push(`mkdir -p ${quote(path.posix.dirname(file.path))}`);
    lines.push(`cat > ${quote(file.path)} <<'OPS_CONSOLE_EOF'\n${dropInText(file)}OPS_CONSOLE_EOF`);
  }
  lines.push('systemctl daemon-reload');
  for (const unit of plan.oomUnits) {
    lines.push(
      `pid=$(systemctl show --property=MainPID --value ${quote(unit)} 2>/dev/null || true)`,
      `if [ -n "$pid" ] && [ "$pid" != 0 ]; then echo ${PROTECTED_ADJUST} > /proc/$pid/oom_score_adj 2>/dev/null || true; fi`,
    );
  }
  return lines.join('\n');
}

/** Whether another user is still protected: some `user@*.service.d` other than `uid`'s holds the drop-in. */
export function otherUsersProtected(
  systemDir: string,
  uid: number,
  exists: (file: string) => boolean = existsSync,
  list: (dir: string) => string[] = listDir,
): boolean {
  return list(systemDir).some(
    (name) =>
      /^user@\d+\.service\.d$/.test(name) &&
      name !== `user@${uid}.service.d` &&
      exists(path.posix.join(systemDir, name, DROP_IN)),
  );
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** The script `--undo` runs as root: the system drop-ins that exist, the shared ones only when no one else needs them. */
export function undoScript(files: DropIn[], keepShared: boolean): string {
  const removed = files.filter((file) => !(file.shared && keepShared));
  return ['set -e', ...removed.map((file) => `rm -f ${quote(file.path)}`), 'systemctl daemon-reload'].join('\n');
}

/** What protect reaches outside itself; tests pass a fake. */
export type ProtectHost = {
  place: ProtectPlace;
  out(line: string): void;
  ask(question: string, yes: boolean): Promise<boolean>;
  /** Runs the root script through `sudo /bin/sh -c`; false when sudo or the script failed. */
  sudo(script: string): boolean;
  /** `systemctl --user daemon-reload`. */
  reloadUser(): void;
  /** Which of `REMOTE_UNITS` exist here. */
  remoteUnits(): string[];
  /** Whether the cgroup tree delegates memory, without which MemoryLow does nothing. */
  memoryController(): boolean;
  exists(file: string): boolean;
};

/** Writes the drop-ins; returns what each file held before (null when it did not exist), to put back on a failure. */
async function writeUser(files: DropIn[]): Promise<Map<string, string | null>> {
  const before = new Map<string, string | null>();
  for (const file of files) {
    before.set(file.path, existsSync(file.path) ? readFileSync(file.path, 'utf8') : null);
    await mkdir(path.dirname(file.path), { recursive: true });
    await writeFile(file.path, dropInText(file));
  }
  return before;
}

/** Puts each file back as it was before `writeUser`. */
async function restoreUser(before: Map<string, string | null>): Promise<void> {
  for (const [file, text] of before) {
    if (text === null) await rm(file, { force: true });
    else await writeFile(file, text);
  }
}

async function removeUser(files: DropIn[]): Promise<void> {
  for (const file of files) await rm(file.path, { force: true });
}

/** Writes the drop-ins after showing them and asking. Exit code. */
export async function protect(host: ProtectHost, yes: boolean): Promise<number> {
  host.out(
    'Protect keeps Ops Console responsive when memory runs out: the OOM killer then ends agents before the console.\n' +
      'It writes systemd drop-ins, some as root through sudo.',
  );
  const units = host.remoteUnits();
  const remote =
    units.length > 0 &&
    (yes ||
      (await host.ask(
        `Also protect ${units.join(', ')} so you can still reach this machine when memory runs out?`,
        false,
      )));
  const plan = protectPlan(host.place, remote ? units : null);
  host.out('\nDrop-ins it writes, as root through sudo:');
  for (const file of plan.system) host.out(`  ${describe(file)}`);
  host.out('As you:');
  for (const file of plan.user) host.out(`  ${describe(file)}`);
  if (!host.memoryController()) {
    host.out(
      '\nThe memory controller is off in this kernel (no memory in /sys/fs/cgroup/cgroup.controllers), so MemoryLow does nothing; the OOM scores still apply.',
    );
  }
  if (!yes && !(await host.ask('Apply these settings?', true))) {
    host.out('Nothing changed.');
    return 1;
  }
  const before = await writeUser(plan.user);
  if (!host.sudo(applyScript(plan))) {
    await restoreUser(before);
    host.out('sudo did not run the changes; nothing changed.');
    return 1;
  }
  host.reloadUser();
  host.out('\nProtected. Run ops-console service restart for the daemon to take its new OOM score.');
  return 0;
}

/** Removes what protect wrote. Exit code. */
export async function unprotect(host: ProtectHost, yes: boolean): Promise<number> {
  const full = protectPlan(host.place, REMOTE_UNITS);
  const system = full.system.filter((file) => host.exists(file.path));
  const user = full.user.filter((file) => host.exists(file.path));
  if (system.length === 0 && user.length === 0) {
    host.out('Nothing to remove: this machine is not protected.');
    return 0;
  }
  const keepShared = otherUsersProtected(host.place.systemDir, host.place.uid, host.exists);
  host.out('Removes:');
  for (const file of [...system, ...user]) {
    host.out(`  ${file.path}${file.shared && keepShared ? ' (kept while another user is protected)' : ''}`);
  }
  if (!yes && !(await host.ask('Remove these drop-ins?', true))) {
    host.out('Nothing changed.');
    return 1;
  }
  await removeUser(user);
  if (system.length > 0 && !host.sudo(undoScript(system, keepShared))) {
    host.out('sudo did not remove the system drop-ins; the ones written as you are gone.');
    host.reloadUser();
    return 1;
  }
  host.reloadUser();
  host.out('Removed. Run ops-console service restart for the daemon to drop its OOM score.');
  return 0;
}

/** This machine: real sudo, systemctl and files. */
export function machineProtectHost(
  place: ProtectPlace,
  out: (line: string) => void,
  ask: ProtectHost['ask'],
): ProtectHost {
  return {
    place,
    out,
    ask,
    sudo: (script) => spawnSync('sudo', ['/bin/sh', '-c', script], { stdio: 'inherit' }).status === 0,
    reloadUser: () => {
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    },
    remoteUnits: () => {
      const result = spawnSync('systemctl', ['show', '--property=Id,LoadState', ...REMOTE_UNITS], {
        encoding: 'utf8',
      });
      return (result.stdout ?? '')
        .split(/\n\s*\n/)
        .filter((block) => /^LoadState=loaded$/m.test(block))
        .map((block) => /^Id=(.+)$/m.exec(block)?.[1] ?? '')
        .filter((id) => REMOTE_UNITS.includes(id));
    },
    memoryController: () => {
      try {
        return readFileSync('/sys/fs/cgroup/cgroup.controllers', 'utf8').split(/\s+/).includes('memory');
      } catch {
        return false;
      }
    },
    exists: existsSync,
  };
}

/** Whether the daemon's unit carries protect's drop-in. */
export function protectedService(place: ProtectPlace, exists = existsSync): boolean {
  return exists(path.posix.join(place.userUnitDir, `${place.service}.d`, DROP_IN));
}
