import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { tempDir, writeProgram } from '../helpers';

/** What `readOverview` reads, as the overview script prints it on a small Linux machine. */
export const LINUX_OVERVIEW = `@@begin
@@platform
linux
@@system
Ubuntu 24.04.1 LTS
@@uptime
93784.21
@@cpus
4
@@load
0.52 0.40 0.31
@@memory
MemTotal:       8000000 kB
MemFree:         500000 kB
MemAvailable:   6000000 kB
SwapTotal:      2000000 kB
SwapFree:       1500000 kB
@@network
93784.21 300000.00
    lo: 9000 9 0 0 0 0 0 0 9000 9 0 0 0 0 0 0
  eth0:    1000 9 0 0 0 0 0 0 5000 9 0 0 0 0 0 0
vetha1: 100 9 0 0 0 0 0 0 100 9 0 0 0 0 0 0
93786.21 300004.00
    lo: 9900 9 0 0 0 0 0 0 9900 9 0 0 0 0 0 0
  eth0:    3000 9 0 0 0 0 0 0 5500 9 0 0 0 0 0 0
vetha1: 900 9 0 0 0 0 0 0 900 9 0 0 0 0 0 0
@@cpu
cpu  1000 0 500 8000 500 0 0 0 0 0
cpu  1030 0 520 8045 505 0 0 0 0 0
@@programs
node\t3\t21.5\t700000000
postgres\t9\t0.4\t900000000
postgres\t9\t0.4\t900000000
node\t3\t21.5\t700000000
@@failed
● shop-backup.service loaded failed failed Nightly backup
@@restart
yes
@@manager
apt-get
@@waiting
Inst openssl [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates [amd64])
Inst linux-image-6.8.0-50-generic (6.8.0-50.51 Ubuntu:24.04/noble-updates [amd64])
Conf openssl (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates [amd64])
@@disks
Filesystem     1024-blocks     Used Available Capacity Mounted on
overlay             900000   100000    800000      12% /var/lib/docker/overlay2/x/merged
/dev/sda1         50000000 20000000  30000000      40% /
/dev/loop3           65000    65000         0     100% /snap/core/1
/dev/sdb1        100000000 10000000  90000000      10% /srv/big files
tmpfs               800000        0    800000       0% /run
@@engine
docker
@@containers
a1\tshop-app,web/shop-app\texample/shop:1\trunning\tUp 3 hours (healthy)\t0.0.0.0:80->80/tcp\tmaintainer=me,com.docker.compose.project=shop,a=b
b2\tshop-cache\tredis:7-alpine\texited\tExited (0) 2 days ago\t
c3\tshop-db\tpostgis/postgis:16-3.4\trunning\tUp 3 hours\t5432/tcp
@@stats
shop-app\t2.50%\t12.5MiB / 7.6GiB
shop-db\t0.10%\t1.2GiB / 7.6GiB
@@machine
host=web-1
kernel=Linux 6.8.0-45-generic
architecture=x86_64
sys_vendor=Example
product_name=System Product Name
board_vendor=Example
board_name=Tower 100
chassis_type=3
bios_vendor=Example Firmware
bios_version=F.10
bios_date=01/02/2025
device_tree=
virtual=none
@@processor
Architecture:             x86_64
CPU(s):                   4
Model name:               Intel(R) Core(TM) i5-0000 CPU @ 3.00GHz
Thread(s) per core:       2
Core(s) per socket:       2
Socket(s):                1
CPU max MHz:              3600.0000
@@modules
MEMORY_ARRAY_NUM_DEVICES=2
MEMORY_DEVICE_0_SIZE=8589934592
MEMORY_DEVICE_0_TYPE=DDR4
MEMORY_DEVICE_0_SPEED_MTS=3200
MEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=2666
MEMORY_DEVICE_1_PRESENT=0
@@pci
0000:00:02.0 "VGA compatible controller" "Intel Corporation" "Example-S [UHD Graphics 600]" -r02 "Example" "Device 0001"
0000:01:00.0 "Ethernet controller" "Example Semiconductor Co., Ltd." "EX8000 Gigabit Ethernet" "Example" "Device 0002"
@@heat
61000 80000 100000
@@drives
sdb\t0\t1\tCard Reader\t- - -
sda\t1000215216\t0\tExample SSD 500\t38000 70000 -
nvme0n1\t2000409264\t0\tExample NVMe 1000\t90850 84850 84850
@@cards
eth0\tup\tno\t1000\t192.0.2.10/24\t0000:01:00.0
wlan0\tdown\tyes\t\t\t0000:02:00.0
@@end
`;

/** What `readWorkloads` reads, from a machine that runs one of everything. */
export const WORKLOADS = `@@begin
@@kubernetes
@@nodes
node-1   True    v1.33.1
node-2   False   v1.33.1
@@sets
Deployment    shop          web    2        3        <none>   <none>   example/web:1,example/proxy:2
StatefulSet   shop          db     <none>   1        <none>   <none>   postgres:16
DaemonSet     kube-system   net    <none>   <none>   2        2        example/net:1
@@pods
shop          web-1   Running     true,true    <none>                    0,1   node-1
shop          web-2   Running     true,false   <none>,CrashLoopBackOff   0,7   node-1
shop          web-3   Pending     <none>       <none>                    <none>   <none>
@@terraform
Terraform v1.17.2
@@folders
/srv/infra\t12\t1.17.2\t\tstaging,\t1766000000
/srv/dns\t\t\ts3\t\t
@@services
cron.service\tactive\trunning\t/usr/lib/systemd/system/cron.service\t400000\tRegular background jobs
shop-worker.service\tactive\trunning\t/etc/systemd/system/shop-worker.service\t18446744073709551615\tShop worker
shop-backup.service\tfailed\tfailed\t/etc/systemd/system/shop-backup.service\t[not set]\tNightly backup
@@pm2
0\tapi\tonline\t1.5\t52428800\t4
@@ss
State   Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN  0      511          0.0.0.0:80        0.0.0.0:*    users:(("nginx",pid=9,fd=6))
LISTEN  0      511             [::]:80           [::]:*
LISTEN  0      200        127.0.0.1:5432      0.0.0.0:*
@@tools
nginx
node
@@end
`;

const PROGRAM = `#!/bin/sh
here=$(dirname "$0")
PATH="$here/engine:$PATH"
for last in "$@"; do :; done
case "$*" in *"-O exit"*) exit 0 ;; esac
echo "$*" | tr '\\n' ' ' >> "$here/calls"; echo >> "$here/calls"
mode=$(head -n 1 "$here/next"); sed 1d "$here/next" > "$here/rest"; mv "$here/rest" "$here/next"
case $mode in held*) while [ ! -e "$here/go" ]; do sleep 0.05; done ;; esac
if [ "$mode" = refused ]; then echo "ssh: connect to host shop.example.com port 22: Connection refused" >&2; exit 255; fi
for option in "$@"; do
  case $option in UserKnownHostsFile=*)
    file=\${option#UserKnownHostsFile=\\"}
    echo "ops-shop ssh-ed25519 AAAAC3NzaC1lZDI1NTE5" > "\${file%\\"}"
    echo "Permission denied (publickey)." >&2; exit 255 ;;
  esac
done
if [ "$mode" = changed ]; then echo "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @" >&2; exit 255; fi
if [ "$mode" = denied ] || [ "$mode" = held-denied ]; then echo "me@shop.example.com: Permission denied (publickey)." >&2; exit 255; fi
if [ -e "$here/password" ]; then
  if "$SSH_ASKPASS" "me@bastion.example.com's password: " > "$here/bastion"; then echo "told the jump host" >&2; exit 1; fi
  if [ "$("$SSH_ASKPASS" "me@$OPS_CONSOLE_SSH_HOST's password: ")" != "$(cat "$here/password")" ]; then
    echo "me@shop.example.com: Permission denied (password)." >&2; exit 255
  fi
fi
while [ $# -gt 0 ]; do
  [ "$1" = -W ] && exec '${process.execPath}' "$here/forward.mjs" "$2"
  shift
done
if [ "$mode" = dropped ]; then
  case "$last" in *"sh -s") printf '%s\\n' "$last" | head -n 1 | sh; cat > /dev/null ;; *) sh -c "$last" ;; esac
  echo "client_loop: send disconnect: Broken pipe" >&2; exit 255
fi
case "$last" in
  *"sh -s")
    printf '%s\\n' "$last" | head -n 1 | sh
    script=$(cat)
    case "$script" in
      *pm2_apps*) cat "$here/workloads" ;;
      *linux_specification*) cat "$here/overview" ;;
      *) printf '%s\\n' "$script" | sed "s|/var/log/ops-console|$here/log|g" | sh -s ;;
    esac ;;
  shop.example.com) exec sh ;;
  *) exec sh -c "$last" ;;
esac
`;

/** Stands before this machine's own container engine, which no test may reach. */
const DOCKER = `#!/bin/sh
here=$(dirname "$0")
[ "$1" = inspect ] && cat "$here/config"
exit 0
`;

/** Takes the password in `engine/sudo-password`, as an account that has to give one. */
const SUDO = `#!/bin/sh
here=$(dirname "$0")
case "$1" in
  -A) [ "$("$SUDO_ASKPASS")" = "$(cat "$here/sudo-password")" ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; } ;;
  *) if [ -e "$here/sudo-password" ]; then echo "sudo: a password is required" >&2; exit 1; fi ;;
esac
shift
exec "$@"
`;

const APT = `#!/bin/sh
here=$(dirname "$0")
case "$*" in
  *-s*upgrade) cat "$here/apt-list" ;;
  *upgrade) echo "Unpacking openssl"; : > "$here/apt-list" ;;
esac
`;

const FORWARD = `import { connect } from 'node:net';
const [host, port] = process.argv[2].split(':');
const socket = connect(Number(port), host);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('close', () => process.exit(0));
`;

/** How a call goes when the machine does not just answer it. */
type Mode = 'refused' | 'denied' | 'dropped' | 'changed' | 'held' | 'held-denied';

/**
 * An `ssh` that runs each command on this machine, for what a real `sshd` cannot be made to do. `folder` holds it
 * under the name `ssh`. It is a shell script: not for Windows. Its container engine knows every container, and answers
 * `inspect` with what is in `engine/config`. Its `sudo` asks for what is in `engine/sudo-password`, when that is there,
 * one package waits, and a restart is a line in `engine/restarts`.
 */
export async function fakeSsh(password?: string) {
  const folder = await tempDir('ops-console-ssh-');
  const file = (name: string) => path.join(folder, name);
  const program = await writeProgram(file('ssh'), PROGRAM);
  await mkdir(file('engine'));
  const docker = await writeProgram(file('engine/docker'), DOCKER);
  await writeFile(file('engine/config'), '{}');
  // None of these may reach the machine the tests run on.
  await writeProgram(file('engine/sudo'), SUDO);
  await writeProgram(file('engine/uname'), '#!/bin/sh\necho Linux\n');
  await writeProgram(file('engine/apt-get'), APT);
  await writeFile(file('engine/apt-list'), 'Inst openssl [3.0.13] (3.0.14 Ubuntu:24.04/noble-updates [amd64])\n');
  for (const name of ['systemctl', 'shutdown', 'reboot'])
    await writeProgram(file(`engine/${name}`), `#!/bin/sh\necho "$0 $*" >> "$(dirname "$0")/restarts"\n`);
  await writeFile(file('forward.mjs'), FORWARD);
  await writeFile(file('overview'), LINUX_OVERVIEW);
  await writeFile(file('workloads'), WORKLOADS);
  await writeFile(file('next'), '');
  await writeFile(file('calls'), '');
  if (password !== undefined) await writeFile(file('password'), password);
  // macOS scans a new program at its first start, for seconds on a busy machine: not on the console's time limits.
  await promisify(execFile)(program, ['-O', 'exit']);
  await promisify(execFile)(docker, ['version']);
  return {
    program,
    folder,
    /** The next calls go this way, one each; the ones after them are answered. */
    next: (...modes: Mode[]) => appendFile(file('next'), modes.map((mode) => `${mode}\n`).join('')),
    /** Lets the held calls go on, and every later one. */
    release: () => writeFile(file('go'), ''),
    calls: async () => (await readFile(file('calls'), 'utf8')).split('\n').filter(Boolean),
  };
}
