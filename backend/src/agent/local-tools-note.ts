/** The Kubernetes contexts of the Mac: the one in use now, read live, and the ones the operator marked PROD. */
export interface KubeContexts {
  current(): Promise<string | null>;
  prod(): string[];
}

/**
 * What a run learns about the Mac's own tools (Docker, kubectl, Terraform): the note its system prompt carries, and the
 * Kubernetes contexts a command is checked against. `machine/` supplies both when the daemon has looked at the Mac; until
 * then the note says nothing and no context is known. `kubeContexts` is false for a job, which reads text the operator did
 * not write.
 */
export class LocalToolsNote {
  private source: (kubeContexts: boolean) => string = () => '';
  private contexts: KubeContexts = { current: async () => null, prod: () => [] };

  use(source: (kubeContexts: boolean) => string, contexts: KubeContexts): void {
    this.source = source;
    this.contexts = contexts;
  }

  text(kubeContexts: boolean): string {
    return this.source(kubeContexts);
  }

  kubeContexts(): KubeContexts {
    return this.contexts;
  }
}
