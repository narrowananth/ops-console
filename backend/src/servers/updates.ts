import {
  type ServerUpdate,
  type ServerUpdateRun,
  type ServerUpdates,
  UpdateAction,
  UpdateKind,
} from '@ops-console/shared';
import { shellWord } from './administrator';
import { LIMITED } from './remote-commands';
import { numberIn, sections } from './script-output';
import { runOf } from './update-run';

/** Where the job that refreshes or installs keeps its state and log. Only root writes there, and everyone may read. */
const FOLDER = '/var/log/ops-console';
/** What a refresh reads of pacman's sources. In pacman's own place, the next single install would mix old and new. */
const PACMAN = `${FOLDER}/pacman`;

/**
 * The shell functions that list what waits, for the overview's script and the updates' own. None takes root, and none
 * makes the package manager read its sources again. `waiting` ends with an error when the list could not be read.
 */
export const WAITING = String.raw`manager() {
  if [ "$(uname -s)" = Darwin ]; then echo softwareupdate; return; fi
  for one in apt-get dnf yum zypper pacman apk; do
    if command -v "$one" >/dev/null 2>&1; then echo "$one"; return; fi
  done
}
# Each one's label, name and version. A new release of macOS is left out, as a new release of Linux is.
mac_updates() {
  awk -v release="$(sw_vers -productVersion | cut -d . -f 1)" '
    sub(/^\* Label: /, "") { label = $0; next }
    sub(/^[ \t]*Title: /, "") {
      at = index($0, ", Version: "); name = substr($0, 1, at - 1); version = substr($0, at + 11); sub(/,.*/, "", version)
      if (name !~ /^macOS / || int(version) == int(release)) printf "%s\t%s\t%s\n", label, name, version
    }'
}
ends() { [ "$3" = "$1" ] || [ "$3" = "$2" ]; }
# From what root last read of the sources, which a user's own copy can lag behind by days.
dnf_updates() {
  cache=/var/cache/dnf
  if [ -d /var/cache/libdnf5 ]; then cache=/var/cache/libdnf5; fi
  limited dnf -q -C --setopt=cachedir="$cache" check-update
}
waiting() {
  case "$1" in
    # As the install does it: with the new packages an update brings, which a new kernel is.
    apt-get) list=$(limited apt-get -s -o Debug::NoLocking=true --with-new-pkgs upgrade) ;;
    dnf) list=$(dnf_updates); ends 0 100 $? || { list=$(limited dnf -q check-update); ends 0 100 $?; } ;;
    yum) list=$(limited yum -q check-update); ends 0 100 $? ;;
    zypper) list=$(limited zypper --non-interactive --no-refresh -q list-updates) ;;
    pacman)
      if command -v checkupdates >/dev/null 2>&1; then list=$(limited checkupdates); ends 0 2 $?
      elif [ -d ${PACMAN}/sync ]; then list=$(limited pacman -Qu --dbpath ${PACMAN}); ends 0 1 $?
      else list=$(limited pacman -Qu); ends 0 1 $?; fi ;;
    apk) list=$(limited apk version -l '<') ;;
    softwareupdate) list=$(limited softwareupdate -l 2>/dev/null) && list=$(printf '%s\n' "$list" | mac_updates) ;;
    *) false ;;
  esac && printf '%s\n' "$list"
}
# Debian's own mark; where there is none, whether the newest kernel that is installed is the one that runs.
restart_needed() {
  running=$(uname -r); kernel=$(echo "$running" | sed 's/-default$//')
  if [ -d /var/lib/dpkg ]; then if [ -e /var/run/reboot-required ]; then echo yes; else echo no; fi
  elif command -v rpm >/dev/null 2>&1; then
    case "$running" in *uek*) names='kernel-uek-core kernel-uek' ;; *) names='kernel-core kernel-default kernel' ;; esac
    newest=$(for one in $names; do rpm -q --last "$one"; done | grep -m 1 '^kernel-')
    case "$newest" in kernel-*-"$kernel"* | kernel-"$kernel"*) echo no ;; kernel-*) echo yes ;; esac
  elif [ -d /lib/modules ] && [ -n "$(ls /lib/modules)" ]; then
    if [ -d "/lib/modules/$running" ]; then echo no; else echo yes; fi
  fi
}`;

/** The job's own name among the processes, which tells it from another process that has its number later. */
const JOB_NAME = 'ops-console-updates';
const LOG_BYTES = 60_000;

const JOB_RUNS = String.raw`job_runs() {
  pid=$(sed -n 's/^pid=//p' ${FOLDER}/updates.state | tail -n 1)
  [ -n "$pid" ] || return 1
  # A /proc that hides the processes of others: one that may not be signalled is there.
  if [ -d /proc/self ] && [ ! -d "/proc/$pid" ]; then
    case "$(kill -0 "$pid" 2>&1)" in *ermitted*) return 0 ;; *) return 1 ;; esac
  fi
  if [ -d /proc/self ]; then line=$(tr '\0' ' ' < "/proc/$pid/cmdline"); else line=$(ps -o command= -p "$pid"); fi
  case "$line" in *${JOB_NAME}*) return 0 ;; *) return 1 ;; esac
}`;

const READ = String.raw`at() { echo "@@$1"; }
main() {
  at begin
  if [ "$LIST" = 1 ]; then
    manager=$(manager)
    at manager; echo "$manager"
    list=$(waiting "$manager") && { at waiting; printf '%s\n' "$list"; }
    case "$manager" in
      dnf | yum) at installed; rpm -qa --qf '%{INSTALLTIME} %{NAME}.%{ARCH} %{VERSION}-%{RELEASE}\n' | sort -n | cut -d ' ' -f 2- ;;
      softwareupdate) if command -v brew >/dev/null 2>&1; then at brew; limited brew outdated --verbose; fi ;;
    esac
    at restart; restart_needed
  fi
  if [ -r ${FOLDER}/updates.state ]; then
    at run; cat ${FOLDER}/updates.state
    if job_runs; then echo running=yes; fi
  fi
  at end
  # Last, since a line of it may look like the start of a part.
  tail -c ${LOG_BYTES} ${FOLDER}/updates.log
  return 0
}
main </dev/null 2>/dev/null
`;

/** Lists the updates that wait, when `list` is set, and reads the last run. */
export const updatesScript = (list: boolean): string =>
  `LC_ALL=C; LIMIT=90; HOMEBREW_NO_AUTO_UPDATE=1; PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/sbin:/sbin"; export LC_ALL HOMEBREW_NO_AUTO_UPDATE PATH
LIST=${list ? 1 : 0}\n${LIMITED}\n${WAITING}\n${JOB_RUNS}\n${READ}`;

/**
 * What runs as root, on its own, so a line that drops or a console that stops does not cut an install in two. A config
 * file the operator changed is kept. On macOS the password is on stdin: an Apple silicon Mac asks for it again.
 */
const JOB = String.raw`action=$1
refresh() {
  case "$manager" in
    apt-get) apt-get update ;;
    dnf | yum) "$manager" -y makecache ;;
    zypper) zypper --non-interactive refresh ;;
    pacman)
      mkdir -p ${PACMAN} && ln -sfn /var/lib/pacman/local ${PACMAN}/local &&
        pacman -Sy --dbpath ${PACMAN} --logfile /dev/null ;;
    apk) apk update ;;
    softwareupdate) softwareupdate -l; brew_as_owner update ;;
  esac
}
install() {
  case "$manager" in
    apt-get)
      apt-get update && apt-get -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef \
        -o Dpkg::Options::=--force-confold --with-new-pkgs upgrade ;;
    dnf) dnf -y --refresh upgrade ;;
    yum) yum -y update ;;
    zypper) zypper --non-interactive refresh && zypper_update ;;
    pacman) pacman -Syu --noconfirm ;;
    apk) apk update && apk upgrade ;;
    softwareupdate)
      list=$(waiting softwareupdate) || return 1
      IFS='
'
      set -- $(printf '%s\n' "$list" | cut -f 1)
      unset IFS
      if [ $# = 0 ]; then code=0
      elif [ -n "$password" ] && [ -n "$SUDO_USER" ]; then
        printf '%s\n' "$password" | softwareupdate --install --agree-to-license --user "$SUDO_USER" --stdinpass "$@"; code=$?
      else softwareupdate --install --agree-to-license "$@"; code=$?; fi
      brew_as_owner update && brew_as_owner upgrade && return "$code" ;;
  esac
}
# 102 says that a restart is needed, 103 that zypper updated itself and has more to do.
zypper_update() {
  if grep -q tumbleweed /etc/os-release; then how=dup; else how=update; fi
  zypper --non-interactive "$how"; code=$?
  if [ "$code" = 103 ]; then zypper --non-interactive "$how"; code=$?; fi
  [ "$code" = 102 ] || return "$code"
}
# Homebrew refuses to run as root.
brew_as_owner() {
  brew=$(command -v brew) || return 0
  sudo -H -u "$(stat -f %Su "$brew")" "$brew" "$@"
}
manager=$(manager)
IFS= read -r password
if [ -z "$manager" ]; then echo 'The console knows no package manager on this machine.'; code=1
else "$action" </dev/null; code=$?; fi
printf 'code=%s\nended=%s\n' "$code" "$(date +%s)" >> ${FOLDER}/updates.state`;

const START = String.raw`main() {
  umask 022
  mkdir -p ${FOLDER} || exit 1
  if job_runs 2>/dev/null; then exit 0; fi
  printf 'action=%s\nstarted=%s\n' "$action" "$(date +%s)" > ${FOLDER}/updates.state || exit 1
  if [ -r "$1" ]; then password=$(cat "$1"); fi
  printf '%s\n' "$password" | nohup sh -c "$job" ${JOB_NAME} "$action" > ${FOLDER}/updates.log 2>&1 &
  echo "pid=$!" >> ${FOLDER}/updates.state
}
main "$1"
`;

/** Starts a refresh or an install, as root, and leaves it running; one that runs already is left as it is. */
export const startScript = (action: UpdateAction): string => {
  const path = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/sbin:/sbin"; export PATH';
  const job = `LC_ALL=C; DEBIAN_FRONTEND=noninteractive; export LC_ALL DEBIAN_FRONTEND\nLIMIT=300\n${LIMITED}\n${WAITING}\n${JOB}`;
  return `${path}\naction=${action}\njob=${shellWord(job)}\n${JOB_RUNS}\n${START}`;
};

const NAMES: Record<string, string> = { 'apt-get': 'apt', softwareupdate: 'macOS Software Update' };

/** The package that is the kernel itself. Its headers and firmware take no restart. */
const KERNEL =
  /^(kernel|kernel-(core|modules|modules-core|default|64k-core|rt-core|uek.*)|linux|linux-(image|modules|generic|virtual|lts|virt|zen|hardened|aws|azure|gcp|oracle|raspi|amd64|arm64).*)$/;

const packaged = (name: string, current: string | null, version: string | null): ServerUpdate => ({
  name,
  current,
  version,
  kind: KERNEL.test(name) ? UpdateKind.Kernel : UpdateKind.Package,
});

const withoutArch = (name: string): string => name.replace(/\.[^.]+$/, '');

/** One package manager's list; a line that is not an update is passed over. */
export function packagesIn(manager: string, lines: string[], installed: string[] = []): ServerUpdate[] {
  const each = (pattern: RegExp, read: (found: string[]) => ServerUpdate) =>
    lines.flatMap((line) => {
      const found = pattern.exec(line.trim());
      return found ? [read(found)] : [];
    });
  switch (manager) {
    // Inst openssl [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates [amd64])
    case 'apt-get':
      return each(/^Inst (\S+) (?:\[([^\]]+)\] )?\((\S+)/, ([, name = '', old, version = '']) =>
        packaged(name, old ?? null, version),
      );
    case 'dnf':
    case 'yum': {
      // Of several kernels, the one installed last is the last line.
      const have = new Map(installed.map((line) => line.trim().split(' ') as [string, string]));
      // yum puts what follows a long name on a line of its own.
      const whole = lines
        .join('\n')
        .replace(/^(\S+\.\S+)\n\s+(?=\S)/gm, '$1 ')
        .split('\n');
      const end = whole.findIndex((line) => /^Obsoleting/i.test(line));
      const found = (end === -1 ? whole : whole.slice(0, end)).flatMap((line) => {
        const [, name = '', version = ''] = /^([^\s.]\S*\.[^\s.]+)\s+(\S+)\s+\S+/.exec(line) ?? [];
        // A version starts with its epoch when that is not 0.
        return name ? [packaged(withoutArch(name), have.get(name) ?? null, version.replace(/^\d+:/, ''))] : [];
      });
      // A library can be there for two architectures.
      return [...new Map(found.map((update) => [`${update.name} ${update.version}`, update])).values()];
    }
    // v | repo-oss | curl | 8.6.0-1.1 | 8.7.1-1.1 | x86_64
    case 'zypper':
      return each(/^v\s*\|[^|]*\|\s*(\S+)\s*\|\s*(\S+)\s*\|\s*(\S+)\s*\|/, ([, name = '', old = '', version = '']) =>
        packaged(name, old, version),
      );
    case 'pacman':
      return each(/^(\S+) (\S+) -> (\S+)/, ([, name = '', old = '', version = '']) => packaged(name, old, version));
    // musl-1.2.5-r0 < 1.2.5-r1
    case 'apk':
      return each(/^(\S+?)-(\d\S*-r\d+)\s+<\s+(\S+)/, ([, name = '', old = '', version = '']) =>
        packaged(name, old, version),
      );
    // What `mac_updates` prints.
    case 'softwareupdate':
      return lines.flatMap((line) => {
        const [, name, version] = line.split('\t');
        return name ? [{ name, current: null, version: version || null, kind: UpdateKind.System }] : [];
      });
    // wget (1.24.5) < 1.25.0
    case 'brew':
      return each(/^(\S+) \(([^)]+)\) (?:<|!=) (\S+)/, ([, name = '', old = '', version = '']) => ({
        ...packaged(name, old, version),
        kind: UpdateKind.Package,
      }));
    // Each line is a title, such as `2026-12 Cumulative Update for Windows Server 2025 (KB5072033)`.
    case 'Windows Update':
      return lines.map((name) => ({ name: name.trim(), current: null, version: null, kind: UpdateKind.System }));
    default:
      return [];
  }
}

/** The kernel and the system first, then by name. */
const RANK = { [UpdateKind.Kernel]: 0, [UpdateKind.System]: 0, [UpdateKind.Package]: 1 };
const inOrder = (updates: ServerUpdate[]): ServerUpdate[] =>
  [...updates].sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.name.localeCompare(b.name, 'en'));

export const restartIn = (line: string | undefined): boolean | null => {
  const said = line?.trim();
  return said === 'yes' ? true : said === 'no' ? false : null;
};

/** The updates among what a script printed; null when the package manager could not list them. */
export function updatesIn(parts: Map<string, string[]>): ServerUpdate[] | null {
  const manager = parts.get('manager')?.[0]?.trim();
  const waiting = parts.get('waiting');
  const recommended = parts.get('recommended');
  if (manager === undefined || (waiting ?? recommended) === undefined) return null;
  return inOrder([
    ...packagesIn(manager, waiting ?? [], parts.get('installed')),
    ...recommendedIn(recommended ?? []),
    ...packagesIn('brew', parts.get('brew') ?? []),
  ]);
}

/** macOS's own note of its last look: a property list with a block in braces for each. */
const recommendedIn = (lines: string[]): ServerUpdate[] =>
  lines
    .join('\n')
    .split('{')
    .flatMap((block) => {
      const field = (name: string) => new RegExp(`\\b${name}"? = "?(.+?)"?;`).exec(block)?.[1];
      const name = field('Display Name');
      if (name === undefined || field('Identifier')?.endsWith('_major')) return [];
      return [{ name, current: null, version: field('Display Version') ?? null, kind: UpdateKind.System }];
    });

/** What `updatesScript` printed. */
export function readUpdates(stdout: string): ServerUpdates {
  const [head = '', ...log] = stdout.split(/^@@end\r?\n/m);
  const parts = sections(head);
  const first = (name: string) => parts.get(name)?.[0]?.trim();
  const manager = first('manager') || null;
  return {
    manager: manager === null ? null : (NAMES[manager] ?? manager),
    packages: updatesIn(parts),
    restart_needed: restartIn(first('restart')),
    run: readRun(parts.get('run') ?? [], log.join('@@end\n')),
  };
}

function readRun(lines: string[], log: string): ServerUpdateRun | null {
  const facts = new Map(lines.map((line) => [line.split('=')[0], line.slice(line.indexOf('=') + 1).trim()]));
  return runOf({
    action: facts.get('action'),
    started: numberIn(facts.get('started')),
    ended: numberIn(facts.get('ended')),
    code: numberIn(facts.get('code')),
    running: facts.get('running') === 'yes',
    log,
  });
}
