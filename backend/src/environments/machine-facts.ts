import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { promisify } from 'node:util';
import { MachineKind } from '@ops-console/shared';

const run = promisify(execFile);

/** What the host says about itself, read once in a while: the inputs to the Environment label and Machine kind. */
export type MachineFacts = {
  platform: NodeJS.Platform;
  /** The name the OS shows the user: macOS's ComputerName, Linux's pretty hostname, Windows' computer name. */
  computerName: string | null;
  hostname: string;
  /** Linux `/proc/version`, which names Microsoft under WSL. */
  procVersion: string | null;
  /** A container's marker file is there (`/.dockerenv`, `/run/.containerenv`). */
  container: boolean;
  /** DMI vendor and product, or macOS's `hw.model`, or Windows' model. */
  vendor: string | null;
  product: string | null;
  /** SMBIOS chassis type number on Linux; Windows' PCSystemType mapped the same way (laptop 9, server 17). */
  chassis: number | null;
  battery: boolean;
  /** A hypervisor runs this OS (macOS `kern.hv_vmm_present`). */
  hypervisor: boolean;
  /** Linux with no graphical session, as on a server. */
  headless: boolean;
};

const CLOUD =
  /amazon ec2|google|digitalocean|hetzner|alibaba|openstack|scaleway|linode|akamai|oracle cloud|vultr|upcloud/i;
const VIRTUAL = /qemu|kvm|vmware|virtualbox|innotek|parallels|xen|bochs|bhyve|virtual machine|hyper-v|utm/i;
const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 14, 30, 31, 32]);
const SERVER_CHASSIS = new Set([17, 23, 25, 28, 29]);

/** The Machine kind the facts point to, most specific first: WSL, a container, the cloud, a VM, then the hardware. */
export function machineKindOf(facts: MachineFacts): MachineKind {
  if (facts.procVersion !== null && /microsoft/i.test(facts.procVersion)) return MachineKind.Wsl;
  if (facts.container) return MachineKind.Container;
  const box = `${facts.vendor ?? ''} ${facts.product ?? ''}`;
  if (CLOUD.test(box)) return MachineKind.Cloud;
  if (facts.hypervisor || VIRTUAL.test(box)) return MachineKind.VirtualMachine;
  if (facts.battery || (facts.chassis !== null && LAPTOP_CHASSIS.has(facts.chassis))) return MachineKind.Laptop;
  if (/macbook/i.test(box)) return MachineKind.Laptop;
  if (facts.chassis !== null && SERVER_CHASSIS.has(facts.chassis)) return MachineKind.Server;
  if (facts.platform === 'linux' && facts.headless) return MachineKind.Server;
  return MachineKind.Desktop;
}

/** The Environment label the machine gives itself: its computer name, else its host name without `.local`. */
export function detectedLabelOf(facts: MachineFacts): string {
  const name = facts.computerName?.trim();
  if (name) return name;
  return facts.hostname.replace(/\.local$/, '') || 'This machine';
}

const text = (file: string) =>
  readFile(file, 'utf8').then(
    (value) => value.trim(),
    () => null,
  );
const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );
const out = (file: string, args: string[]) =>
  run(file, args, { timeout: 5000, windowsHide: true }).then(
    ({ stdout }) => stdout.trim() || null,
    () => null,
  );

/** Reads the facts on this host. Each read that fails leaves its fact empty. */
export async function readMachineFacts(platform: NodeJS.Platform = process.platform): Promise<MachineFacts> {
  const base: MachineFacts = {
    platform,
    computerName: null,
    hostname: hostname(),
    procVersion: null,
    container: false,
    vendor: null,
    product: null,
    chassis: null,
    battery: false,
    hypervisor: false,
    headless: false,
  };
  if (platform === 'darwin') {
    const [computerName, model, hv, battery] = await Promise.all([
      out('scutil', ['--get', 'ComputerName']),
      out('sysctl', ['-n', 'hw.model']),
      out('sysctl', ['-n', 'kern.hv_vmm_present']),
      out('pmset', ['-g', 'batt']),
    ]);
    return {
      ...base,
      computerName,
      product: model,
      hypervisor: hv === '1',
      battery: battery !== null && /InternalBattery/.test(battery),
    };
  }
  if (platform === 'win32') {
    const system = await out('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$s = Get-CimInstance Win32_ComputerSystem; "$($s.Manufacturer)|$($s.Model)|$($s.PCSystemType)"',
    ]);
    const [vendor, product, kind] = (system ?? '||').split('|');
    const pcType = Number(kind);
    return {
      ...base,
      computerName: process.env.COMPUTERNAME ?? null,
      vendor: vendor || null,
      product: product || null,
      chassis: pcType === 2 ? 9 : pcType === 4 || pcType === 5 || pcType === 7 ? 17 : null,
    };
  }
  const supplies = await readdir('/sys/class/power_supply').catch(() => [] as string[]);
  const [pretty, procVersion, docker, podman, vendor, product, chassis] = await Promise.all([
    out('hostnamectl', ['--pretty']),
    text('/proc/version'),
    exists('/.dockerenv'),
    exists('/run/.containerenv'),
    text('/sys/class/dmi/id/sys_vendor'),
    text('/sys/class/dmi/id/product_name'),
    text('/sys/class/dmi/id/chassis_type'),
  ]);
  return {
    ...base,
    computerName: pretty,
    procVersion,
    container: docker || podman,
    vendor,
    product,
    chassis: chassis === null ? null : Number(chassis) || null,
    battery: supplies.some((name) => /^BAT/i.test(name)),
    headless: !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY,
  };
}
