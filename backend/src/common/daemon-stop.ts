import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ActionActor, ActionKind, ActionOutcome } from '@ops-console/shared';
import { ActionLogService } from '../action-log/action-log.service';
import { LOOPBACK_ONLY, RequiresScope } from '../remote/route-scope';
import { DATA_DIR } from './data-dir';

/** The file a stop the daemon was asked for leaves in the data folder; the CLI deletes it before the next start. */
export const STOP_REQUESTED_FILE = 'stop-requested';

/**
 * How the daemon stops itself when asked: the start command registers its graceful stop, the one SIGTERM runs. Nothing
 * stops while none is registered, as in a test.
 */
export class DaemonStop {
  private stop: (() => void) | null = null;

  onStop(stop: () => void): void {
    this.stop = stop;
  }

  request(): void {
    this.stop?.();
  }
}

/**
 * `ops-console stop` on Windows, where ending the elevated task needs UAC: the daemon is asked through its own API and
 * stops itself. The stop runs after the answer is sent.
 */
@RequiresScope(LOOPBACK_ONLY)
@Controller('daemon')
export class DaemonStopController {
  constructor(
    @Inject(DaemonStop) private readonly daemonStop: DaemonStop,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(ActionLogService) private readonly actionLog: ActionLogService,
  ) {}

  @Post('stop')
  @HttpCode(202)
  async stop(): Promise<{ data: { stopping: true } }> {
    const row = this.actionLog.start({
      sessionId: null,
      kind: ActionKind.Shell,
      target: 'this machine',
      command: 'stop the Ops Console daemon',
      actor: ActionActor.Operator,
    });
    // Says to the service manager's next start that this stop was asked for, not a crash.
    await writeFile(path.join(this.dataDir, STOP_REQUESTED_FILE), '');
    this.actionLog.finish(row, ActionOutcome.Ok);
    setImmediate(() => this.daemonStop.request());
    return { data: { stopping: true } };
  }
}
