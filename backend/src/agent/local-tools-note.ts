/**
 * What a run learns about this machine: the note its system prompt carries about the machine's own tools (Docker,
 * kubectl, Terraform), and a line when Administrator access is on. `machine/` supplies both once the daemon has looked;
 * until then the note says nothing. `kubeContexts` is false for a job, which reads text the operator did not write.
 */
export class LocalToolsNote {
  private source: (kubeContexts: boolean) => string = () => '';
  private admin: () => string = () => '';

  use(source: (kubeContexts: boolean) => string): void {
    this.source = source;
  }

  /** The line about Administrator access; empty while it is off. */
  useAdmin(source: () => string): void {
    this.admin = source;
  }

  text(kubeContexts: boolean): string {
    return [this.source(kubeContexts), this.admin()].filter(Boolean).join('\n');
  }

  /** The Administrator access line alone, for an agent told nothing of the machine's tools. */
  adminText(): string {
    return this.admin();
  }
}
