import { Injectable } from '@nestjs/common';
import type { Run } from '../runs';

/** What a driver needs of the runtime while an attempt runs. */
export type RunHooks = {
  /** Tells the pages part `index` of the run changed. */
  output(run: Run, index: number): void;
  /** Starts the silence watchdog on the run; returns its stop. */
  watchSilence(run: Run): () => void;
};

/** The runtime's side of a run, for the drivers: the runtime depends on them, so it hands its hooks over at start. */
@Injectable()
export class RunHost implements RunHooks {
  private hooks: RunHooks | null = null;

  use(hooks: RunHooks): void {
    this.hooks = hooks;
  }

  output(run: Run, index: number): void {
    this.of().output(run, index);
  }

  watchSilence(run: Run): () => void {
    return this.of().watchSilence(run);
  }

  private of(): RunHooks {
    if (this.hooks === null) throw new Error('no runtime has taken the runs yet');
    return this.hooks;
  }
}
