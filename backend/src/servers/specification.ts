import { DriveKind, MachineKind, type ServerSpecification } from '@ops-console/shared';
import { numberIn } from './script-output';

/**
 * The shell functions that read what the machine is made of, for the overview's script. Nothing here takes root:
 * `sudo` that is refused writes an incident on the Server, and a check runs every 30 seconds.
 */
export const SPECIFICATION = String.raw`fact() { printf '%s=%s\n' "$1" "$2"; }
system_facts() { fact host "$1"; fact kernel "$(uname -sr)"; fact architecture "$(uname -m)"; }
linux_specification() {
  at machine
  system_facts "$(uname -n)"
  for one in sys_vendor product_name board_vendor board_name chassis_type bios_vendor bios_version bios_date; do
    fact "$one" "$(cat "/sys/class/dmi/id/$one")"
  done
  fact device_tree "$(tr -d '\0' </proc/device-tree/model)"
  virtual=$(systemd-detect-virt)
  if [ -z "$virtual" ] && grep -q '^flags.* hypervisor' /proc/cpuinfo; then virtual=yes; fi
  fact virtual "$virtual"
  at processor; if command -v lscpu >/dev/null 2>&1; then lscpu; else grep '^model name' /proc/cpuinfo; fi
  at modules; limited udevadm info -q property -p /sys/class/dmi/id | grep '^MEMORY_'
  at pci; limited lspci -Dmm
  at heat
  for one in /sys/class/hwmon/hwmon*; do
    case "$(cat "$one/name")" in
      coretemp | zenpower | cpu_thermal) heat_of "$one" ;;
      # Its high mark is the driver's own 70 degrees, for every AMD processor.
      k10temp) echo "$(cat "$one/temp1_input") - $(cat "$one/temp1_crit" || echo -)" ;;
    esac
  done
  at drives
  for one in /sys/block/*; do
    if [ ! -e "$one/device" ]; then continue; fi
    case "$(basename "$one")" in sr* | fd* | mmcblk*boot* | nvme*c*n*) continue ;; esac
    for sensor in "$one"/device/hwmon* "$one"/device/hwmon/hwmon*; do [ -r "$sensor/temp1_input" ] && break; done
    printf '%s\t%s\t%s\t%s\t%s\n' "$(basename "$one")" "$(cat "$one/size")" "$(cat "$one/queue/rotational")" \
      "$(cat "$one/device/model" || cat "$one/device/name")" "$(heat_of "$sensor")"
  done
  at cards
  for one in /sys/class/net/*; do
    if [ ! -e "$one/device" ]; then continue; fi
    card=$(basename "$one"); if [ -d "$one/wireless" ]; then wireless=yes; else wireless=no; fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$card" "$(cat "$one/operstate")" "$wireless" "$(cat "$one/speed")" \
      "$(ip -o -4 addr show dev "$card" | awk '{ print $4; exit }')" "$(basename "$(readlink -f "$one/device")")"
  done
}
# In thousandths of a degree: now, where its maker calls it high, and where it is critical.
heat_of() { echo "$(cat "$1/temp1_input") $(cat "$1/temp1_max" || echo -) $(cat "$1/temp1_crit" || echo -)"; }
mac_specification() {
  at machine
  system_facts "$(scutil --get LocalHostName || uname -n)"
  fact sys_vendor Apple
  name=$(ioreg -rc IOPlatformDevice -k product-name -d 1 | sed -n 's/.*"product-name" = <"\(.*\)">.*/\1/p' | head -n 1)
  fact product_name "$(if [ -n "$name" ]; then echo "$name"; else sysctl -n hw.model; fi)"
  if [ "$(sysctl -n kern.hv_vmm_present)" = 1 ]; then fact virtual yes; fi
  at processor
  echo "Model name: $(sysctl -n machdep.cpu.brand_string)"
  echo "Socket(s): $(sysctl -n hw.packages)"
  echo "Core(s) per socket: $(($(sysctl -n hw.physicalcpu) / $(sysctl -n hw.packages)))"
  at drives
  for one in $(diskutil list physical | sed -n 's,^/dev/\(disk[0-9]*\).*,\1,p'); do
    limited diskutil info "$one" | awk -v name="$one" -F ': +' '
      /Device \/ Media Name/ { model = $2 } /Solid State/ { spins = $2 == "No" }
      /Disk Size/ { split($2, size, /[()]/); bytes = size[2] + 0 }
      END { printf "%s\t%.0f\t%d\t%s\t\n", name, bytes / 512, spins, model }'
  done
  at cards
  networksetup -listallhardwareports | awk -F ': ' '/^Hardware Port/ { port = $2 } /^Device/ { print $2 "\t" port }' |
    while IFS="$(printf '\t')" read -r card port; do
      address=$(ifconfig "$card" | awk '$1 == "inet" { print $2; exit }')
      case "$port" in Wi-Fi) wireless=yes ;; *) wireless=no ;; esac
      if [ -n "$address" ]; then printf '%s\tup\t%s\t\t%s\t\n' "$card" "$wireless" "$address"; fi
    done
}`;

/** What makers leave in a field they did not fill in. */
const UNFILLED =
  /^(n\/?a|none|unknown|default string|not (specified|applicable|available)|to be filled.*|o\.?e\.?m\.?|system (manufacturer|product name)|.*\bO\.E\.M\.)$/i;

const said = (text: string | undefined): string | null => {
  const value = text?.trim().replace(/\s+/g, ' ') ?? '';
  return value === '' || value === '-' || UNFILLED.test(value) ? null : value;
};

/** `name=value` or `name: value`; the first of a name counts. */
function facts(lines: string[], mark: string): (name: string) => string | null {
  const found = new Map<string, string>();
  for (const line of lines) {
    const at = line.indexOf(mark);
    const name = line.slice(0, at).trim();
    if (at > 0 && !found.has(name)) found.set(name, line.slice(at + 1));
  }
  return (name) => said(found.get(name));
}

const joined = (parts: (string | null)[]): string | null => parts.filter((part) => part !== null).join(' ') || null;

/** The DMI chassis types. */
const LAPTOPS = [8, 9, 10, 11, 14, 30, 31, 32];
const DESKTOPS = [3, 4, 5, 6, 7, 13, 15, 16, 24, 35, 36];
const RACKS = [17, 23, 25, 28, 29];
/** What `systemd-detect-virt` calls the containers it knows. */
const CONTAINERS = ['docker', 'podman', 'lxc', 'lxc-libvirt', 'openvz', 'systemd-nspawn', 'wsl', 'container-other'];

function kindOf(fact: (name: string) => string | null, model: string | null, mac: boolean): MachineKind | null {
  const virtual = fact('virtual');
  if (virtual !== null) return CONTAINERS.includes(virtual) ? MachineKind.Container : MachineKind.Virtual;
  if (mac) return model?.includes('Book') ? MachineKind.Laptop : MachineKind.Desktop;
  if (fact('device_tree') !== null) return MachineKind.Board;
  const chassis = numberIn(fact('chassis_type') ?? '');
  if (chassis === null) return null;
  if (LAPTOPS.includes(chassis)) return MachineKind.Laptop;
  if (DESKTOPS.includes(chassis)) return MachineKind.Desktop;
  return RACKS.includes(chassis) ? MachineKind.Server : null;
}

function modelOf(fact: (name: string) => string | null): string | null {
  const named = (vendor: string | null, product: string | null) =>
    vendor !== null && product?.toLowerCase().startsWith(vendor.toLowerCase()) ? product : joined([vendor, product]);
  if (fact('device_tree') !== null) return fact('device_tree');
  if (fact('product_name') !== null) return named(fact('sys_vendor'), fact('product_name'));
  return named(fact('board_vendor') ?? fact('sys_vendor'), fact('board_name'));
}

/** Of one kind of core, as `lscpu` lists them: by socket, or by cluster on a board. */
function coresOf(lines: string[]): number | null {
  const fact = facts(lines, ':');
  const times = (groups: string, each: string) => {
    const [count, size] = [numberIn(fact(groups) ?? ''), numberIn(fact(each) ?? '')];
    return count === null || size === null ? null : count * size;
  };
  return times('Socket(s)', 'Core(s) per socket') ?? times('Cluster(s)', 'Core(s) per cluster');
}

function processorOf(lines: string[], mac: boolean): ServerSpecification['processor'] {
  const fact = facts(lines, ':');
  const number = (name: string) => numberIn(fact(name) ?? '');
  // A processor with fast and slow cores has a block for each, which starts with its name.
  const starts = lines.flatMap((line, at) => (/^\s*Model name:/.test(line) ? [at] : []));
  const blocks = starts.length > 1 ? starts.map((from, at) => lines.slice(from, starts[at + 1])) : [lines];
  const models = blocks.map((block) => facts(block, ':')('Model name') ?? facts(block, ':')('model name'));
  const cores = blocks.map(coresOf).filter((one) => one !== null);
  const model = [...new Set(models.filter((one) => one !== null))].join(' and ') || null;
  if (model === null && cores.length === 0) return null;
  return {
    model: model?.replace(/\((R|TM)\)| CPU\b| @.*| \d+-Core Processor/gi, '') ?? null,
    sockets: number('Socket(s)'),
    cores: cores.length > 0 ? cores.reduce((sum, one) => sum + one, 0) : null,
    max_mhz: mac ? null : number('CPU max MHz'),
  };
}

/** Thousandths of a degree; a limit no machine has is a sensor without one. */
function heatOf(text: string | undefined): ServerSpecification['heat'] {
  const [now, high, critical] = (text ?? '').split(' ').map((part) => numberIn(part));
  if (now === null || now === undefined || now <= 0) return null;
  const limit = [high, critical].find((one) => one && one > 0 && one <= 125_000);
  return { celsius: Math.round(now / 1000), high: limit ? Math.round(limit / 1000) : null };
}

/** The firmware's memory table, which udev reads at start-up from systemd 248 on. */
function modulesOf(lines: string[]): Pick<ServerSpecification, 'memory_slots' | 'memory_modules'> {
  const fact = facts(lines, '=');
  // Counted over all arrays: a machine with one a socket names the size of the last alone.
  const slots = new Set(lines.flatMap((line) => /^MEMORY_DEVICE_(\d+)_/.exec(line)?.[1] ?? []));
  const modules = [...slots]
    .map((at) => {
      const value = (name: string) => fact(`MEMORY_DEVICE_${at}_${name}`);
      const size = numberIn(value('SIZE') ?? '');
      const type = value('TYPE');
      return size
        ? {
            size,
            type: type !== null && /ddr/i.test(type) ? type : null,
            speed: numberIn(value('CONFIGURED_SPEED_MTS') ?? value('SPEED_MTS') ?? ''),
          }
        : null;
    })
    .filter((one) => one !== null);
  return { memory_slots: modules.length > 0 ? slots.size : null, memory_modules: modules };
}

type Device = { slot: string; type: string; name: string };

/** `lspci -Dmm`: the slot, then the class, the maker and the device in quotes. The name in brackets is the one sold. */
function devicesOf(lines: string[]): Device[] {
  return lines.flatMap((line) => {
    const [, slot, type, maker, device] = /^(\S+) "([^"]*)" "([^"]*)" "([^"]*)"/.exec(line) ?? [];
    if (!slot || !type || maker === undefined || device === undefined) return [];
    const brand = maker.replace(
      /\s*\[.*\]| Corporation|,? (Co\.|Inc\.|Ltd\.|Semiconductor|Technologies|Limited).*$/g,
      '',
    );
    return [{ slot, type, name: `${brand} ${/\[(.+)\]$/.exec(device)?.[1] ?? device}` }];
  });
}

function driveKind(name: string, spins: boolean, virtual: boolean): DriveKind {
  if (name.startsWith('nvme')) return DriveKind.Nvme;
  if (name.startsWith('mmcblk')) return DriveKind.Card;
  // A virtual machine's drive says it spins whatever is under it.
  if (virtual || /^(vd|xvd)/.test(name)) return DriveKind.Virtual;
  return spins ? DriveKind.Hdd : DriveKind.Ssd;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { numeric: true });

/** What the overview's script said the machine is. */
export function readSpecification(parts: Map<string, string[]>, mac: boolean): ServerSpecification {
  const lines = (name: string): string[] => parts.get(name) ?? [];
  const fact = facts(lines('machine'), '=');
  const model = modelOf(fact);
  const kind = kindOf(fact, model, mac);
  const memory = modulesOf(lines('modules'));
  const devices = devicesOf(lines('pci'));
  const heats = lines('heat')
    .map(heatOf)
    .filter((one) => one !== null);
  return {
    host: fact('host'),
    kernel: fact('kernel'),
    architecture: fact('architecture'),
    model,
    kind,
    firmware: joined([fact('bios_vendor'), fact('bios_version'), fact('bios_date') && `(${fact('bios_date')})`]),
    processor: processorOf(lines('processor'), mac),
    // One a socket: the hottest counts.
    heat: heats.sort((a, b) => b.celsius - a.celsius)[0] ?? null,
    ...memory,
    // A virtual machine is given slots nobody can fill.
    memory_slots: kind === MachineKind.Virtual || kind === MachineKind.Container ? null : memory.memory_slots,
    graphics: devices.filter(({ type }) => /^(VGA|3D|Display)/.test(type)).map(({ name }) => name),
    drives: lines('drives')
      .flatMap((line) => {
        const [name, sectors, spins, sold, heat] = line.split('\t');
        const size = Number(sectors) * 512;
        // A card reader with no card in it is a drive of no size.
        if (!name || !(size > 0)) return [];
        const virtual = kind === MachineKind.Virtual;
        return [{ name, size, model: said(sold), kind: driveKind(name, spins === '1', virtual), heat: heatOf(heat) }];
      })
      .sort(byName),
    cards: lines('cards')
      .flatMap((line) => {
        const [name, state, wireless, speed, address, slot] = line.split('\t');
        if (!name) return [];
        const mbps = numberIn(speed);
        return [
          {
            name,
            model: devices.find((one) => one.slot === slot)?.name ?? null,
            wireless: wireless === 'yes',
            // Some virtual cards never say whether they are up.
            up: state === 'up' || (state === 'unknown' && !!address),
            speed_mbps: mbps !== null && mbps > 0 ? mbps : null,
            address: address?.split('/')[0] || null,
          },
        ];
      })
      .sort(byName),
  };
}
