import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { userInfo } from 'node:os';
import path from 'node:path';
import { freePort, tempDir, writeProgram } from '../helpers';

const SSHD = '/usr/sbin/sshd';

/** Whether this machine has an SSH server to test against. Windows runners have none. */
export const hasSshd = process.platform !== 'win32' && existsSync(SSHD);

/** The container engine on the machine: `containers` in its folder says what runs, `calls` what was asked of it. */
const DOCKER = `#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/calls"
for last in "$@"; do :; done
known() { grep -q "^$last " "$here/containers" || { echo "Error response from daemon: No such container: $last" >&2; exit 1; }; }
state() { known; sed "s/^$last .*/$last $1/" "$here/containers" > "$here/next"; mv "$here/next" "$here/containers"; echo "$last"; }
case "$1" in
  ps)
    [ -e "$here/denied" ] && { echo "permission denied while trying to connect to the docker API" >&2; exit 1; }
    while read -r name state; do
      case $name in shop-db) image=postgres:16 ;; shop-cache) image=redis:7-alpine ;; *) image=example/shop:1 ;; esac
      printf 'id-%s\\t%s\\t%s\\t%s\\tUp 3 hours\\t\\n' "$name" "$name" "$image" "$state"
    done < "$here/containers" ;;
  stats) grep ' running' "$here/containers" | while read -r name state; do printf '%s\\t1.50%%\\t12.5MiB / 14GiB\\n' "$name"; done ;;
  start) state running ;;
  stop) state exited ;;
  restart) state running ;;
  logs) known; echo "ready on 8080"; echo "a warning" >&2; [ "$2" = -f ] && sleep 60 ;;
  inspect)
    known
    case "$*" in
      *State.Running*) printf '%s %s\\n' "$(grep -q "^$last running" "$here/containers" && echo true || echo false)" "$(cat "$here/network")" ;;
      *) cat "$here/config" ;;
    esac ;;
esac
`;

export type Sshd = {
  port: number;
  user: string;
  /** The private key the machine lets in: its path and text. */
  key: { path: string; text: string };
  /** The same key under a passphrase. */
  lockedKey: { path: string; passphrase: string };
  /** The folder of its container engine; tests write what the engine says there. */
  docker: string;
  calls: () => Promise<string[]>;
  /** Shows a new host key from the next start on. */
  newHostKey: () => void;
  stop: () => Promise<void>;
  start: () => Promise<void>;
};

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    // The banner, so the daemon reads before the port closes again.
    socket.once('data', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

/** A real `sshd` on this machine's loopback, signed in to as the user the tests run as. */
export async function startSshd(): Promise<Sshd> {
  // A space, as the console's data folder on macOS has one.
  const dir = await tempDir('ops console sshd-');
  const docker = await tempDir('ops-console-docker-');
  const file = (name: string) => path.join(dir, name);
  const makeKey = (name: string, passphrase = '') =>
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-C', 'test', '-f', file(name)]);
  makeKey('host');
  makeKey('user');
  makeKey('locked', 'pass "phrase" $1');
  await writeFile(
    file('allowed'),
    (await readFile(file('user.pub'), 'utf8')) + (await readFile(file('locked.pub'), 'utf8')),
  );
  await writeProgram(path.join(docker, 'docker'), DOCKER);
  await writeFile(path.join(docker, 'containers'), 'shop-app running\nshop-db running\nshop-cache exited\n');
  await writeFile(path.join(docker, 'calls'), '');
  const port = await freePort();
  await writeFile(
    file('sshd_config'),
    [
      `Port ${port}`,
      'ListenAddress 127.0.0.1',
      `HostKey "${file('host')}"`,
      `AuthorizedKeysFile "${file('allowed')}"`,
      'StrictModes no',
      'UsePAM no',
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      'PidFile none',
      `SetEnv PATH=${docker}:/usr/bin:/bin:/usr/sbin:/sbin`,
      '',
    ].join('\n'),
  );
  let child: ChildProcess | undefined;
  const start = async () => {
    child = spawn(SSHD, ['-f', file('sshd_config'), '-D', '-e'], { stdio: 'ignore' });
    const deadline = Date.now() + 10_000;
    while (!(await answers(port))) {
      if (Date.now() > deadline) throw new Error('sshd did not start');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const stop = async () => {
    const ending = child;
    child = undefined;
    if (!ending || ending.exitCode !== null) return;
    await new Promise((resolve) => {
      ending.once('exit', resolve);
      ending.kill();
    });
  };
  await start();
  return {
    port,
    user: userInfo().username,
    key: { path: file('user'), text: await readFile(file('user'), 'utf8') },
    lockedKey: { path: file('locked'), passphrase: 'pass "phrase" $1' },
    docker,
    calls: async () => (await readFile(path.join(docker, 'calls'), 'utf8')).split('\n').filter(Boolean),
    newHostKey: () => {
      execFileSync('rm', ['-f', file('host'), file('host.pub')]);
      makeKey('host');
    },
    start,
    stop,
  };
}
