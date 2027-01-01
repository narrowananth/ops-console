import { Inject, Injectable } from '@nestjs/common';
import { type ServerUpdateRun, type ServerUpdates, type UpdateAction, UpdateRunState } from '@ops-console/shared';
import { ServersService } from './servers.service';
import { readUpdates, startScript, updatesScript } from './updates';
import { windowsStart, windowsUpdates } from './windows';

/** macOS asks Apple and Homebrew asks GitHub, each for at most `LIMIT`. */
const LIST_MS = 200_000;
const POLL_MS = 5_000;

/** The package, system and kernel updates of a Server. They install there on their own, whatever happens here. */
@Injectable()
export class ServerUpdatesService {
  constructor(@Inject(ServersService) private readonly servers: ServersService) {}

  /** What waits, read now, and the last run. */
  async list(id: string): Promise<ServerUpdates> {
    const found = await this.read(id, true);
    this.servers.noteUpdates(id, { updates: found.packages?.length ?? null, restart_needed: found.restart_needed });
    return found;
  }

  /** The last run; null when the console never started one there. */
  async run(id: string): Promise<ServerUpdateRun | null> {
    return (await this.read(id, false)).run;
  }

  /** Starts a run as an administrator. One under way is answered as it is. */
  async start(id: string, action: UpdateAction): Promise<ServerUpdateRun | null> {
    await this.servers.script(id, { posix: startScript(action), windows: windowsStart(action) }, { root: true });
    return this.run(id);
  }

  /** Starts a run and waits for its end, for at most `waitMs`. A read that fails is tried again: an update of SSH drops one. */
  async finish(id: string, action: UpdateAction, waitMs: number): Promise<ServerUpdateRun | null> {
    const until = Date.now() + waitMs;
    let run = await this.start(id, action);
    while (run?.state === UpdateRunState.Running && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      run = await this.run(id).catch(() => run);
    }
    return run;
  }

  private async read(id: string, list: boolean): Promise<ServerUpdates> {
    const scripts = { posix: updatesScript(list), windows: windowsUpdates(list) };
    return readUpdates(await this.servers.script(id, scripts, { read: true, timeoutMs: LIST_MS }));
  }
}
