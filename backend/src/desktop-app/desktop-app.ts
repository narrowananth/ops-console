import { Body, Controller, Get, HttpCode, Inject, type OnModuleDestroy, Post, Put } from '@nestjs/common';
import {
  DESKTOP_APP_GONE_MS,
  type DesktopApp,
  DesktopAppAction,
  type DesktopAppRequests,
  desktopAppReportSchema,
  ErrorCode,
  requestDesktopAppActionSchema,
  Scope,
} from '@ops-console/shared';
import { ApiError, parseInput } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { LOOPBACK_ONLY, RequiresScope } from '../remote/route-scope';

/**
 * The Desktop app on the console's machine, as other clients see it: the update state it last reported, and the
 * actions asked of it since, which its next report collects. Memory only; an app gone 15 seconds is gone.
 */
export class DesktopAppLink implements OnModuleDestroy {
  private app: DesktopApp | null = null;
  private asked = new Set<DesktopAppAction>();
  private goneTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly hub: WsHub,
    private readonly now: () => number = Date.now,
  ) {}

  view(): DesktopApp | null {
    if (this.app !== null && this.now() - Date.parse(this.app.seen_at) > DESKTOP_APP_GONE_MS) this.gone();
    return this.app;
  }

  /** The app's report; answers the actions asked since the last one and forgets them. */
  report(state: DesktopApp['state']): DesktopAppRequests {
    const changed = JSON.stringify(this.app?.state) !== JSON.stringify(state);
    this.app = { state, seen_at: new Date(this.now()).toISOString() };
    if (this.goneTimer !== null) clearTimeout(this.goneTimer);
    this.goneTimer = setTimeout(() => this.gone(), DESKTOP_APP_GONE_MS + 1_000);
    this.goneTimer.unref?.();
    if (changed) this.publish();
    const actions = [...this.asked];
    this.asked.clear();
    return { actions };
  }

  /** Asks the app to check, download or restart to update; 409 when no app reported lately. */
  request(action: DesktopAppAction): void {
    if (this.view() === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'The Desktop app is not running on the console’s machine.');
    }
    this.asked.add(action);
  }

  onModuleDestroy(): void {
    if (this.goneTimer !== null) clearTimeout(this.goneTimer);
  }

  private gone(): void {
    if (this.app === null) return;
    this.app = null;
    this.asked.clear();
    this.publish();
  }

  private publish(): void {
    this.hub.publish({ event: 'desktop_app.changed', at: new Date().toISOString(), data: { app: this.app } });
  }
}

/** Settings › About › Desktop app on <machine>: its update state, and Check, Download or Restart from any device. */
@Controller('desktop-app')
export class DesktopAppController {
  constructor(@Inject(DesktopAppLink) private readonly link: DesktopAppLink) {}

  @Get()
  @RequiresScope(Scope.Read)
  get(): { data: DesktopApp | null } {
    return { data: this.link.view() };
  }

  /** The Desktop app's report, every 5 seconds and on each change. */
  @Put()
  @RequiresScope(LOOPBACK_ONLY)
  report(@Body() body: unknown): { data: DesktopAppRequests } {
    return { data: this.link.report(parseInput(desktopAppReportSchema, body, 'body').state) };
  }

  @Post('requests')
  @RequiresScope(Scope.Updates)
  @HttpCode(202)
  request(@Body() body: unknown): void {
    this.link.request(parseInput(requestDesktopAppActionSchema, body, 'body').action);
  }
}
