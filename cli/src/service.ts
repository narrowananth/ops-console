export type ServiceResult = {
  ok: boolean;
  output: string;
  /** A line `start` prints once the daemon answers, such as that it will not start at login. */
  notice?: string;
};

/**
 * What `doctor` found the Service manager doing, by t3code's names: `restart-pending` is a registration that differs
 * from what `start` would write now, as after an update moved it.
 */
export type ServiceState =
  | 'ok'
  | 'not-installed'
  | 'service-stopped'
  | 'service-disabled'
  | 'restart-pending'
  | 'user-manager-unavailable'
  | 'linger-disabled'
  | 'linger-unavailable';

export type ServiceDiagnosis = {
  manager: 'launchd' | 'systemd' | 'task-scheduler';
  state: ServiceState;
  detail: string;
};

/** What keeps the daemon running and starts it at login: launchd, the systemd user manager or Task Scheduler. */
export interface ServiceManager {
  /** The start of the line `start` prints when `load` fails. */
  readonly loadFailure: string;
  /** Registers the daemon on `current` and starts it, replacing a daemon this manager already runs. */
  load(): Promise<ServiceResult>;
  /** Starts the daemon again on `current`, which an update has just moved. */
  restart(): Promise<ServiceResult>;
  /** Stops the daemon until the next `load`, across logins too. */
  unload(): Promise<void>;
  /** Stops the daemon and removes what `load` registered. */
  remove(): Promise<void>;
  /** How the registration stands, for `doctor` and `status --json`. */
  diagnose(): Promise<ServiceDiagnosis>;
}

/** Whether a process with this pid runs and this user may signal it. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits up to `ms` for the process to exit. */
export async function exited(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (alive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  return !alive(pid);
}
