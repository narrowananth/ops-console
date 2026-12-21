/** The pids of the Session processes and terminal shells the daemon runs, with their names. */
export class SessionProcessPids {
  private readonly labels = new Map<number, string>();

  mark(pid: number, label: string): void {
    this.labels.set(pid, label);
  }

  forget(pid: number): void {
    this.labels.delete(pid);
  }

  label(pid: number): string | undefined {
    return this.labels.get(pid);
  }
}
