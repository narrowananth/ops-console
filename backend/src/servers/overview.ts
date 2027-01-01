import {
  CONNECTION_CATALOG,
  type ConnectionType,
  ContainerEngine,
  type ServerContainer,
  type ServerOverview,
  ServerPlatform,
  throughServer,
} from '@ops-console/shared';
import { FIND_ENGINE, LIMITED } from './remote-commands';
import { numberIn, sections } from './script-output';
import { readSpecification, SPECIFICATION } from './specification';
import { restartIn, updatesIn, WAITING } from './updates';

/**
 * Reads the machine in one go: each part starts with a line `@@name`. It is one function, read whole before it runs,
 * so no program in it can swallow the rest of the script from stdin.
 */
const SCRIPT = String.raw`at() { echo "@@$1"; }
updates() {
  manager=$(manager)
  at manager; echo "$manager"
  if [ "$manager" = softwareupdate ]; then
    at recommended; defaults read /Library/Preferences/com.apple.SoftwareUpdate RecommendedUpdates
    if command -v brew >/dev/null 2>&1; then at brew; HOMEBREW_NO_AUTO_UPDATE=1 limited brew outdated --verbose; fi
  else list=$(waiting "$manager") && { at waiting; printf '%s\n' "$list"; }; fi
}
counters() { head -n 1 /proc/stat; cat /proc/[0-9]*/stat; }
# Every process twice, a second apart, then its pages. The name of one stands in brackets and may hold any character.
programs() {
  { printf '%s\n' "$1"; echo second; printf '%s\n' "$2"; echo pages; grep -H '' /proc/[0-9]*/statm; } |
    awk -v page="$(getconf PAGESIZE || echo 4096)" '
      $0 == "second" || $0 == "pages" { part = $0; next }
      /^cpu / { for (i = 2; i <= 9; i++) ticks += part == "second" ? $i : -$i; next }
      part == "pages" { split($1, path, "/"); if (path[3] in name) memory[name[path[3]]] += ($2 - $3) * page; next }
      match($0, /\(.*\)/) {
        pid = $1; one = substr($0, RSTART + 1, RLENGTH - 2); sub(/\/.*/, "", one)
        split(substr($0, RSTART + RLENGTH + 1), field, " "); spent = field[12] + field[13]
        if (part != "second") { before[pid] = spent; next }
        name[pid] = one; count[one]++
        if (pid in before && spent > before[pid]) cpu[one] += spent - before[pid]
      }
      END { for (one in count) printf "%s\t%d\t%.1f\t%.0f\n", one, count[one], (ticks > 0 ? 100 * cpu[one] / ticks : 0), memory[one] }'
}
top_of() {
  tab=$(printf '\t')
  printf '%s\n' "$1" | sort -t "$tab" -k 3,3nr | head -n 6
  printf '%s\n' "$1" | sort -t "$tab" -k 4,4nr | head -n 6
}
linux() {
  at system
  if [ -r /etc/os-release ]; then (. /etc/os-release; echo "$PRETTY_NAME"); else uname -sr; fi
  at uptime; cut -d ' ' -f 1 /proc/uptime
  at cpus; grep -c '^processor' /proc/cpuinfo
  at load; cut -d ' ' -f 1-3 /proc/loadavg
  at memory; cat /proc/meminfo
  before=$(counters); cards=$(cat /proc/uptime /proc/net/dev)
  sleep 1
  after=$(counters)
  at network; printf '%s\n' "$cards"; cat /proc/uptime /proc/net/dev
  at cpu; printf '%s\n' "$before" | head -n 1; printf '%s\n' "$after" | head -n 1
  at programs; top_of "$(programs "$before" "$after")"
  if command -v systemctl >/dev/null 2>&1; then
    at failed; limited systemctl list-units --state=failed --type=service --no-legend --no-pager
  fi
  at restart; restart_needed
  linux_specification
}
mac_cards() { echo "$(date +%s) 0"; netstat -ibn | awk '$3 ~ /^<Link/ && NF > 10 { print $1 ": " $7, 0, 0, 0, 0, 0, 0, 0, $10 }'; }
macos() {
  at system; echo "macOS $(sw_vers -productVersion)"
  at boot; sysctl -n kern.boottime; date +%s
  at cpus; sysctl -n hw.ncpu
  at load; sysctl -n vm.loadavg
  at pages; sysctl -n hw.memsize; vm_stat
  at swap; sysctl -n vm.swapusage
  at programs
  top_of "$(ps -Aceo pcpu=,rss=,comm= | awk -v cpus="$(sysctl -n hw.ncpu)" '
    { one = $0; sub(/^ *[^ ]+ +[^ ]+ +/, "", one); count[one]++; cpu[one] += $1 / cpus; memory[one] += $2 * 1024 }
    END { for (one in count) printf "%s\t%d\t%.1f\t%.0f\n", one, count[one], cpu[one], memory[one] }')"
  cards=$(mac_cards)
  at idle; top -l 2 -n 0 -s 1 | grep '^CPU usage' | tail -n 1
  at network; printf '%s\n' "$cards"; mac_cards
  mac_specification
}
containers() {
  at engine
  if ! command -v "$engine" >/dev/null 2>&1; then echo none; return; fi
  list=$(limited "$engine" ps -a --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}\t{{.Labels}}' 2>&1)
  if [ $? != 0 ]; then
    case "$list" in *"permission denied"*) echo denied ;; *) echo stopped ;; esac
    return
  fi
  echo "$engine"
  at containers; printf '%s\n' "$list"
  at stats; limited "$engine" stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'
}
main() {
  # A POSIX shell on Windows, as Git's, sees little of the machine: PowerShell is asked instead.
  case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) return ;; esac
  at begin
  at platform
  case "$(uname -s)" in
    Linux) echo linux; linux ;;
    Darwin) echo mac; macos ;;
    *) echo other; at system; uname -sr ;;
  esac
  if [ "$UPDATES" = 1 ]; then updates; fi
  at disks; limited df -Pk
  containers
  at end
}
main </dev/null 2>/dev/null
`;

export const overviewScript = (countUpdates: boolean): string =>
  `LC_ALL=C; export LC_ALL PATH\nUPDATES=${countUpdates ? 1 : 0}\n${FIND_ENGINE}\n${LIMITED}\n${WAITING}\n${SPECIFICATION}\n${SCRIPT}`;

/** What a machine with neither a POSIX shell nor PowerShell answers with. */
export const NOTHING: ServerOverview = {
  platform: null,
  system: null,
  uptime_s: null,
  cpus: null,
  cpu_percent: null,
  load: null,
  memory: null,
  swap: null,
  network: null,
  programs: [],
  disks: [],
  updates: null,
  updates_at: null,
  restart_needed: null,
  failed_services: [],
  engine: ContainerEngine.None,
  containers: [],
  specification: null,
};

const percent = (value: number): number => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

/** CPU use between two `cpu` lines of `/proc/stat`: user nice system idle iowait irq softirq steal. */
function cpuBetween([first, second]: string[]): number | null {
  if (!first || !second) return null;
  const read = (line: string) => line.trim().split(/\s+/).slice(1, 9).map(Number);
  const before = read(first);
  const spent = read(second).map((value, at) => value - (before[at] ?? 0));
  const total = spent.reduce((sum, value) => sum + value, 0);
  const idle = (spent[3] ?? 0) + (spent[4] ?? 0);
  return total > 0 ? percent((100 * (total - idle)) / total) : null;
}

/** `/proc/meminfo`, in kB. */
const kilobytes = (lines: string[]) =>
  new Map(lines.map((line) => [line.split(':')[0], Number.parseInt(line.split(':')[1] ?? '', 10)]));

/** A kernel too old for MemAvailable has it added up. */
function linuxMemory(lines: string[]): ServerOverview['memory'] {
  const kb = kilobytes(lines);
  const total = kb.get('MemTotal');
  if (!total) return null;
  const free =
    kb.get('MemAvailable') ?? ['MemFree', 'Buffers', 'Cached'].reduce((sum, key) => sum + (kb.get(key) ?? 0), 0);
  return { total: total * 1024, used: (total - free) * 1024 };
}

function linuxSwap(lines: string[]): ServerOverview['swap'] {
  const kb = kilobytes(lines);
  const total = kb.get('SwapTotal');
  return total ? { total: total * 1024, used: (total - (kb.get('SwapFree') ?? 0)) * 1024 } : null;
}

/** `total = 2048.00M  used = 1000.25M  free = …`. */
function macSwap(line: string | undefined): ServerOverview['swap'] {
  const megabytes = (name: string) => Number(new RegExp(`${name} = ([\\d.]+)M`).exec(line ?? '')?.[1] ?? 0) * 2 ** 20;
  const total = megabytes('total');
  return total > 0 ? { total, used: megabytes('used') } : null;
}

/** Cards that carry another one's traffic again, or none that leaves the machine. */
const INNER_CARD =
  /^(lo|veth|utun|awdl|llw|bridge|ap|anpi|docker|podman|br|virbr|bond|cni|flannel|cali|kube|vxlan|tun|tap|wg|tailscale|zt|dummy|ifb|sit|ip6)|\./;

/** `/proc/uptime` and `/proc/net/dev`, twice: bytes a second over the time between. */
function networkOf(lines: string[]): ServerOverview['network'] {
  const reads: { at: number; received: number; sent: number }[] = [];
  for (const line of lines) {
    const uptime = /^([\d.]+) [\d.]+$/.exec(line.trim());
    if (uptime) reads.push({ at: Number(uptime[1]), received: 0, sent: 0 });
    const [, card, rest] = /^\s*(\S+?):\s*(\d.*)$/.exec(line) ?? [];
    const read = reads.at(-1);
    if (!read || card === undefined || rest === undefined || INNER_CARD.test(card)) continue;
    const counts = rest.trim().split(/\s+/).map(Number);
    read.received += counts[0] ?? 0;
    read.sent += counts[8] ?? 0;
  }
  const [first, second] = reads;
  if (!first || !second || second.at <= first.at) return null;
  const rate = (from: number, to: number) => Math.max(0, Math.round((to - from) / (second.at - first.at)));
  return { received: rate(first.received, second.received), sent: rate(first.sent, second.sent) };
}

/** The top lists by CPU and by memory hold some programs twice. */
function programsOf(lines: string[]): ServerOverview['programs'] {
  const programs = new Map<string, ServerOverview['programs'][number]>();
  for (const line of lines) {
    const [name, processes, cpu, memory] = line.split('\t');
    if (!name || memory === undefined) continue;
    programs.set(name, { name, processes: Number(processes), cpu_percent: Number(cpu), memory: Number(memory) });
  }
  return [...programs.values()];
}

/** `hw.memsize`, then `vm_stat`: active, wired and compressed pages are what Activity Monitor calls used. */
function macMemory([size, ...lines]: string[]): ServerOverview['memory'] {
  const total = numberIn(size);
  const page = Number(/page size of (\d+)/.exec(lines[0] ?? '')?.[1]);
  if (total === null || !page) return null;
  const pages = (name: string) =>
    Number.parseInt(lines.find((line) => line.startsWith(name))?.split(':')[1] ?? '0', 10);
  return {
    total,
    used: (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page,
  };
}

/** `df -Pk`: real devices once each. macOS splits one disk into volumes that share its free space. */
function disksOf(lines: string[], platform: ServerPlatform): ServerOverview['disks'] {
  const mac = platform === ServerPlatform.Mac;
  const seen = new Set<string>();
  const disks: ServerOverview['disks'] = [];
  for (const line of lines.slice(1)) {
    const [, device = '', size, used, available, mount = ''] =
      /^(.+?)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+\d+%\s+(.+)$/.exec(line) ?? [];
    const wanted = mac
      ? mount === '/' || (mount.startsWith('/Volumes/') && device.startsWith('/dev/'))
      : mount === '/' || (device.startsWith('/dev/') && !device.startsWith('/dev/loop'));
    if (!(wanted || platform === ServerPlatform.Windows) || Number(size) === 0 || seen.has(device)) continue;
    seen.add(device);
    const total = Number(size) * 1024;
    disks.push({ mount, total, used: mac ? total - Number(available) * 1024 : Number(used) * 1024 });
  }
  return disks;
}

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  kib: 2 ** 10,
  mib: 2 ** 20,
  gib: 2 ** 30,
  tib: 2 ** 40,
};

/** The first size of `12.5MiB / 14GiB`, in bytes. */
function bytesIn(text: string | undefined): number | null {
  const [, value, unit = ''] = /^\s*([\d.]+)\s*([a-z]+)/i.exec(text ?? '') ?? [];
  const factor = UNITS[unit.toLowerCase()];
  return value === undefined || factor === undefined ? null : Math.round(Number(value) * factor);
}

/** The Connection type an image runs, when a Connection of that type can go through a Server. */
export function databaseOf(image: string): ConnectionType | null {
  const entry = CONNECTION_CATALOG.find((one) => one.local?.image.test(image.toLowerCase()));
  return entry && throughServer(entry.id) ? entry.id : null;
}

/** Among the labels, which Docker prints as `a=b,c=d` and Podman as `map[a:b c:d]`. */
const COMPOSE_PROJECT = /com\.docker\.compose\.project[=:]([^,\s\]]+)/;

function containersOf(lines: string[], stats: string[]): ServerContainer[] {
  const use = new Map(stats.map((line) => line.split('\t')).map(([name = '', cpu, memory]) => [name, { cpu, memory }]));
  return lines
    .flatMap((line) => {
      const [id, names, image, state, status, ports, labels] = line.split('\t').map((part) => part.trim());
      if (!id || !names || !image || !state) return [];
      // A linked container is listed under its links' names too, each with a slash.
      const name = names.split(',').find((one) => !one.includes('/')) ?? names;
      const running = state.toLowerCase() === 'running' ? use.get(name) : undefined;
      return [
        {
          id,
          name,
          image,
          state: state.toLowerCase(),
          status: status ?? '',
          ports: ports ?? '',
          cpu_percent: numberIn(running?.cpu),
          memory: bytesIn(running?.memory),
          database: databaseOf(image),
          project: COMPOSE_PROJECT.exec(labels ?? '')?.[1] ?? null,
        },
      ];
    })
    .sort(
      (a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.name.localeCompare(b.name, 'en'),
    );
}

/**
 * What the script printed, as an overview. Its count of updates is null when it was not asked for; the answer is null
 * when the machine's shell did not run the script.
 */
export function readOverview(stdout: string): ServerOverview | null {
  const parts = sections(stdout);
  if (!parts.has('begin')) return null;
  const lines = (name: string): string[] => parts.get(name) ?? [];
  const first = (name: string): string | undefined => lines(name)[0]?.trim();
  const platform = Object.values(ServerPlatform).find((one) => one === first('platform')) ?? ServerPlatform.Other;
  const mac = platform === ServerPlatform.Mac;
  const booted = Number(/\bsec = (\d+)/.exec(first('boot') ?? '')?.[1]);
  const load = (first('load') ?? '').match(/[\d.]+/g)?.map(Number) ?? [];
  const idle = numberIn(/([\d.]+)% idle/.exec(first('idle') ?? '')?.[1]);
  const engine = Object.values(ContainerEngine).find((one) => one === first('engine')) ?? ContainerEngine.None;
  return {
    platform,
    system: first('system') ?? 'Unix',
    uptime_s: Math.round(booted ? Number(lines('boot')[1]) - booted : (numberIn(first('uptime')) ?? 0)) || null,
    cpus: numberIn(first('cpus')),
    cpu_percent: idle === null ? cpuBetween(lines('cpu')) : percent(100 - idle),
    load: load.length === 3 ? load : null,
    memory: mac ? macMemory(lines('pages')) : linuxMemory(lines('memory')),
    swap: mac ? macSwap(first('swap')) : linuxSwap(lines('memory')),
    network: networkOf(lines('network')),
    programs: programsOf(lines('programs')),
    disks: disksOf(lines('disks'), platform),
    updates: updatesIn(parts)?.length ?? null,
    updates_at: null,
    restart_needed: restartIn(first('restart')),
    // Without --plain, which an old `systemctl` does not know, a failed one has a dot before it.
    failed_services: lines('failed').flatMap((line) => /([^\s●*]+)\.service\b/.exec(line)?.[1] ?? []),
    engine,
    containers: containersOf(lines('containers'), lines('stats')),
    specification: readSpecification(parts, mac),
  };
}
