import { ConnectorId, HealthStatus } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import type { HostedHosts } from '../src/connectors/hosted-servers';
import { connectors } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import type { LogReader } from '../src/monitor/log-reader';
import { MonitorModule } from '../src/monitor/monitor.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeCodeHosts } from './fakes/code-hosts';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import type { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

// The driving code the no-service tests of each log source share: a daemon with the Monitor, a Scan, the Alert list.

export type Ctx = { daemon: AgentDaemon; store: Store; http: ReturnType<typeof api>; logs: string };

const running: AgentDaemon[] = [];
/** The stand-ins for hosted servers a test started. */
export const hosted: { close(): Promise<void> }[] = [];

/** Stops the daemons and stand-ins a test started. */
export async function stopAll(): Promise<void> {
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const server of hosted.splice(0)) await server.close();
}

export function setConnector(store: Store, id: ConnectorId, patch: Partial<typeof connectors.$inferInsert>) {
  store.write((tx) => tx.update(connectors).set(patch).where(eq(connectors.id, id)).run());
}

export async function startMonitor(
  options: { datadog?: LogReader; otelReadLimit?: number; keychain?: FakeKeychain; hosts?: HostedHosts } = {},
): Promise<Ctx> {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    keychain: options.keychain,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools(), hosts: options.hosts }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      MonitorModule.forRoot({
        ...(options.datadog ? { datadog: options.datadog } : {}),
        codeHosts: new FakeCodeHosts(),
        otelReadLimit: options.otelReadLimit,
      }),
    ],
  });
  running.push(daemon);
  const store = daemon.app.get<Store>(STORE);
  setConnector(store, ConnectorId.Datadog, { status: HealthStatus.Ok });
  return { daemon, store, http: api(daemon), logs: await tempDir('ops-console-logs-') };
}

/** A Scan of `connector`, ended. */
export async function scanSource(ctx: Ctx, connector: string, body: Record<string, unknown> = {}) {
  const started = await ctx.http.post('/scans', { service_id: null, connector, ...body });
  expect(started.status).toBe(202);
  return until(
    () => ctx.http.get(`/scans/${started.body.data.id}`).then((res) => res.body.data),
    (found) => found.status !== 'running',
    'the Scan to end',
  );
}

export const alertList = (ctx: Ctx) => ctx.http.get('/alerts').then((res) => res.body.data);

/** The Service and log line of each Alert, sorted. */
export async function alertLines(ctx: Ctx): Promise<[string, string][]> {
  const list: { log_line: string; service: { name: string } }[] = await alertList(ctx);
  return list.map((alert): [string, string] => [alert.service.name, alert.log_line]).sort();
}
