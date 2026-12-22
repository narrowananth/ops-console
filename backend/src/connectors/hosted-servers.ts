import { Inject, Injectable, Optional } from '@nestjs/common';
import { CONNECTOR_SERVERS, ConnectorId, type LogSetup, type NewRelicRoute } from '@ops-console/shared';
import { ConsoleRelay } from '../accounts/console-relay';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { McpServersService } from '../mcp/mcp-servers.service';
import { GrafanaApi, LokiApi, lokiTokenKey } from '../monitor/loki-http';
import { CLAUDE_CREDENTIALS, type ClaudeCredentials } from './claude-credentials';
import { GRAFANA_AUTH, type GrafanaAuth } from './grafana-auth';
import { type HostedOpen, hostedMcp } from './hosted-mcp';
import { NEW_RELIC_KEY, NewRelicApi } from './new-relic-api';
import {
  NEW_RELIC_SERVER,
  type NewRelicAccount,
  type NewRelicHosts,
  NewRelicMcp,
  type NewRelicOpen,
  type NewRelicRegion,
} from './new-relic-mcp';

export const HOSTED_HOSTS = Symbol('HOSTED_HOSTS');

/** Where the hosted servers are, when not at the addresses their vendors document. Tests point them at stand-ins. */
export type HostedHosts = { grafana?: string; newRelic?: NewRelicHosts; newRelicApi?: NewRelicHosts };

/** Sessions with the hosted servers the log Connectors read, each signed in the way its server allows. */
@Injectable()
export class HostedServers {
  private readonly newRelicMcp: NewRelicMcp;
  private readonly newRelicApi: NewRelicApi;

  constructor(
    @Inject(GRAFANA_AUTH) private readonly grafanaAuth: GrafanaAuth,
    @Inject(CLAUDE_CREDENTIALS) private readonly credentials: ClaudeCredentials,
    @Inject(McpServersService) private readonly mcp: McpServersService,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(HOSTED_HOSTS) private readonly hosts: HostedHosts,
    @Optional() @Inject(ConsoleRelay) private readonly relay?: ConsoleRelay,
  ) {
    this.newRelicApi = new NewRelicApi(() => keychain.get(NEW_RELIC_KEY), hosts.newRelicApi);
    this.newRelicMcp = new NewRelicMcp(
      credentials,
      // Claude Code reconnects the one server and refreshes its token as it does; no model turn.
      async () => {
        await mcp.checkOne(NEW_RELIC_SERVER);
      },
      hosts.newRelic,
      // Through the Console relay every run signs in to New Relic in the shared home, whose item holds the token.
      () => (relay?.on() ? relay.home : null),
    );
  }

  /** Grafana Cloud, with the console's own sign-in. The MCP SDK refreshes the token and keeps it in the Keychain. */
  grafana(): HostedOpen {
    const url = this.hosts.grafana ?? (CONNECTOR_SERVERS[ConnectorId.LokiLogs] as { target: string }).target;
    return hostedMcp(url, { provider: this.grafanaAuth.provider() });
  }

  /**
   * A Loki read by the daemon at an address: its own (`direct`), or through a Grafana's data source proxy (`grafana_url`).
   * The token is `token`, or the one kept for `setup` read from the Keychain now. Throws when the address is refused.
   */
  async lokiApi(
    config: { route: 'direct' | 'grafana_url'; url: string; org_id: string; datasource_uid: string },
    setup: LogSetup,
    token?: string | null,
  ): Promise<LokiApi> {
    const kept = token === undefined ? await this.keychain.get(lokiTokenKey(setup)) : token;
    if (config.route === 'grafana_url') {
      return new LokiApi({ url: config.url, orgId: '', token: kept }, config.datasource_uid);
    }
    return new LokiApi({ url: config.url, orgId: config.org_id, token: kept });
  }

  /** A self-hosted Grafana's API at `url`, with `token`. Throws when the address is refused. */
  grafanaApi(url: string, token: string): GrafanaApi {
    return new GrafanaApi(url, token);
  }

  /** The token kept for a setup's direct Loki or self-hosted Grafana. */
  lokiToken(setup: LogSetup): Promise<string | null> {
    return this.keychain.get(lokiTokenKey(setup));
  }

  /** New Relic by the route in use: Claude Code's MCP sign-in, or the User API key in the Keychain. */
  newRelic(route: NewRelicRoute, region: NewRelicRegion): NewRelicOpen {
    return route === 'key' ? this.newRelicApi.open(region) : this.newRelicMcp.queries(region);
  }

  /** The accounts a User API key not yet stored can read. */
  newRelicAccountsOf(region: NewRelicRegion, key: string): Promise<NewRelicAccount[]> {
    return this.newRelicApi.accountsOf(region, key);
  }

  /**
   * The hosted server of the Jira or Shortcut Connector, for the Issues page: on the console's own Daemon sign-in, else on
   * the token Claude Code stored for it, read and never refreshed (ADR 0005). Null when neither is held.
   */
  async issueTrackerServer(id: ConnectorId.Jira | ConnectorId.Shortcut): Promise<HostedOpen | null> {
    const { name, target } = CONNECTOR_SERVERS[id] as { name: string; target: string };
    const own = await this.mcp.daemonSignedIn(name, target);
    if (own !== null) return own;
    const stored = await this.credentials.mcpToken(name, target, this.relay?.on() ? this.relay.home : null);
    if (stored === null || (stored.expiresAt !== null && stored.expiresAt <= Date.now())) return null;
    return hostedMcp(target, { bearer: stored.accessToken });
  }

  /** Grafana's sign-in, for Connect. */
  get grafanaSignIn(): GrafanaAuth {
    return this.grafanaAuth;
  }
}
