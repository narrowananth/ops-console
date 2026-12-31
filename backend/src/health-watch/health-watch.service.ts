import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  CheckTarget,
  CONNECTOR_SERVERS,
  ConnectorId,
  ErrorCode,
  HEALTH_CHECKS_DEFAULT,
  HEALTH_INTERVAL_MS,
  HealthArea,
  type HealthAreaState,
  type HealthItem,
  type HealthOverview,
  HealthStatus,
  healthChecksSettingSchema,
  isFailing,
  type McpServer,
  type WsEvent,
} from '@ops-console/shared';
import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { ApiError } from '../common/errors';
import { WsHub } from '../common/ws-hub';
import { ConnectionsService } from '../connections/connections.service';
import { ConnectorsService, SERVER_ONLY } from '../connectors/connectors.service';
import { connections, healthChecks, servers } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ConnectionServers, McpServersService } from '../mcp/mcp-servers.service';
import { ServersService } from '../servers/servers.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

const HEALTH_CHECKS = 'health_checks';

const MINUTE = 60_000;

/** Checks that go at the same time, every area and retries together (Behavior 15). */
const CONCURRENCY = 2;
/** After a check reads `fail`, its retries: 1, 5, then 15 minutes after the one before (Behavior 13). */
const RETRY_AFTER_MS = [1 * MINUTE, 5 * MINUTE, 15 * MINUTE];
/** How often the daemon reads the clock to notice a sleep. */
const CLOCK_EVERY_MS = 5_000;
/** A clock that moved this much more than it should have means the Mac slept. */
const SLEPT_AFTER_MS = 10_000;
/** The Mac counts as awake, not in a dark wake, once it has run this long without sleeping (Behavior 14). */
const AWAKE_FOR_MS = MINUTE;
/** A job waits this long, then looks again, while the operator's own check or registration runs. */
const OPERATOR_WAIT_MS = 2_000;
/** How often the scheduler looks at whether an area or a retry is due. */
const TICK_MS = CLOCK_EVERY_MS;
/** The first look after the daemon starts, so start-up is not slowed by it. */
const FIRST_TICK_MS = 20_000;
/** The stripe keeps this many checks. */
const HISTORY_POINTS = 24;
/** A recovery shows on its row for this long. */
const RECOVERED_FOR_MS = 60 * MINUTE;
/** Two checks this close with the same answer are one: a burst of events is not a history. */
const SAME_ANSWER_MS = 30_000;
/** The history read per item: enough to find where its run of failures began. */
const LOOKBACK_ROWS = 200;

const AREA_OF: Record<CheckTarget, HealthArea> = {
  [CheckTarget.Connection]: HealthArea.Connections,
  [CheckTarget.Connector]: HealthArea.Integrations,
  [CheckTarget.McpServer]: HealthArea.Integrations,
  [CheckTarget.Server]: HealthArea.Servers,
};

type Point = { status: HealthStatus; at: string };
/** A failed item's retries: how many ran, and when the next is due (`null` while one runs). */
type Retry = { target: CheckTarget; id: string; ran: number; due: number | null };
/** One item a run checks. */
type Job = { target: CheckTarget; id: string; check: () => Promise<unknown> };

const keyOf = (target: CheckTarget, id: string) => `${target}\n${id}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A Connector that rides only on its MCP server reads that server in its own check. */
const checkedWithConnector = (connector: string | null): boolean =>
  connector !== null && SERVER_ONLY.some((id) => id === connector);

/** Walks a history, newest first, for when the current run of failures began and when a recovery happened. */
export function readHistory(
  newestFirst: Point[],
  now: number,
): { failingSince: string | null; recoveredAt: string | null; wasDown: string | null } {
  const [latest] = newestFirst;
  if (!latest) return { failingSince: null, recoveredAt: null, wasDown: null };
  if (isFailing(latest.status)) {
    let since = latest.at;
    for (const point of newestFirst) {
      if (!isFailing(point.status)) break;
      since = point.at;
    }
    return { failingSince: since, recoveredAt: null, wasDown: null };
  }
  // Answering now: a recovery when the check before the run of answers was failing, and it is recent.
  let firstOk = latest.at;
  let index = 0;
  while (newestFirst[index] && !isFailing(newestFirst[index]?.status ?? HealthStatus.Ok)) {
    firstOk = newestFirst[index]?.at ?? firstOk;
    index += 1;
  }
  const before = newestFirst[index];
  if (!before || now - Date.parse(firstOk) > RECOVERED_FOR_MS)
    return { failingSince: null, recoveredAt: null, wasDown: null };
  let began = before.at;
  for (let down = index; newestFirst[down] && isFailing(newestFirst[down]?.status ?? HealthStatus.Ok); down++) {
    began = newestFirst[down]?.at ?? began;
  }
  return { failingSince: null, recoveredAt: firstOk, wasDown: began };
}

/**
 * Checks the Connections, Connectors, MCP servers and Servers on a schedule the operator sets, keeps each check, and
 * says when one breaks or recovers. A check is whatever sends `connection.checked`, so a manual Retry counts too.
 */
@Injectable()
export class HealthWatch implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('health-watch');
  private timers: NodeJS.Timeout[] = [];
  private stopping = false;
  private readonly lastRun = new Map<HealthArea, number>();
  private readonly running = new Map<HealthArea, { done: number; total: number }>();
  private readonly retries = new Map<string, Retry>();
  /** Checks running now, across every area and retries, and the ones waiting for a place. */
  private busy = 0;
  private readonly waiting: (() => void)[] = [];
  /** The clock at its last reading, and when the Mac last woke; `null` until a sleep was seen. */
  private lastClock: number | null = null;
  private wokeAt: number | null = null;
  /** The areas to check again after a sleep, once each one's run under way ends. */
  private readonly wakeRecheck = new Set<HealthArea>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(ConnectionsService) private readonly connections: ConnectionsService,
    @Inject(ConnectorsService) private readonly connectors: ConnectorsService,
    @Inject(McpServersService) private readonly mcp: McpServersService,
    @Inject(ConnectionServers) private readonly connectionServers: ConnectionServers,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Optional() @Inject(ServersService) private readonly machines: ServersService | null = null,
  ) {
    registry.register({ key: HEALTH_CHECKS, schema: healthChecksSettingSchema, default: HEALTH_CHECKS_DEFAULT });
    hub.tap((event) => {
      if (event.event === 'connection.checked') void this.record(event).catch(this.failed);
    });
  }

  private readonly failed = (error: unknown): void =>
    this.logger.warn(`health check bookkeeping failed: ${error instanceof Error ? error.message : error}`);

  onApplicationBootstrap(): void {
    for (const area of Object.values(HealthArea)) {
      const last = this.lastCheckedIn(area);
      if (last !== null) this.lastRun.set(area, last);
    }
    let started = false;
    const first = setTimeout(() => {
      started = true;
      this.tick();
    }, FIRST_TICK_MS);
    const every = setInterval(() => {
      this.clock(Date.now());
      if (started) this.tick();
    }, TICK_MS);
    first.unref();
    every.unref();
    this.timers = [first, every];
  }

  onModuleDestroy(): void {
    this.stopping = true;
    for (const timer of this.timers) clearTimeout(timer);
  }

  private intervals() {
    return this.settings.get(HEALTH_CHECKS, healthChecksSettingSchema);
  }

  /**
   * Reads the clock: a jump means the Mac slept. Its dark wakes run the daemon a few seconds at a time, so nothing
   * scheduled starts until it has stayed awake `AWAKE_FOR_MS` (Behavior 14). A reading older than the last is ignored.
   */
  clock(now: number): void {
    const last = this.lastClock;
    if (last !== null && now <= last) return;
    this.lastClock = now;
    if (last !== null && now - last > CLOCK_EVERY_MS + SLEPT_AFTER_MS) {
      this.wokeAt = now;
      for (const area of Object.values(HealthArea)) this.wakeRecheck.add(area);
    }
  }

  /** Starts every area that is due, the recheck after a sleep, and the retries that are due. */
  tick(now = Date.now()): void {
    if (this.wokeAt !== null && now - this.wokeAt < AWAKE_FOR_MS) return;
    const setting = this.intervals();
    for (const area of Object.values(HealthArea)) {
      const every = HEALTH_INTERVAL_MS[setting[area]];
      if (every === null) this.wakeRecheck.delete(area);
      // A recheck for an area that is running waits for that run to end.
      if (every === null || this.running.has(area)) continue;
      const last = this.lastRun.get(area);
      if (this.wakeRecheck.has(area) || last === undefined || now - last >= every) {
        this.wakeRecheck.delete(area);
        void this.run(area, now).catch(this.failed);
      }
    }
    for (const [key, retry] of this.retries) {
      // A run of the item's area checks it anyway.
      if (retry.due === null || retry.due > now || this.running.has(AREA_OF[retry.target])) continue;
      retry.due = null;
      void this.retry(key, retry).catch(this.failed);
    }
  }

  /** One retry, of an item its area's run still checks, after the operator's own check and in a free place. */
  private async retry(key: string, retry: Retry): Promise<void> {
    const mine = () => this.retries.get(key) === retry;
    try {
      const item = (await this.work(AREA_OF[retry.target])).find(
        (one) => one.target === retry.target && one.id === retry.id,
      );
      if (!item) return;
      while (this.connections.busy() && !this.stopping) await sleep(OPERATOR_WAIT_MS);
      await this.inTurn(item.check);
    } catch (error) {
      this.logger.debug(`a retry of ${retry.id} failed to run: ${error instanceof Error ? error.message : error}`);
    } finally {
      // A check that sent no answer to move it on, or an item no longer checked, ends its retries.
      if (mine() && retry.due === null) this.retries.delete(key);
    }
  }

  /** Runs `work` in one of the `CONCURRENCY` places that the checks of every area and the retries share. */
  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= CONCURRENCY) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.busy += 1;
    try {
      return await work();
    } finally {
      // A waiter takes this place over, so the count stays.
      const next = this.waiting.shift();
      if (next) next();
      else this.busy -= 1;
    }
  }

  /** Checks everything in the area, a few at a time, and settles when the last one answered. */
  async run(area: HealthArea, now = Date.now()): Promise<void> {
    if (this.running.has(area)) return;
    // Marked before the list is read, so a second click or tick does not start another run.
    const state = { done: 0, total: 0 };
    this.running.set(area, state);
    this.lastRun.set(area, now);
    const work = await this.work(area);
    state.total = work.length;
    try {
      const queue = [...work];
      const worker = async () => {
        for (let job = queue.shift(); job && !this.stopping; job = queue.shift()) {
          // The operator's own check or registration goes first.
          while (this.connections.busy() && !this.stopping) await sleep(OPERATOR_WAIT_MS);
          try {
            await this.inTurn(job.check);
          } catch (error) {
            this.logger.debug(`a ${area} check failed to run: ${error instanceof Error ? error.message : error}`);
          }
          state.done += 1;
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    } finally {
      this.running.delete(area);
      this.lastRun.set(area, Math.max(now, Date.now()));
    }
  }

  /** Starts a run and answers at once; the page follows it through `checking`. */
  start(area: HealthArea): void {
    void this.run(area).catch(this.failed);
  }

  /** What a run of the area checks, each item with its check. */
  private async work(area: HealthArea): Promise<Job[]> {
    if (area === HealthArea.Connections) {
      return this.store.db
        .select()
        .from(connections)
        .all()
        .filter((row) => row.access !== 'none')
        .map((row) => ({
          target: CheckTarget.Connection,
          id: row.id,
          check: () => this.connections.check(row.id, { scheduled: true }),
        }));
    }
    if (area === HealthArea.Servers) {
      const { machines } = this;
      if (machines === null) return [];
      return this.store.db
        .select({ id: servers.id })
        .from(servers)
        .all()
        .map(({ id }) => ({
          target: CheckTarget.Server,
          id,
          check: () => machines.check(id, { scheduled: true }),
        }));
    }
    const jobs: Job[] = [];
    for (const connector of (await this.connectors.list()).data) {
      if (connector.status !== HealthStatus.Off) {
        jobs.push({
          target: CheckTarget.Connector,
          id: connector.id,
          check: () => this.connectors.check(connector.id),
        });
      }
    }
    // The kept readings name the servers; each is then read alone, never by a Probe of every server.
    for (const server of (await this.mcp.list({ probe: false })).data) {
      if (server.registered && server.enabled && !checkedWithConnector(server.used_by)) {
        jobs.push({ target: CheckTarget.McpServer, id: server.name, check: () => this.mcp.checkOne(server.name) });
      }
    }
    return jobs;
  }

  /** Keeps one check, and says so when it turned a working thing into a failing one or back. */
  private async record(event: Extract<WsEvent, { event: 'connection.checked' }>): Promise<void> {
    const { target, id, status, detail, latency_ms: latency } = event.data;
    if (status === HealthStatus.Checking) return;
    if (target === CheckTarget.McpServer && this.connectionServers.names().has(id)) return;
    this.planRetry(target, id, status);
    if (status === HealthStatus.Off) return;
    const at = event.at;
    const previous = this.store.db
      .select()
      .from(healthChecks)
      .where(and(eq(healthChecks.target, target), eq(healthChecks.targetId, id)))
      .orderBy(desc(healthChecks.checkedAt))
      .limit(1)
      .get();
    if (
      previous &&
      previous.status === status &&
      Date.parse(at) - Date.parse(previous.checkedAt) < SAME_ANSWER_MS &&
      previous.detail === detail
    ) {
      return;
    }
    this.store.write((tx) => {
      tx.insert(healthChecks).values({ target, targetId: id, status, detail, latencyMs: latency, checkedAt: at }).run();
    });
    const wasFailing = previous ? isFailing(previous.status as HealthStatus) : false;
    const nowFailing = isFailing(status);
    // A Connector, MCP server or Server that never answered was never set up: nothing broke, so nothing to say.
    if (target !== CheckTarget.Connection && nowFailing && !this.everAnswered(target, id)) return;
    if (nowFailing === wasFailing && (previous !== undefined || !nowFailing)) return;
    const name = await this.nameOf(target, id);
    this.hub.publish({
      event: 'health.changed',
      at,
      data: {
        area: AREA_OF[target],
        target,
        id,
        name,
        status,
        detail,
        since: nowFailing ? at : null,
        recovered: !nowFailing,
      },
    });
  }

  /** A `fail` starts or moves on the item's retries; an answer, or a sign-in to fix, ends them (Behavior 13). */
  private planRetry(target: CheckTarget, id: string, status: HealthStatus): void {
    const key = keyOf(target, id);
    if (status !== HealthStatus.Fail) {
      this.retries.delete(key);
      return;
    }
    const retry = this.retries.get(key);
    // Another event of the same check, or a check while a retry waits, moves nothing.
    if (retry && retry.due !== null) return;
    const ran = retry ? retry.ran + 1 : 0;
    const wait = RETRY_AFTER_MS[ran];
    if (wait === undefined) this.retries.delete(key);
    else this.retries.set(key, { target, id, ran, due: Date.now() + wait });
  }

  private async nameOf(target: CheckTarget, id: string): Promise<string> {
    if (target === CheckTarget.Connection) {
      return this.store.db.select().from(connections).where(eq(connections.id, id)).get()?.name ?? id;
    }
    if (target === CheckTarget.Server) {
      return this.store.db.select().from(servers).where(eq(servers.id, id)).get()?.name ?? id;
    }
    if (target === CheckTarget.Connector) {
      try {
        return (await this.connectors.get(id as ConnectorId)).name;
      } catch {
        return id;
      }
    }
    return id;
  }

  private everAnswered(target: CheckTarget, id: string): boolean {
    return (
      this.store.db
        .select({ id: healthChecks.id })
        .from(healthChecks)
        .where(
          and(eq(healthChecks.target, target), eq(healthChecks.targetId, id), eq(healthChecks.status, HealthStatus.Ok)),
        )
        .limit(1)
        .get() !== undefined
    );
  }

  private lastCheckedIn(area: HealthArea): number | null {
    const targets = Object.values(CheckTarget).filter((target) => AREA_OF[target] === area);
    const row = this.store.db
      .select({ at: max(healthChecks.checkedAt) })
      .from(healthChecks)
      .where(inArray(healthChecks.target, targets))
      .get();
    return row?.at ? Date.parse(row.at) : null;
  }

  private history(target: CheckTarget, id: string): Point[] {
    return this.store.db
      .select({ status: healthChecks.status, at: healthChecks.checkedAt })
      .from(healthChecks)
      .where(and(eq(healthChecks.target, target), eq(healthChecks.targetId, id)))
      .orderBy(desc(healthChecks.checkedAt))
      .limit(LOOKBACK_ROWS)
      .all()
      .map((row) => ({ status: row.status as HealthStatus, at: row.at }));
  }

  private item(
    base: Pick<HealthItem, 'target' | 'id' | 'name' | 'kind' | 'status' | 'detail' | 'latency_ms' | 'last_checked_at'>,
    now: number,
  ): HealthItem {
    const newestFirst = this.history(base.target, base.id);
    const read = readHistory(newestFirst, now);
    // What the service reads now wins over a stale history row for the pill; the history says since when.
    // A Connector, MCP server or Server that has never answered was never set up: it is not failing, it is not in use.
    const neverSetUp =
      base.target !== CheckTarget.Connection &&
      isFailing(base.status) &&
      !newestFirst.some((p) => p.status === HealthStatus.Ok);
    const failing = isFailing(base.status) && !neverSetUp;
    return {
      ...base,
      status: neverSetUp ? HealthStatus.Off : base.status,
      area: AREA_OF[base.target],
      failing_since: failing ? (read.failingSince ?? base.last_checked_at) : null,
      recovered_at: failing ? null : read.recoveredAt,
      history: newestFirst.slice(0, HISTORY_POINTS).reverse(),
    };
  }

  /** Every item the pages check, as it reads now, with its history. */
  async overview(now = Date.now()): Promise<HealthOverview> {
    const setting = this.intervals();
    const items: HealthItem[] = [];
    for (const row of this.store.db.select().from(connections).orderBy(connections.createdAt).all()) {
      if (row.access === 'none') continue;
      items.push(
        this.item(
          {
            target: CheckTarget.Connection,
            id: row.id,
            name: row.name,
            kind: row.type,
            status: row.status,
            detail: row.statusDetail,
            latency_ms: row.latencyMs,
            last_checked_at: row.lastCheckedAt,
          },
          now,
        ),
      );
    }
    const mcpServers = (await this.mcp.list({ probe: false })).data.filter((server) => server.registered);
    const serverItem = (server: McpServer) =>
      this.item(
        {
          target: CheckTarget.McpServer,
          id: server.name,
          name: server.name,
          kind: 'mcp',
          status: server.enabled ? server.status : HealthStatus.Off,
          detail: server.status_detail,
          latency_ms: null,
          last_checked_at: null,
        },
        now,
      );
    for (const connector of (await this.connectors.list()).data) {
      const own = this.item(
        {
          target: CheckTarget.Connector,
          id: connector.id,
          name: connector.name,
          kind: connector.id,
          status: connector.status,
          detail: connector.status_detail,
          latency_ms: null,
          last_checked_at: connector.last_checked_at,
        },
        now,
      );
      // A Connector's card stands for its MCP Server, as Integrations shows it: a server that fails while the
      // Connector's own check passes is that Connector's failure, listed once. One that rides only on its server
      // already reads as it.
      const rider = mcpServers.find((server) => server.name === CONNECTOR_SERVERS[connector.id]?.name);
      const ridden = rider && connector.status === HealthStatus.Ok && !checkedWithConnector(connector.id);
      const read = ridden ? serverItem(rider) : null;
      items.push(
        read && isFailing(read.status) && !isFailing(own.status)
          ? {
              ...own,
              status: read.status,
              detail: `MCP Server ${read.name}: ${read.detail ?? 'not answering'}`,
              failing_since: read.failing_since ?? own.last_checked_at ?? new Date(now).toISOString(),
              recovered_at: null,
              history: read.history,
            }
          : own,
      );
    }
    // A server a Connector stands for is not listed on its own.
    for (const server of mcpServers) if (server.used_by === null) items.push(serverItem(server));
    for (const row of this.store.db.select().from(servers).orderBy(servers.createdAt).all()) {
      items.push(
        this.item(
          {
            target: CheckTarget.Server,
            id: row.id,
            name: row.name,
            kind: 'server',
            status: row.status,
            detail: row.statusDetail,
            latency_ms: row.latencyMs,
            last_checked_at: row.lastCheckedAt,
          },
          now,
        ),
      );
    }
    const area = (which: HealthArea): HealthAreaState => {
      const every = HEALTH_INTERVAL_MS[setting[which]];
      const last = this.lastRun.get(which);
      return {
        interval: setting[which],
        last_checked_at: last === undefined ? null : new Date(last).toISOString(),
        next_check_at: every === null ? null : new Date((last ?? now) + every).toISOString(),
        checking: this.running.get(which) ?? null,
      };
    };
    return {
      areas: {
        connections: area(HealthArea.Connections),
        integrations: area(HealthArea.Integrations),
        servers: area(HealthArea.Servers),
      },
      items,
    };
  }

  /** Throws for a name that is not an area. */
  area(name: string): HealthArea {
    const found = Object.values(HealthArea).find((area) => area === name);
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such area');
    return found;
  }
}
