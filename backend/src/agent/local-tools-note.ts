/**
 * The note on the Mac's own tools (Docker, kubectl, Terraform) that a run's system prompt carries. `machine/` supplies it
 * when the daemon has looked at the Mac; until then it says nothing. `kubeContexts` is false for a job, which reads text
 * the operator did not write.
 */
export class LocalToolsNote {
  private source: (kubeContexts: boolean) => string = () => '';

  use(source: (kubeContexts: boolean) => string): void {
    this.source = source;
  }

  text(kubeContexts: boolean): string {
    return this.source(kubeContexts);
  }
}
