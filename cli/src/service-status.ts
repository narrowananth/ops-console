import type { ServiceDiagnosis, ServiceState } from './service';

/** What `service status` says next for each problem, after t3code's troubleshooting table. */
const NEXT: Record<Exclude<ServiceState, 'ok'>, string> = {
  'not-installed': 'Run ops-console service install.',
  'service-stopped': 'Check the log, then run ops-console service install.',
  'service-disabled': 'Check the log, then run ops-console service install.',
  'restart-pending': 'Run ops-console service restart to switch to the installed version.',
  'user-manager-unavailable': 'Run systemctl --user status in a login session to check systemd user support.',
  'linger-disabled':
    'Run sudo loginctl enable-linger "$(id -un)" (or ssh -t your-server \'...\'), then ops-console service install as your normal user. Never run Ops Console as root.',
  'linger-unavailable': 'Check loginctl show-user "$(id -un)" --property=Linger and verify systemd-logind.',
};

export type ServiceStatusInput = {
  diagnosis: ServiceDiagnosis;
  version: string;
  unit: string;
  logs: string;
  /** Linux only: whether protect's drop-in is on the unit, and the daemon's OOM score; undefined elsewhere. */
  linux?: { protectedService: boolean; oomScore: number | null };
};

/** The words for the registration as a whole. */
function statusWord(input: ServiceStatusInput): string {
  switch (input.diagnosis.state) {
    case 'ok':
    case 'linger-disabled':
    case 'linger-unavailable':
      return `installed · ops-console@${input.version}`;
    case 'not-installed':
      return 'not installed';
    case 'user-manager-unavailable':
      return 'unavailable on this machine';
    default:
      return 'needs an update or repair';
  }
}

/** `ops-console service status`, line by line. */
export function serviceStatusLines(input: ServiceStatusInput): string[] {
  const lines = [
    'Ops Console service',
    `  Status: ${statusWord(input)}`,
    `  Unit: ${input.unit}`,
    `  Logs: ${input.logs}`,
  ];
  if (input.linux) {
    lines.push(
      input.linux.protectedService
        ? '  Memory protection: on (ops-console service protect)'
        : '  Memory protection: off. Run `ops-console service protect`.',
    );
    if (input.linux.oomScore !== null) lines.push(`  OOM score: ${input.linux.oomScore}`);
  }
  const { state, detail } = input.diagnosis;
  if (state !== 'ok') lines.push(`  [${state}] ${detail}`, `  Next: ${NEXT[state]}`);
  return lines;
}
