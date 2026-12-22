import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  DESKTOP_APP_GONE_MS,
  type DesktopApp,
  DesktopAppAction,
  type DesktopUpdateState,
  ErrorCode,
} from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';

/**
 * The Desktop app report: the update state the Desktop app on the console's machine last `PUT`, kept in memory only,
 * and the update actions other clients asked of it since. The app reports every 5 seconds; after 15 seconds without
 * one it counts as gone and its asked actions are dropped.
 */
@Injectable()
export class DesktopAppReports implements OnModuleDestroy {
  private last: { state: DesktopUpdateState; seenAt: number } | null = null;
  private asked: DesktopAppAction[] = [];
  private goneTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(@Inject(WsHub) private readonly hub: WsHub) {}

  /** The app's report; answers the actions asked since the last one, each once, in the order asked. */
  report(state: DesktopUpdateState, now = Date.now()): DesktopAppAction[] {
    const moved = this.current(now) === null || JSON.stringify(this.last?.state) !== JSON.stringify(state);
    this.last = { state, seenAt: now };
    if (moved) this.publish();
    if (this.goneTimer !== null) clearTimeout(this.goneTimer);
    this.goneTimer = setTimeout(() => this.gone(), DESKTOP_APP_GONE_MS);
    return this.asked.splice(0);
  }

  current(now = Date.now()): DesktopApp | null {
    if (this.last === null || now - this.last.seenAt > DESKTOP_APP_GONE_MS) return null;
    return { state: this.last.state, seen_at: new Date(this.last.seenAt).toISOString() };
  }

  /** Asks the app for `action` on its next report; asking twice before it reports asks once. */
  request(action: DesktopAppAction, now = Date.now()): void {
    if (this.current(now) === null) {
      throw new ApiError(409, ErrorCode.DesktopAppAbsent, 'No Desktop app is running on the console’s machine.');
    }
    if (!this.asked.includes(action)) this.asked.push(action);
  }

  onModuleDestroy(): void {
    if (this.goneTimer !== null) clearTimeout(this.goneTimer);
  }

  private gone(): void {
    this.goneTimer = null;
    this.last = null;
    this.asked = [];
    this.publish();
  }

  private publish(): void {
    this.hub.publish({ event: 'desktop_app.changed', at: new Date().toISOString(), data: { app: this.current() } });
  }
}
