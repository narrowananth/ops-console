import { opendir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  AWS_MCP_REGIONS,
  type AwsProfile,
  type AwsSsoProfile,
  type AzureDevOpsAuth,
  awsServer,
  azureDevOpsOrganization,
  azureDevOpsServer,
  CheckTarget,
  CONNECTOR_NAMES,
  CONNECTOR_ORDER,
  CONNECTOR_SERVERS,
  CONNECTOR_VIA,
  type ConnectBody,
  type Connector,
  type ConnectorCheck,
  ConnectorId,
  connectorConfigSchemas,
  DEFAULT_CONNECTOR_CONFIG,
  ErrorCode,
  GOOGLE_SCOPES,
  HealthStatus,
  isGoogleConnector,
  jenkinsServer,
  type LocalToolId,
  type LogGroupPick,
  type LogSetup,
  type McpServer,
  type MicrosoftAccount,
  microsoftServer,
  NEW_RELIC_MCP_URLS,
  NEW_RELIC_REGIONS,
  type NewRelicRoute,
  type Pickable,
  ScanStatus,
  type SignedInCheck,
  SignedInResult,
  slackOAuthClient,
} from '@ops-console/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { bounded } from '../common/bounded';
import { ApiError, validationFailed } from '../common/errors';
import { mergeConfig } from '../common/merge-config';
import { StartupRecovery } from '../common/recovery';
import { connectors, healthChecks, scans } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { GOOGLE_ENV } from '../mcp/google-bridge';
import { McpServersService } from '../mcp/mcp-servers.service';
import {
  cloudWatchLogsConfig,
  type LokiLogsConfig,
  lokiLogsConfig,
  newRelicLogsConfig,
  otelLogsConfig,
} from '../monitor/log-source-config';
import { GRAFANA_TOKEN_REFUSED, lokiTokenKey } from '../monitor/loki-http';
import { FOLDER_PICKER, type FolderPicker } from '../repos/folder-picker';
import { CONNECTOR_TOOLS, type ConnectorTools, type SignInPrompt } from './connector-tools';
import { GOOGLE_AUTH, type GoogleAuth, GoogleSignInError } from './google-auth';
import { LOKI_OAUTH_KEY } from './grafana-auth';
import { HostedAuthError, readFailure } from './hosted-mcp';
import { HostedServers } from './hosted-servers';
import { jenkinsHeader, jenkinsHealth, jenkinsUrl } from './jenkins';
import {
  addressReading,
  addressSetupReading,
  assertLokiAddress,
  hostedReading,
  LOKI_PICK_DETAIL,
  LOKI_SELF_HOSTED_DETAIL,
  LOKI_SETUP_FIELDS,
  LOKI_SIGN_IN_DETAIL,
  type LokiFields,
  lokiConnectFailure,
  lokiFieldsOf,
  lokiSetupEmpty,
  notSetUp,
  OTEL_SETUP_FIELDS,
  parkedStatusOf,
  probeGrafana,
  type Reading,
} from './log-setups';
import {
  MICROSOFT_365,
  type Microsoft365Cli,
  Microsoft365Down,
  type MicrosoftApp,
  microsoftTokenEnv,
  microsoftTokenRoot,
} from './microsoft-365';
import { NEW_RELIC_KEY } from './new-relic-api';
import { NEW_RELIC_SERVER } from './new-relic-mcp';
import { PROGRAM_INSTALLER, type ProgramInstaller } from './program-installer';

type Row = typeof connectors.$inferSelect;

/** A sign-in that has not let go this long after a stop is left; the process exit ends it. */
const STOP_WAIT_MS = 5_000;

/** A connected Connector is checked again on a list read when its last check is older than this. */
const RECHECK_AFTER_MS = 10 * 60_000;

@Injectable()
export class ConnectorsService implements OnModuleDestroy {
  private readonly logger = new Logger('connectors');
  /** Sign-ins waiting on the operator, by Connector, with what the browser step needs. */
  private readonly signIns = new Map<ConnectorId, AbortController>();
  private readonly prompts = new Map<ConnectorId, SignInPrompt>();
  private readonly rechecking = new Set<ConnectorId>();
  /** Checks begun so far: a check's place in this count is when it started. */
  private checksStarted = 0;
  /** The check whose reading each Connector's row holds: when it started, and when it recorded. */
  private readonly checkHeld = new Map<ConnectorId, { order: number; at: string }>();
  /** Every sign-in still running, stopped or not: shutdown waits for them to let go of the store. */
  private readonly running = new Set<Promise<void>>();
  /** Connectors signed in that wait on the operator's choice of a data source or an account. */
  private readonly picks = new Map<ConnectorId, 'data source' | 'account'>();
  /** The last Signed-in check of a Connector read through its own CLI or the console's sign-in, not an MCP server. */
  private readonly checks = new Map<ConnectorId, SignedInCheck>();
  private stopping = false;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(CONNECTOR_TOOLS) private readonly tools: ConnectorTools,
    @Inject(GOOGLE_AUTH) private readonly google: GoogleAuth,
    @Inject(McpServersService) private readonly mcp: McpServersService,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(HostedServers) private readonly hosted: HostedServers,
    @Inject(FOLDER_PICKER) private readonly picker: FolderPicker,
    @Inject(MICROSOFT_365) private readonly microsoft365: Microsoft365Cli,
    @Inject(PROGRAM_INSTALLER) private readonly programs: ProgramInstaller,
    @Inject(StartupRecovery) recovery: StartupRecovery,
  ) {
    recovery.register('remove retired log source Keychain items', () => this.dropRetiredKeys());
    recovery.register('remove the CloudWatch MCP server earlier releases registered', () =>
      this.dropEarlierCloudWatch().catch((error) => {
        this.logger.warn(`could not remove the earlier ${EARLIER_CLOUDWATCH} server: ${String(error)}`);
      }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    for (const signIn of this.signIns.values()) signIn.abort();
    this.mcp.abortInFlight();
    await bounded(Promise.allSettled(this.running), STOP_WAIT_MS);
  }

  async list(): Promise<{ data: Connector[]; meta: { next_cursor: null } }> {
    await this.follow();
    const rows = this.rows();
    // A Connector reached through its MCP server follows the kept readings (`follow`) and is read when opened (Check).
    const stale = rows.filter(
      (row) => row.status !== HealthStatus.Off && !SERVER_ONLY.includes(row.id) && isStale(row.lastCheckedAt),
    );
    for (const row of stale) void this.recheck(row.id);
    return { data: await Promise.all(rows.map((row) => this.view(row))), meta: { next_cursor: null } };
  }

  async get(id: ConnectorId): Promise<Connector> {
    return this.view(this.row(id));
  }

  /** Refuses an action whose Connector is not connected and healthy; nothing is started. */
  require(id: ConnectorId): void {
    const row = this.row(id);
    if (row.status !== HealthStatus.Ok) {
      throw new ApiError(409, ErrorCode.ConnectorNotConnected, `${CONNECTOR_NAMES[id]} is not connected`);
    }
  }

  /** Blank fields keep their value; a bad value names the fields and saves nothing. */
  async update(id: ConnectorId, changes: Record<string, unknown>): Promise<Connector> {
    // The held header names the user: the URL and the username change only with a Connect.
    if (id === ConnectorId.Jenkins) throw validationFailed('the Jenkins URL and username change through Connect');
    if (id === ConnectorId.Aws) throw validationFailed('the AWS profile, regions and switch change through Connect');
    if (id === ConnectorId.AzureDevOps) {
      throw validationFailed('the Azure DevOps organization and sign-in change through Connect');
    }
    // The registered server runs in the account's mode: the two change together, when a sign-in lands.
    if (id === ConnectorId.Outlook) throw validationFailed("Outlook's account changes through Connect");
    const row = this.row(id);
    const before = JSON.parse(row.config) as Record<string, unknown>;
    const merged = mergeConfig(before, changes);
    const parsed = connectorConfigSchemas[id].safeParse(merged);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'config'))];
      throw validationFailed(`invalid config: ${fields.join(', ')}`);
    }
    if (id === ConnectorId.CloudWatchLogs) {
      const next = parsed.data as CloudWatchConfig;
      assertUniqueServices(next.log_groups);
    }
    if (id === ConnectorId.LokiLogs) {
      const next = parsed.data as LokiLogsConfig;
      for (const url of [next.url, next.parked.url]) if (url !== '') assertLokiAddress(url);
    }
    this.store.write((tx) => {
      tx.update(connectors)
        .set({ config: JSON.stringify(parsed.data) })
        .where(eq(connectors.id, id))
        .run();
    });
    if (id === ConnectorId.CloudWatchLogs && row.status === HealthStatus.Ok) {
      const next = parsed.data as CloudWatchConfig;
      if (next.profile !== before.profile || next.region !== before.region) await this.check(id);
    }
    // The operator edited the parked setup: it is read again for its own status, and nothing else is touched.
    if ((id === ConnectorId.LokiLogs || id === ConnectorId.OtelLogs) && 'parked' in changes) await this.checkParked(id);
    return this.get(id);
  }

  /**
   * Makes `setup` the active one of Loki logs or OpenTelemetry logs: the Connector's own setup fields and the parked ones
   * swap places, and the status is read again for the new setup. No Service, Alert, Scan or secret is touched.
   */
  async switchSetup(id: ConnectorId, setup: LogSetup): Promise<Connector> {
    if (id !== ConnectorId.OtelLogs && id !== ConnectorId.LokiLogs) {
      throw validationFailed(`${CONNECTOR_NAMES[id]} has no Local and Prod setups`);
    }
    const config: Record<string, unknown> = connectorConfigSchemas[id].parse(JSON.parse(this.row(id).config));
    if (config.active_setup === setup) return this.get(id);
    const running = this.store.db
      .select({ id: scans.id })
      .from(scans)
      .where(and(eq(scans.connector, id), eq(scans.status, ScanStatus.Running)))
      .get();
    if (running) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `A Scan of ${CONNECTOR_NAMES[id]} is running: let it end, then switch`,
      );
    }
    const fields = id === ConnectorId.OtelLogs ? OTEL_SETUP_FIELDS : LOKI_SETUP_FIELDS;
    const row = this.row(id);
    // The setup leaving the Monitor keeps the status it had, and the one coming in is read again.
    const outgoing = {
      ...Object.fromEntries(fields.map((field) => [field, config[field]])),
      ...parkedStatusOf(
        { status: row.status, detail: row.statusDetail, accountLabel: null, login: null },
        row.lastCheckedAt,
      ),
    };
    const {
      status: _status,
      status_detail: _detail,
      checked_at: _at,
      ...incoming
    } = config.parked as Record<string, unknown>;
    const saved = connectorConfigSchemas[id].parse({ ...config, ...incoming, active_setup: setup, parked: outgoing });
    this.store.write((tx) => {
      tx.update(connectors)
        .set({ config: JSON.stringify(saved) })
        .where(eq(connectors.id, id))
        .run();
    });
    this.picks.delete(id);
    if ('folder' in saved ? saved.folder === '' : lokiSetupEmpty(saved)) {
      this.record(id, notSetUp(setup));
    } else {
      // Grafana Cloud's server for the agent is registered once the sign-in is there, for the setup that reads it.
      if (id === ConnectorId.LokiLogs && 'route' in saved && saved.route === 'grafana_cloud') {
        if (await this.hosted.grafanaSignIn.signedIn()) {
          await this.mcp.ensureRegistered(CONNECTOR_SERVERS[id] as McpSpec).catch((error) => {
            this.logger.warn(`could not register ${CONNECTOR_SERVERS[id]?.name}: ${String(error)}`);
          });
        }
      }
      await this.check(id);
    }
    return this.get(id);
  }

  /** The log groups the profile sees in the region, for the picker; the Connector's own when none are given. */
  async cloudWatchLogGroups(chosen: { profile?: string; region?: string }): Promise<string[]> {
    const stored = cloudWatchLogsConfig(this.store.db);
    const profile = chosen.profile?.trim() || stored.profile;
    const region = chosen.region?.trim() || stored.region;
    if (profile === '' || region === '') throw validationFailed('an AWS profile and a region are required');
    this.assertAwsNames(profile, region);
    await this.requireTools(['aws']);
    return this.tools.awsLogGroups(profile, region);
  }

  /**
   * Starts the provider's own browser sign-in and answers at once. `sign_in` holds what the browser step needs until it
   * ends; `connection.checked` reports each change and the result.
   */
  async connect(id: ConnectorId, input: ConnectInput = {}): Promise<void> {
    // The Log folder has no sign-in: choosing it connects, or is refused, before this answers.
    if (id === ConnectorId.OtelLogs) return this.chooseFolder(input.folder, input.setup);
    // A key-only Connector's key is required: without one nothing starts. Reconnect may leave it out to use the one held.
    if (id === ConnectorId.Jenkins) await this.jenkinsSetup(input);
    else if (id === ConnectorId.AzureDevOps) await this.azureDevOpsSetup(input);
    else if (KEYED.includes(id) && (input.api_key !== undefined || (await this.heldKey(id)) === null))
      pastedKey(id, input);
    // A Loki at an address, its own or behind a self-hosted Grafana, is read before this answers: no sign-in to wait on.
    const parked = id === ConnectorId.LokiLogs ? this.parkedTarget(id, input.setup) : null;
    if (id === ConnectorId.LokiLogs) {
      const route = this.lokiRouteOf(input);
      if (route === 'direct') return this.connectLokiDirect(input, parked);
      if (route === 'grafana_url') return this.connectGrafanaUrl(input, parked);
    }
    // A User API key replaces any sign-in waiting or held, and finishes before this answers.
    if (id === ConnectorId.NewRelicLogs && input.api_key !== undefined)
      return this.connectWithKey(input.api_key, input);
    // A pick made while the key route is in use finishes with the stored key.
    if (id === ConnectorId.NewRelicLogs && input.account_id && newRelicLogsConfig(this.store.db).route === 'key') {
      return this.pickWithKey(input);
    }
    // A second Connect during the wait of an AWS profile's or a log source's sign-in changes nothing.
    if (ONE_SIGN_IN.includes(id) && this.signIns.has(id)) return;
    if (id === ConnectorId.LokiLogs || id === ConnectorId.NewRelicLogs)
      await this.prepareHosted(id, input, parked !== null);
    if (id === ConnectorId.Slack) await this.prepareSlack(input);
    // A profile that is already signed in connects before this answers; any other waits on its sign-in below.
    if (id === ConnectorId.CloudWatchLogs && (await this.prepareCloudWatch(input))) return;
    if (id === ConnectorId.Aws && (await this.prepareAws(input))) return;
    if (microsoftApp(id) !== null) await this.requireTools(['npx']);
    this.signIns.get(id)?.abort();
    const abort = new AbortController();
    this.signIns.set(id, abort);
    this.prompt(id, { code: null, url: null });
    const run = this.signIn(id, abort.signal, input, parked)
      .catch((error) => {
        if (!abort.signal.aborted) this.fail(id, error, parked);
      })
      .finally(() => {
        this.running.delete(run);
        if (this.signIns.get(id) !== abort) return;
        this.signIns.delete(id);
        this.prompts.delete(id);
        if (!this.stopping) this.announce(id);
      });
    this.running.add(run);
  }

  /**
   * The code and the page of `id`'s sign-in, for a Session to show: both for a device code sign-in, the page or a code
   * for any other. Null when the sign-in ends, or `waitMs` passes, first.
   */
  async signInPrompt(id: ConnectorId, waitMs: number): Promise<SignInPrompt | null> {
    const until = Date.now() + waitMs;
    for (;;) {
      const prompt = this.prompts.get(id);
      const shown = DEVICE_CODE.includes(id)
        ? prompt?.code != null && prompt.url !== null
        : prompt?.code != null || prompt?.url != null;
      if (prompt && shown) return prompt;
      if (!this.signIns.has(id) || Date.now() >= until) return null;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Cancel: stops a sign-in still waiting on the browser, and the Connector keeps the status it had before Connect.
   * With no sign-in under way it answers with the Connector as it is.
   */
  cancelSignIn(id: ConnectorId): Promise<Connector> {
    const abort = this.signIns.get(id);
    if (abort) {
      abort.abort();
      this.signIns.delete(id);
      this.prompts.delete(id);
      this.announce(id);
    }
    return this.get(id);
  }

  async check(id: ConnectorId): Promise<ConnectorCheck> {
    const order = ++this.checksStarted;
    const started = new Date().toISOString();
    const row = this.row(id);
    const reading = await this.read(id, row).catch((error): Reading => unreachable(error));
    const now = this.row(id);
    // A check's reading is as new as its start. One that started later and is already recorded wins; one that started
    // earlier and finished later loses to this one. Anything else recorded since this check started, such as a sign-in
    // that ended meanwhile, wins over this reading.
    const held = this.checkHeld.get(id);
    const at = now.lastCheckedAt;
    if (at !== null && (held !== undefined && held.at === at ? held.order > order : at > started)) {
      return {
        status: now.status,
        status_detail: now.statusDetail,
        account_label: now.accountLabel,
        login: now.login,
        last_checked_at: at,
      };
    }
    const checked = this.record(id, reading);
    this.checkHeld.set(id, { order, at: checked.last_checked_at });
    return checked;
  }

  /** Clears what the console stored. The CLIs stay signed in for the operator's terminal. */
  async disconnect(id: ConnectorId): Promise<Connector> {
    const signedOutThere = await this.stopUsing(id);
    const server = CONNECTOR_SERVERS[id];
    // Google takes its access back first; a Google that does not answer does not keep the operator from disconnecting.
    // Google ties the grant to the account and the client, so while another Google Connector uses the same account,
    // revoking would sign that one out too.
    if (server && isGoogleConnector(id) && !this.accountInUseElsewhere(id)) {
      const token = (await this.mcp.envOf(server.name))[GOOGLE_ENV.refreshToken];
      if (token) await this.google.revoke(token).catch(() => {});
    }
    // A Loki read at an address has no MCP server: the one registered is the other setup's Grafana Cloud.
    const atAddress = id === ConnectorId.LokiLogs && lokiLogsConfig(this.store.db).route !== 'grafana_cloud';
    if (server && !atAddress && !this.sharedServer(id, server.name)) {
      const found = await this.mcp.find(server.name);
      // A read of the list that no longer holds the server means it is already gone: Disconnect goes on.
      if (found?.registered) await this.mcp.remove(server.name).catch(ignoreMissing);
    }
    // As at start, an earlier server that will not go is no reason to keep the Connector connected.
    if (id === ConnectorId.CloudWatchLogs) await this.dropEarlierCloudWatch().catch(() => {});
    // The active setup's secret leaves with it, the console's own Grafana sign-in or the token of a direct Loki; the other
    // setup keeps its own. New Relic's sign-in belongs to Claude Code and goes with the server.
    if (id === ConnectorId.LokiLogs) {
      await this.keychain.delete(atAddress ? lokiTokenKey(lokiLogsConfig(this.store.db).active_setup) : LOKI_OAUTH_KEY);
    }
    // The New Relic User API key leaves with it, and the next Connect starts on the MCP route again.
    if (id === ConnectorId.NewRelicLogs) {
      await this.keychain.delete(NEW_RELIC_KEY);
      await this.update(id, { route: 'mcp' });
    }
    if (id === ConnectorId.Jenkins || id === ConnectorId.Aws || id === ConnectorId.AzureDevOps) {
      this.setConfig(id, DEFAULT_CONNECTOR_CONFIG[id]);
    }
    this.setOff(id, signedOutThere);
    return this.get(id);
  }

  /**
   * Delete: everything the console keeps for the Connector goes, back to a fresh Connect. Its MCP server leaves every
   * folder with Claude Code's sign-in there and the console's Keychain items for it, unless another connected Connector
   * rides it; its own Keychain items go, its config returns to the defaults, and its check history goes. Nothing is
   * revoked at the service, and the CLIs stay signed in for the operator's terminal.
   */
  async delete(id: ConnectorId): Promise<Connector> {
    const signedOutThere = await this.stopUsing(id);
    const server = CONNECTOR_SERVERS[id];
    if (server && !this.sharedServer(id, server.name)) {
      // The sign-in already stopped: a server that would not go leaves the Connector off with its settings kept.
      await this.mcp.purge(server.name).catch((error: unknown) => {
        this.setOff(id, signedOutThere);
        throw error;
      });
    }
    if (id === ConnectorId.CloudWatchLogs) await this.dropEarlierCloudWatch().catch(() => {});
    for (const key of OWN_KEYS[id] ?? []) await this.keychain.delete(key);
    this.store.write((tx) => {
      tx.update(connectors)
        .set({ config: JSON.stringify(DEFAULT_CONNECTOR_CONFIG[id]), lastCheckedAt: null })
        .where(eq(connectors.id, id))
        .run();
      tx.delete(healthChecks)
        .where(and(eq(healthChecks.target, CheckTarget.Connector), eq(healthChecks.targetId, id)))
        .run();
    });
    this.setOff(id, signedOutThere);
    return this.get(id);
  }

  /**
   * What Disconnect and Delete both do first: a sign-in still waiting stops, and Outlook's or Teams's server signs out on
   * this machine. False when that sign-out failed.
   */
  private async stopUsing(id: ConnectorId): Promise<boolean> {
    this.signIns.get(id)?.abort();
    // Dropped now, not when the stopped sign-in settles: a Connect on another Google Connector must not be refused for it.
    this.signIns.delete(id);
    this.prompts.delete(id);
    // The server's own saved sign-in goes first; one that will not go does not keep the operator from disconnecting.
    const app = microsoftApp(id);
    return (
      app === null ||
      this.microsoft365.logout(app, this.microsoftAccount(id)).then(
        () => true,
        () => false,
      )
    );
  }

  /** The Connector reads off, with no account and no check; an Outlook or Teams sign-out that failed says so. */
  private setOff(id: ConnectorId, signedOutThere: boolean): void {
    this.picks.delete(id);
    this.checks.delete(id);
    this.store.write((tx) => {
      tx.update(connectors)
        .set({
          status: HealthStatus.Off,
          statusDetail: signedOutThere ? null : signInKept(id),
          accountLabel: null,
          login: null,
        })
        .where(eq(connectors.id, id))
        .run();
    });
  }

  /** Throws `tool_missing` for the first of `commands` not on the PATH. The console installs neither. */
  private async requireTools(commands: (keyof typeof INSTALL)[]): Promise<void> {
    for (const command of commands) {
      if (!(await this.tools.installed(command))) {
        throw new ApiError(422, ErrorCode.ToolMissing, missingToolMessage(command));
      }
    }
  }

  private assertAwsNames(profile: string, region: string): void {
    const parsed = connectorConfigSchemas[ConnectorId.CloudWatchLogs]
      .pick({ profile: true, region: true })
      .safeParse({ profile, region });
    if (!parsed.success) throw validationFailed('invalid AWS profile or region');
  }

  /** Throws `log_group_not_found` naming the first picked group the profile does not see. */
  private async assertGroupsExist(profile: string, region: string, picked: LogGroupPick[]): Promise<void> {
    if (picked.length === 0) return;
    const have = new Set(await this.tools.awsLogGroups(profile, region));
    const gone = picked.find((group) => !have.has(group.name));
    if (gone) throw new ApiError(422, ErrorCode.LogGroupNotFound, `Log group ${gone.name} was not found in ${region}`);
  }

  /** Removes the `cloudwatch` server earlier releases registered; a server of that name the operator added stays. */
  private dropEarlierCloudWatch(): Promise<void> {
    return this.mcp.unregisterRetired(EARLIER_CLOUDWATCH, (line) => EARLIER_CLOUDWATCH_COMMAND.test(line));
  }

  /**
   * Stores the pane's profile, region and groups after the checks that need no sign-in, and connects at once when the
   * profile is already signed in. True when connected; false leaves the sign-in to Connect.
   */
  private async prepareCloudWatch(input: ConnectInput): Promise<boolean> {
    await this.requireTools(['aws']);
    const stored = cloudWatchLogsConfig(this.store.db);
    // With no profile on this machine, the sign-in creates `default`.
    const profile = input.profile?.trim() || stored.profile || 'default';
    const region =
      input.region?.trim() ||
      stored.region ||
      (await this.tools.awsProfiles()).find((found) => found.name === profile)?.region ||
      '';
    if (region === '') throw validationFailed('an AWS region is required');
    this.assertAwsNames(profile, region);
    const picked = input.log_groups ?? stored.log_groups;
    assertUniqueServices(picked);
    const signedIn = await this.tools.awsSignedIn(profile);
    if (signedIn) await this.assertGroupsExist(profile, region, picked);
    else if (!(await this.tools.awsIsSso(profile))) await this.assertLoginCli();
    await this.update(ConnectorId.CloudWatchLogs, { profile, region, log_groups: picked });
    if (!signedIn) return false;
    this.record(ConnectorId.CloudWatchLogs, cloudWatchReading(profile));
    return true;
  }

  /**
   * Stores the AWS pane's profile, regions and switch once the checks that need no sign-in pass, and connects at once
   * when the profile is already signed in. True when connected; false leaves the sign-in to Connect. A field left out
   * keeps its stored value; with none stored the regions come from the profile (see `defaultServerRegion`).
   */
  private async prepareAws(input: ConnectInput): Promise<boolean> {
    await this.requireTools(['aws', 'uvx']);
    const stored = this.awsConfig();
    const profile = input.profile?.trim() || stored.profile;
    if (profile === '') throw validationFailed('an AWS profile is required');
    const listed = (await this.tools.awsProfiles()).find((found) => found.name === profile);
    if (!listed) throw validationFailed(`the AWS CLI lists no profile ${profile}`);
    const sameProfile = profile === stored.profile;
    const region = input.region?.trim() || (sameProfile ? stored.region : '') || listed.region || '';
    if (region === '') throw validationFailed('an AWS region is required');
    const serverRegion =
      input.server_region?.trim() ||
      (sameProfile && region === stored.region ? stored.server_region : '') ||
      defaultServerRegion(region);
    const parsed = connectorConfigSchemas[ConnectorId.Aws].safeParse({
      profile,
      server_region: serverRegion,
      region,
      allow_writes: input.allow_writes ?? stored.allow_writes,
    });
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
      throw validationFailed(`invalid ${fields.join(', ')}`);
    }
    const identity = await this.tools.awsIdentity(profile);
    if (identity === null && !(await this.tools.awsIsSso(profile))) await this.assertLoginCli();
    this.setConfig(ConnectorId.Aws, parsed.data);
    if (identity === null) return false;
    await this.registerAws(parsed.data);
    this.record(ConnectorId.Aws, awsReading(identity));
    return true;
  }

  /** Registers AWS's proxy with the Connector's profile, regions and switch; again, in place, when any changed. */
  private async registerAws(config: AwsConfig): Promise<void> {
    const server = awsServer(config);
    const proxy = (CONNECTOR_SERVERS[ConnectorId.Aws] as McpSpec).target;
    const found = await this.mcp.find(server.name);
    // A server of this name that is not AWS's proxy is the operator's own: never replaced.
    if (found?.registered && !found.target.startsWith(`${proxy} `)) {
      throw new ApiError(409, ErrorCode.Duplicate, `${server.name} is already used`);
    }
    if (found?.registered && found.target !== server.target) {
      await this.mcp.remove(server.name).catch(ignoreMissing);
      await this.mcp.settled();
    }
    await this.mcp.ensureRegistered(server);
  }

  /** The kind of Microsoft account the Connector signs in with: Outlook's choice; Teams is always `work`. */
  private microsoftAccount(id: ConnectorId): MicrosoftAccount {
    if (id !== ConnectorId.Outlook) return 'work';
    return connectorConfigSchemas[ConnectorId.Outlook].parse(JSON.parse(this.row(id).config)).account;
  }

  /**
   * Registers Softeria's server for the app in the account's mode, again, in place, when the mode changed. Registering
   * turns a server the operator turned off back on. The env names the app's own token files.
   */
  private async registerMicrosoft(
    id: ConnectorId.Outlook | ConnectorId.Teams,
    account: MicrosoftAccount,
  ): Promise<void> {
    const server = microsoftServer(id, account);
    const found = await this.mcp.find(server.name);
    if (found?.registered && found.target !== server.target) {
      await this.mcp.remove(server.name).catch(ignoreMissing);
      await this.mcp.settled();
    }
    await this.mcp.ensureRegistered(server, microsoftTokenEnv(microsoftApp(id) as MicrosoftApp));
  }

  private awsConfig(): AwsConfig {
    return connectorConfigSchemas[ConnectorId.Aws].parse(JSON.parse(this.row(ConnectorId.Aws).config));
  }

  /**
   * Loki and New Relic: stores the Region, and refuses what could not finish. A pick needs the sign-in it chooses from,
   * and a sign-in that waits on a choice is answered with `pick_required` until one comes.
   */
  private async prepareHosted(
    id: ConnectorId.LokiLogs | ConnectorId.NewRelicLogs,
    input: ConnectInput,
    forParked: boolean,
  ): Promise<void> {
    if (id === ConnectorId.NewRelicLogs && input.region !== undefined) {
      await this.update(id, { region: this.assertRegion(input.region) });
    }
    const pick = id === ConnectorId.LokiLogs ? input.datasource_uid : input.account_id;
    if (pick === undefined || pick === '') {
      const waiting = forParked ? undefined : this.picks.get(id);
      if (waiting) throw new ApiError(409, ErrorCode.PickRequired, `Choose a ${waiting} to finish connecting`);
      return;
    }
    // The pick is checked against what the sign-in reads now, before Connect answers.
    const options = id === ConnectorId.LokiLogs ? await this.lokiDatasources() : await this.newRelicAccountList();
    if (!options.some((option) => option.id === pick)) {
      throw invalidConfig(
        `${pick} is not a ${id === ConnectorId.LokiLogs ? 'data source' : 'account'} this sign-in can read`,
      );
    }
  }

  /** Keeps the Slack app the sign-in goes through, and your own app's client ID, before the sign-in starts. */
  private async prepareSlack(input: ConnectInput): Promise<void> {
    const { slack_app, client_id } = input;
    if (slack_app === undefined && client_id === undefined) return;
    await this.update(ConnectorId.Slack, {
      ...(slack_app === undefined ? {} : { slack_app }),
      ...(client_id === undefined ? {} : { client_id }),
    });
  }

  /** The New Relic Region asked for, or undefined when none; 422 for any other value. */
  private assertRegion(region: string | undefined): (typeof NEW_RELIC_REGIONS)[number] | undefined {
    if (region === undefined) return undefined;
    const found = NEW_RELIC_REGIONS.find((one) => one === region);
    if (found === undefined) throw invalidConfig(`region must be one of ${NEW_RELIC_REGIONS.join(', ')}`);
    return found;
  }

  /**
   * Loki at its own address: reads `/ready` and the labels with the tenant and token, keeps the address and tenant in the
   * setup, and the token in the Keychain under the setup's own key. A field left out keeps its stored value. For the
   * active setup nothing is stored when the read fails; for `parked`, a setup that is not active, the values are kept and
   * the setup's own status says why it fails.
   */
  private async connectLokiDirect(input: ConnectInput, parked: LogSetup | null): Promise<void> {
    const id = ConnectorId.LokiLogs;
    const config = lokiLogsConfig(this.store.db);
    const setup = parked ?? config.active_setup;
    const stored = lokiFieldsOf(config, setup);
    const address = assertLokiAddress(input.url ?? stored.url);
    const orgId = input.org_id ?? stored.org_id;
    const fields = { route: 'direct' as const, url: address, org_id: orgId, datasource_uid: stored.datasource_uid };
    const api = await this.hosted.lokiApi(fields, setup, input.token ?? (await this.hosted.lokiToken(setup)));
    let reading: Reading = { status: HealthStatus.Ok, detail: null, accountLabel: api.host, login: null };
    try {
      await api.check();
    } catch (error) {
      if (parked === null) throw lokiConnectFailure(error, api.who, api.host);
      reading = addressReading(error, api.who, api.host);
    }
    if (input.token !== undefined) await this.keychain.set(lokiTokenKey(setup), input.token);
    if (parked !== null) return this.saveParked(id, { route: 'direct', url: address, org_id: orgId }, reading);
    this.leaveSignIn(id);
    this.setConfig(id, { route: 'direct', url: address, org_id: orgId });
    this.record(id, reading);
  }

  /**
   * Loki behind a self-hosted Grafana: lists the Loki data sources with the service account token (required), reads the
   * Loki through the proxy, and keeps the address, data source and token (Keychain, per setup). With several data sources
   * and none picked, the setup waits on the pick. Failures are handled as for `connectLokiDirect`.
   */
  private async connectGrafanaUrl(input: ConnectInput, parked: LogSetup | null): Promise<void> {
    const id = ConnectorId.LokiLogs;
    const config = lokiLogsConfig(this.store.db);
    const setup = parked ?? config.active_setup;
    const stored = lokiFieldsOf(config, setup);
    const url = assertLokiAddress(input.url ?? (stored.route === 'grafana_url' ? stored.url : ''));
    const token = input.token ?? (await this.hosted.lokiToken(setup));
    if (token === null) throw validationFailed('a service account token is required');
    const host = new URL(url).host;
    const storedUid = stored.route === 'grafana_url' ? stored.datasource_uid : '';
    let reading: Reading;
    let uid = input.datasource_uid || storedUid;
    try {
      const chosen = await probeGrafana(
        this.hosted,
        this.hosted.grafanaApi(url, token),
        { url, org_id: '' },
        setup,
        token,
        { asked: input.datasource_uid || undefined, stored: storedUid },
      );
      uid = chosen?.uid ?? '';
      reading = chosen
        ? { status: HealthStatus.Ok, detail: null, accountLabel: chosen.name, login: null }
        : { status: HealthStatus.Auth, detail: LOKI_PICK_DETAIL, accountLabel: null, login: null };
    } catch (error) {
      if (parked === null) throw lokiConnectFailure(error, 'Grafana', host);
      reading = addressReading(error, 'Grafana', host);
    }
    if (input.token !== undefined) await this.keychain.set(lokiTokenKey(setup), input.token);
    const fields = { route: 'grafana_url', url, org_id: '', datasource_uid: uid };
    if (parked !== null) return this.saveParked(id, fields, reading);
    this.leaveSignIn(id);
    this.setConfig(id, fields);
    this.record(id, reading);
  }

  /** A Connect with an address ends any sign-in waiting or pick the Connector held. */
  private leaveSignIn(id: ConnectorId): void {
    this.signIns.get(id)?.abort();
    this.signIns.delete(id);
    this.prompts.delete(id);
    this.picks.delete(id);
  }

  /** Stores `fields` in the Connector's config as they are, a blank one included, after the schema accepts the whole. */
  private setConfig(id: ConnectorId, fields: Record<string, unknown>): void {
    const merged = { ...JSON.parse(this.row(id).config), ...fields };
    const config = JSON.stringify(connectorConfigSchemas[id].parse(merged));
    this.store.write((tx) => {
      tx.update(connectors).set({ config }).where(eq(connectors.id, id)).run();
    });
  }

  /**
   * Connects the Log folder of `setup` (the active one when left out): `folder`, or the one kept from before. The active
   * setup is refused with `folder_not_found` and nothing stored; a parked one keeps the folder and its status says why not.
   */
  private async chooseFolder(chosen: string | undefined, setup: LogSetup | undefined): Promise<void> {
    const config = otelLogsConfig(this.store.db);
    const parked = setup === undefined || setup === config.active_setup ? null : setup;
    const folder = (chosen ?? (parked === null ? config.folder : config.parked.folder)).trim();
    if (folder === '') throw validationFailed('a Log folder is required');
    if (!path.isAbsolute(folder)) throw validationFailed('the Log folder must be an absolute path');
    const reading = await folderReading(folder);
    if (parked !== null) return this.saveParked(ConnectorId.OtelLogs, { folder }, reading);
    if (reading.status !== HealthStatus.Ok) {
      throw new ApiError(422, ErrorCode.FolderNotFound, reading.detail ?? 'Folder not found');
    }
    await this.update(ConnectorId.OtelLogs, { folder });
    this.record(ConnectorId.OtelLogs, reading);
  }

  private accountInUseElsewhere(id: ConnectorId): boolean {
    const login = this.row(id).login;
    return (
      login !== null &&
      this.rows().some(
        (row) => row.id !== id && isGoogleConnector(row.id) && row.status !== HealthStatus.Off && row.login === login,
      )
    );
  }

  /**
   * The `Bearer <key>` a connected key-only Connector's server holds in the Keychain; `null` with none, or once the
   * Connector is off: a Disconnect's removal may still be deleting it.
   */
  private async heldKey(id: ConnectorId): Promise<string | null> {
    const server = CONNECTOR_SERVERS[id];
    if (!server || this.row(id).status === HealthStatus.Off) return null;
    return (await this.mcp.envOf(server.name))[keyEnv(id)] ?? null;
  }

  /**
   * The Jenkins a Connect registers: the URL and username typed, or the ones kept, and the header from the token sent or
   * the one held. 400 `validation_failed` for a value of the wrong shape, and for no token where none is held or the
   * username changed, since the held header names the old user.
   */
  private async jenkinsSetup(input: ConnectInput): Promise<{ url: string; username: string; header: string }> {
    const stored = connectorConfigSchemas[ConnectorId.Jenkins].parse(JSON.parse(this.row(ConnectorId.Jenkins).config));
    const typed = input.url ?? stored.url;
    if (typed === '') throw validationFailed('a Jenkins URL is required');
    const url = jenkinsUrl(typed);
    const username = input.username ?? stored.username;
    if (username === '') throw validationFailed('a Jenkins username is required');
    if (username.includes(':')) throw validationFailed('a Jenkins username cannot hold a colon');
    if (input.api_key !== undefined)
      return { url, username, header: jenkinsHeader(username, pastedKey(ConnectorId.Jenkins, input)) };
    const held = await this.heldKey(ConnectorId.Jenkins);
    if (held === null) throw validationFailed('an API token is required');
    if (username !== stored.username) throw validationFailed('a new Jenkins username needs its API token');
    return { url, username, header: held };
  }

  /**
   * The Azure DevOps server a Connect registers: the organization typed or kept, the sign-in sent or kept, and on the
   * token route the variable value from the token sent or the one held. 400 `validation_failed` for a value of the
   * wrong shape, a token sent with the Microsoft sign-in, and the token route with no token sent and none held.
   */
  private async azureDevOpsSetup(
    input: ConnectInput,
  ): Promise<{ organization: string; auth: AzureDevOpsAuth; token: string | null }> {
    const id = ConnectorId.AzureDevOps;
    const stored = connectorConfigSchemas[id].parse(JSON.parse(this.row(id).config));
    const typed = input.organization ?? stored.organization;
    if (typed.trim() === '') throw validationFailed('an Azure DevOps organization is required');
    const organization = azureDevOpsOrganization(typed);
    if (organization === null) throw validationFailed('that is not an Azure DevOps organization name');
    const auth = input.auth ?? stored.auth;
    if (auth === 'interactive') {
      if (input.pat !== undefined) throw validationFailed('a personal access token goes with the token sign-in only');
      return { organization, auth, token: null };
    }
    if (input.pat !== undefined) {
      if (input.pat.length < 20)
        throw validationFailed('that is too short to be an Azure DevOps personal access token');
      // Microsoft's server takes the base64 of `<email>:<token>`, and any non-empty email.
      return { organization, auth, token: Buffer.from(`ops-console:${input.pat}`).toString('base64') };
    }
    const held =
      this.row(id).status === HealthStatus.Off
        ? null
        : ((await this.mcp.envOf(azureDevOpsServer({ organization, auth }).name))[AZURE_DEVOPS_TOKEN_ENV] ?? null);
    if (held === null) throw validationFailed('a personal access token is required');
    return { organization, auth, token: held };
  }

  private async signIn(
    id: ConnectorId,
    signal: AbortSignal,
    input: ConnectInput,
    parked: LogSetup | null,
  ): Promise<void> {
    const config = JSON.parse(this.row(id).config) as Record<string, string>;
    const onPrompt = (prompt: SignInPrompt) => {
      if (!signal.aborted) this.prompt(id, prompt);
    };
    switch (id) {
      case ConnectorId.Datadog:
        await this.tools.datadogLogin(config.site ?? 'datadoghq.com', signal, onPrompt);
        await this.landed(id, signal);
        if (signal.aborted) return;
        if (await this.tools.datadogHasMcp()) await this.mcp.ensureRegistered(CONNECTOR_SERVERS[id] as McpSpec);
        return;
      case ConnectorId.Github: {
        await this.installMissing(['gh', 'github-mcp-server']);
        await this.tools.githubLogin(signal, onPrompt);
        const token = await this.tools.githubToken();
        if (!token) throw new ApiError(409, ErrorCode.InvalidState, 'gh did not finish signing in');
        await this.landed(id, signal);
        if (signal.aborted) return;
        // The token reaches the server through the Keychain and the launcher, never Claude Code's config.
        await this.mcp.ensureRegistered(CONNECTOR_SERVERS[id] as McpSpec, { GITHUB_PERSONAL_ACCESS_TOKEN: token });
        return;
      }
      case ConnectorId.Gitlab: {
        const host = config.host ?? 'gitlab.com';
        await this.installMissing(['glab']);
        // `glab` asks to confirm before signing in again, with no flag to skip it.
        const known = await this.tools.gitlabUser(host);
        if (known !== null) {
          // The read that decided to skip the sign-in already has the login.
          return this.landed(id, signal, {
            status: HealthStatus.Ok,
            detail: null,
            accountLabel: config.host ?? null,
            login: known,
          });
        }
        await this.tools.gitlabLogin(host, signal, onPrompt);
        break;
      }
      case ConnectorId.Bitbucket: {
        // The Atlassian server lets the agent open pull requests; `bkt` reads them with no model turn.
        const server = CONNECTOR_SERVERS[id] as McpSpec;
        const added = await this.mcp.ensureRegistered(server);
        await this.mcp.authenticateAndCheck(server.name, {
          signal,
          added,
          onUrl: (url) => onPrompt({ code: null, url }),
        });
        if (signal.aborted) return;
        if (!(await this.tools.installed('bkt'))) {
          throw new ApiError(
            409,
            ErrorCode.InvalidState,
            'bkt is not installed: install it from github.com/avivsinai/bitbucket-cli, then Connect again',
          );
        }
        const known = await this.tools.bitbucketUser();
        if (known !== null) {
          return this.landed(id, signal, {
            status: HealthStatus.Ok,
            detail: null,
            accountLabel: config.workspace || known,
            login: known,
          });
        }
        await this.tools.bitbucketLogin(signal, onPrompt);
        break;
      }
      case ConnectorId.Slashdocs: {
        if (!(await this.tools.installed('slashdocs'))) {
          throw new ApiError(
            409,
            ErrorCode.InvalidState,
            'slashdocs is not installed: install the slashdocs CLI, then Connect again',
          );
        }
        // Already signed in, in the operator's terminal: nothing to open.
        const known = await this.tools.slashdocsUser();
        if (known !== null) {
          return this.landed(id, signal, {
            status: HealthStatus.Ok,
            detail: null,
            accountLabel: config.server || null,
            login: known.email,
          });
        }
        await this.tools.slashdocsLogin(config.server?.trim() || null, signal, onPrompt);
        break;
      }
      case ConnectorId.Shopify: {
        const server = CONNECTOR_SERVERS[id] as McpSpec;
        await this.mcp.ensureRegistered(server);
        const found = await this.mcp.checkOne(server.name);
        if (!signal.aborted) this.record(id, serverReading(found, config));
        return;
      }
      case ConnectorId.Render:
      case ConnectorId.Terraform: {
        const server = CONNECTOR_SERVERS[id] as McpSpec;
        // The key reaches the server through the Keychain and the launcher, never Claude Code's config. A key that
        // differs from the stored one registers the server again; Reconnect with none keeps the one held.
        const held = input.api_key === undefined ? await this.heldKey(id) : null;
        await this.mcp.ensureRegistered(server, { [keyEnv(id)]: held ?? `Bearer ${pastedKey(id, input)}` });
        const found = await this.mcp.checkOne(server.name);
        if (!signal.aborted) this.record(id, serverReading(found, config, true));
        return;
      }
      case ConnectorId.Jenkins: {
        const setup = await this.jenkinsSetup(input);
        // Read with no sign-in before anything is registered: a Jenkins without the plugin gets no server.
        const down = await jenkinsHealth(setup.url, signal);
        if (signal.aborted) return;
        if (down !== null) {
          this.record(id, { status: HealthStatus.Fail, detail: down, accountLabel: null, login: null });
          return;
        }
        const server = jenkinsServer(setup.url);
        // A stdio server registers again only for a new header: one at another URL goes first.
        const found = await this.mcp.find(server.name);
        if (found?.registered && found.target !== server.target) {
          await this.mcp.remove(server.name).catch(ignoreMissing);
          await this.mcp.settled();
        }
        await this.mcp.ensureRegistered(server, { [keyEnv(id)]: setup.header });
        this.setConfig(id, { url: setup.url, username: setup.username });
        const checked = await this.mcp.checkOne(server.name);
        if (!signal.aborted) this.record(id, serverReading(checked, config, true));
        return;
      }
      case ConnectorId.AzureDevOps: {
        const setup = await this.azureDevOpsSetup(input);
        const server = azureDevOpsServer(setup);
        // A stdio server registers again only for a new env: one for another organization or sign-in goes first.
        const found = await this.mcp.find(server.name);
        if (found?.registered && found.target !== server.target) {
          await this.mcp.remove(server.name).catch(ignoreMissing);
          await this.mcp.settled();
        }
        // The Microsoft sign-in is the server's own: an empty env holds nothing, and drops a token held before.
        await this.mcp.ensureRegistered(server, setup.token === null ? {} : { [AZURE_DEVOPS_TOKEN_ENV]: setup.token });
        this.setConfig(id, { organization: setup.organization, auth: setup.auth });
        const checked = await this.mcp.checkOne(server.name);
        if (!signal.aborted) this.record(id, serverReading(checked, config, true));
        return;
      }
      case ConnectorId.Outlook:
      case ConnectorId.Teams: {
        const app = microsoftApp(id) as MicrosoftApp;
        // A newly chosen account is kept once its sign-in lands, with the server moved to its mode.
        const account = (id === ConnectorId.Outlook ? input.microsoft_account : undefined) ?? this.microsoftAccount(id);
        await this.microsoft365.login(app, account, signal, onPrompt);
        if (signal.aborted) return;
        const signedIn = await this.microsoft365.verify(app, account);
        if (!signedIn.signedIn) {
          if (signedIn.down) throw new Microsoft365Down(signedIn.reason);
          throw new ApiError(409, ErrorCode.InvalidState, signInAgain(id));
        }
        await this.registerMicrosoft(id as ConnectorId.Outlook | ConnectorId.Teams, account);
        if (id === ConnectorId.Outlook) this.setConfig(id, { account });
        return this.landed(id, signal, microsoftReading(signedIn.email));
      }
      case ConnectorId.CloudWatchLogs: {
        const settings = cloudWatchLogsConfig(this.store.db);
        // An Identity Center profile signs in with `aws sso login`; any other with `aws login`.
        const kind = (await this.tools.awsIsSso(settings.profile)) ? 'sso' : 'console';
        await this.tools.awsLogin(settings.profile, settings.region, kind, signal, onPrompt);
        if (signal.aborted) return;
        if (!(await this.tools.awsSignedIn(settings.profile))) {
          throw new ApiError(409, ErrorCode.InvalidState, 'AWS did not finish signing in');
        }
        await this.assertGroupsExist(settings.profile, settings.region, settings.log_groups);
        return this.landed(id, signal, cloudWatchReading(settings.profile));
      }
      case ConnectorId.Aws: {
        const settings = this.awsConfig();
        const kind = (await this.tools.awsIsSso(settings.profile)) ? 'sso' : 'console';
        await this.tools.awsLogin(settings.profile, settings.region, kind, signal, onPrompt);
        if (signal.aborted) return;
        const identity = await this.tools.awsIdentity(settings.profile);
        if (identity === null) throw new ApiError(409, ErrorCode.InvalidState, 'AWS did not finish signing in');
        await this.registerAws(settings);
        return this.landed(id, signal, awsReading(identity));
      }
      case ConnectorId.LokiLogs:
        return this.signInLoki(signal, onPrompt, input, parked);
      case ConnectorId.NewRelicLogs:
        return this.signInNewRelic(signal, input);
      case ConnectorId.GoogleDocs:
      case ConnectorId.GoogleSheets:
      case ConnectorId.GoogleDrive:
      case ConnectorId.Gmail: {
        const client = this.google.client();
        if (client === null) {
          throw new ApiError(409, ErrorCode.InvalidState, 'Google sign-in is not set up in this build');
        }
        // Google's account chooser and consent screen, in the operator's browser; the code comes back to this machine.
        const signedIn = await this.google
          .signIn(GOOGLE_SCOPES[id] as string[], signal, (url) => {
            onPrompt({ code: null, url });
            void this.tools.openPage(url).catch(() => {
              // The page link stays in the pane.
            });
          })
          .catch((error) => {
            if (!(error instanceof GoogleSignInError)) throw error;
            throw new ApiError(
              409,
              ErrorCode.InvalidState,
              error.kind === 'timeout' ? `${CONNECTOR_NAMES[id]} ${error.message}` : error.message,
            );
          });
        if (signal.aborted) return;
        // The token reaches the bridge through the Keychain and the launcher, never a Claude config.
        await this.mcp.ensureRegistered(CONNECTOR_SERVERS[id] as McpSpec, {
          [GOOGLE_ENV.clientId]: client.clientId,
          [GOOGLE_ENV.clientSecret]: client.clientSecret,
          [GOOGLE_ENV.refreshToken]: signedIn.refreshToken,
        });
        return this.landed(id, signal, {
          status: HealthStatus.Ok,
          detail: null,
          accountLabel: signedIn.email,
          login: signedIn.email,
        });
      }
      default: {
        const server =
          id === ConnectorId.Slack
            ? { ...(CONNECTOR_SERVERS[id] as McpSpec), oauth: slackOAuthClient(slackConfig(this.row(id).config)) }
            : (CONNECTOR_SERVERS[id] as McpSpec);
        const added = await this.mcp.ensureRegistered(server);
        // A server that lets the console register gets the Daemon sign-in, whose page the pane links to.
        const found = await this.mcp.authenticateAndCheck(server.name, {
          signal,
          added,
          onUrl: (url) => onPrompt({ code: null, url }),
        });
        // The sign-in already read the server; checking again would wait for a new Probe in every account.
        if (!signal.aborted) this.record(id, serverReading(found, config));
        return;
      }
    }
    await this.landed(id, signal);
  }

  /**
   * Grafana's sign-in for the console, then the data source the Connector reads, then the stack's server for the agent.
   * For `parked`, a setup that is not active, the sign-in and the data source are kept in that setup instead, and the
   * agent's server and the Connector's own status are left alone.
   */
  private async signInLoki(
    signal: AbortSignal,
    onPrompt: (prompt: SignInPrompt) => void,
    input: ConnectInput,
    parked: LogSetup | null,
  ): Promise<void> {
    const id = ConnectorId.LokiLogs;
    const asked = input.datasource_uid || undefined;
    // A pick is made with the sign-in held, as the Connector is already signed in; any other Connect signs in again.
    if (asked === undefined || !(await this.hosted.grafanaSignIn.signedIn())) {
      await this.hosted.grafanaSignIn.signIn(signal, (url) => {
        onPrompt({ code: null, url });
        void this.tools.openPage(url).catch(() => {
          // The page link stays in the pane.
        });
      });
    }
    if (signal.aborted) return;
    const server = CONNECTOR_SERVERS[id] as McpSpec;
    const added = parked === null ? await this.mcp.ensureRegistered(server) : false;
    const sources = await this.lokiSources().catch((error) => {
      throw readFailure(error, 'Grafana');
    });
    const stored = lokiFieldsOf(lokiLogsConfig(this.store.db), parked ?? lokiLogsConfig(this.store.db).active_setup);
    if (sources.length === 0) {
      const none: Reading = {
        status: HealthStatus.Auth,
        detail: 'This Grafana stack has no Loki data source. Reconnect with a stack that has one.',
        accountLabel: null,
        login: null,
      };
      if (parked !== null) return this.landedParked(id, signal, { route: 'grafana_cloud' }, none);
      this.picks.delete(id);
      return this.landed(id, signal, none);
    }
    const chosen = this.choose(
      'data source',
      sources,
      stored.route === 'grafana_cloud' ? stored.datasource_uid : '',
      asked,
    );
    if (parked !== null) {
      const reading: Reading = chosen
        ? { status: HealthStatus.Ok, detail: null, accountLabel: chosen.name, login: null }
        : { status: HealthStatus.Auth, detail: LOKI_PICK_DETAIL, accountLabel: null, login: null };
      return this.landedParked(id, signal, { route: 'grafana_cloud', datasource_uid: chosen?.id ?? '' }, reading);
    }
    if (chosen === null) return this.landedPick(id, signal, 'data source');
    await this.update(id, { datasource_uid: chosen.id, route: 'grafana_cloud' });
    this.picks.delete(id);
    await this.landed(id, signal, { status: HealthStatus.Ok, detail: null, accountLabel: chosen.name, login: null });
    // Grafana's server for the agent signs in on its own, usually in one click; the Connector reads connected without it.
    await this.mcp.authenticateAndCheck(server.name, { signal, added }).catch((error) => {
      this.logger.warn(`the agent's sign-in to ${server.name} did not finish: ${String(error)}`);
    });
  }

  /** A sign-in for a parked setup finished: its fields and status are kept, and the drawer stops waiting. */
  private landedParked(id: ConnectorId, signal: AbortSignal, fields: Record<string, unknown>, reading: Reading): void {
    if (signal.aborted) return;
    this.prompts.delete(id);
    this.saveParked(id, fields, reading);
  }

  /** New Relic's server through Claude Code's sign-in, then the account the Connector reads. */
  private async signInNewRelic(signal: AbortSignal, input: ConnectInput): Promise<void> {
    const id = ConnectorId.NewRelicLogs;
    const { region, account_id: stored } = newRelicLogsConfig(this.store.db);
    const server = { ...(CONNECTOR_SERVERS[id] as McpSpec), target: NEW_RELIC_MCP_URLS[region] };
    const found = await this.mcp.find(server.name);
    // A server registered for another Region is registered again for this one.
    if (found?.registered && found.target !== server.target) {
      await this.mcp.remove(server.name).catch(ignoreMissing);
      await this.mcp.settled();
    }
    const added = await this.mcp.ensureRegistered(server);
    const signedIn = await this.mcp.authenticateAndCheck(server.name, { signal, added });
    if (signal.aborted) return;
    if (signedIn.status !== HealthStatus.Ok) return this.landed(id, signal, serverReading(signedIn, {}));
    const accounts = await this.newRelicAccounts('mcp', region).catch((error) => {
      if (error instanceof HostedAuthError) throw new ApiError(409, ErrorCode.InvalidState, error.message);
      throw readFailure(error, 'New Relic');
    });
    // The sign-in works: it replaces a User API key held before.
    await this.keychain.delete(NEW_RELIC_KEY);
    await this.update(id, { route: 'mcp' });
    if (accounts.length === 0) {
      this.picks.delete(id);
      return this.landed(id, signal, {
        status: HealthStatus.Auth,
        detail: 'This New Relic sign-in can read no account. Reconnect with a user that can.',
        accountLabel: null,
        login: null,
      });
    }
    const chosen = this.choose('account', accounts, stored, input.account_id || undefined);
    if (chosen === null) return this.landedPick(id, signal, 'account');
    await this.update(id, { account_id: chosen.id });
    this.picks.delete(id);
    return this.landed(id, signal, {
      status: HealthStatus.Ok,
      detail: null,
      accountLabel: accountLabelOf(chosen),
      login: null,
    });
  }

  /** The one of `options` the Connector reads: the one asked for, the only one, or the stored one still there. Null when the operator must choose. */
  private choose(
    kind: 'data source' | 'account',
    options: Pickable[],
    stored: string,
    asked: string | undefined,
  ): Pickable | null {
    if (asked !== undefined) {
      const found = options.find((option) => option.id === asked);
      if (!found) throw invalidConfig(`${asked} is not a ${kind} this sign-in can read`);
      return found;
    }
    if (options.length === 1) return options[0] ?? null;
    return options.find((option) => option.id === stored) ?? null;
  }

  /** Signed in, with several to choose from: the pane shows the picker and Connect finishes when the operator picks. */
  private landedPick(id: ConnectorId, signal: AbortSignal, kind: 'data source' | 'account'): Promise<void> {
    this.picks.set(id, kind);
    return this.landed(id, signal, {
      status: HealthStatus.Auth,
      detail: kind === 'data source' ? LOKI_PICK_DETAIL : NEW_RELIC_PICK_DETAIL,
      accountLabel: null,
      login: null,
    });
  }

  /** The Loki data sources of the stack the sign-in belongs to. Throws the hosted errors. */
  private async lokiSources(): Promise<Pickable[]> {
    const answer = await this.hosted.grafana()((tools) =>
      tools.callJson('list_datasources', { type: 'loki', limit: 100 }, datasourcesAnswer),
    );
    return answer.datasources
      .filter((source) => source.type.toLowerCase() === 'loki')
      .map(({ uid, name }) => ({ id: uid, name }));
  }

  /** The accounts the New Relic sign-in or User API key can read. Throws the hosted errors. */
  private newRelicAccounts(route: NewRelicRoute, region: (typeof NEW_RELIC_REGIONS)[number]): Promise<Pickable[]> {
    return this.hosted.newRelic(route, region)((api) => api.accounts());
  }

  /**
   * New Relic with a User API key: the key proves itself by listing accounts, then goes to the Keychain, replacing the
   * MCP server Claude Code holds, and the one account is used or the pane asks for one.
   */
  private async connectWithKey(key: string, input: ConnectInput): Promise<void> {
    const id = ConnectorId.NewRelicLogs;
    const region = this.assertRegion(input.region) ?? newRelicLogsConfig(this.store.db).region;
    const accounts = await this.hosted.newRelicAccountsOf(region, key).catch((error) => {
      if (error instanceof HostedAuthError) {
        throw invalidConfig(
          'New Relic refused the User API key. Use a User key (it starts with NRAK-) and the Region its account is in.',
        );
      }
      throw readFailure(error, 'New Relic');
    });
    await this.keychain.set(NEW_RELIC_KEY, key);
    this.signIns.get(id)?.abort();
    this.signIns.delete(id);
    this.prompts.delete(id);
    await this.update(id, { region, route: 'key' });
    const server = CONNECTOR_SERVERS[id] as McpSpec;
    if ((await this.mcp.find(server.name))?.registered) {
      await this.mcp.remove(server.name).catch(ignoreMissing);
      await this.mcp.settled();
    }
    await this.finishAccounts(accounts, input.account_id || undefined);
  }

  /** The account picked after a User API key connected: it must be one the key can read. */
  private async pickWithKey(input: ConnectInput): Promise<void> {
    const id = ConnectorId.NewRelicLogs;
    const region = this.assertRegion(input.region) ?? newRelicLogsConfig(this.store.db).region;
    const accounts = await this.newRelicAccounts('key', region).catch((error) => {
      throw pickerFailure(error, 'New Relic', 'New Relic logs');
    });
    await this.update(id, { region });
    await this.finishAccounts(accounts, input.account_id);
  }

  /** The accounts a New Relic route can read, settled: one used, several asked about, none a reason. */
  private async finishAccounts(accounts: Pickable[], asked: string | undefined): Promise<void> {
    const id = ConnectorId.NewRelicLogs;
    if (accounts.length === 0) {
      this.picks.delete(id);
      this.record(id, {
        status: HealthStatus.Auth,
        detail: 'This New Relic key can read no account. Connect with a user that can.',
        accountLabel: null,
        login: null,
      });
      return;
    }
    const chosen = this.choose('account', accounts, newRelicLogsConfig(this.store.db).account_id, asked);
    if (chosen === null) {
      this.picks.set(id, 'account');
      this.record(id, { status: HealthStatus.Auth, detail: NEW_RELIC_PICK_DETAIL, accountLabel: null, login: null });
      return;
    }
    await this.update(id, { account_id: chosen.id });
    this.picks.delete(id);
    this.record(id, { status: HealthStatus.Ok, detail: null, accountLabel: accountLabelOf(chosen), login: null });
  }

  /**
   * For the picker: the Loki data sources of the setup's Grafana, Grafana Cloud's signed-in stack or a self-hosted Grafana
   * with its stored token. `setup` is the active one when left out. 409 `invalid_state` while it cannot be listed.
   */
  async lokiDatasources(setup?: LogSetup): Promise<Pickable[]> {
    const config = lokiLogsConfig(this.store.db);
    const target = setup ?? config.active_setup;
    const fields = lokiFieldsOf(config, target);
    if (fields.route === 'grafana_url') {
      const token = await this.hosted.lokiToken(target);
      if (token === null || fields.url === '') {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          'Loki logs is not connected to a Grafana: Connect with its address and token first',
        );
      }
      const sources = await this.hosted
        .grafanaApi(fields.url, token)
        .lokiSources()
        .catch((error) => {
          if (error instanceof HostedAuthError) throw new ApiError(409, ErrorCode.InvalidState, GRAFANA_TOKEN_REFUSED);
          throw readFailure(error, 'Grafana');
        });
      return sources.map(({ uid, name }) => ({ id: uid, name }));
    }
    if (!(await this.hosted.grafanaSignIn.signedIn())) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Loki logs is not signed in');
    }
    return this.lokiSources().catch((error) => {
      throw pickerFailure(error, 'Grafana', 'Loki logs');
    });
  }

  /** For the picker: the accounts of the New Relic sign-in; 409 `invalid_state` when it is not signed in. */
  async newRelicAccountList(): Promise<Pickable[]> {
    const { region, route } = newRelicLogsConfig(this.store.db);
    if (route === 'mcp' && !(await this.mcp.find(NEW_RELIC_SERVER))?.registered) {
      throw new ApiError(409, ErrorCode.InvalidState, 'New Relic logs is not signed in');
    }
    return this.newRelicAccounts(route, region).catch((error) => {
      throw pickerFailure(error, 'New Relic', 'New Relic logs');
    });
  }

  /** For the picker: the AWS profiles on this machine. */
  async awsProfileList(): Promise<AwsProfile[]> {
    await this.requireTools(['aws']);
    return this.tools.awsProfiles();
  }

  /**
   * Adds an IAM Identity Center profile to the AWS config, for an account whose browser sign-in comes through the AWS
   * access portal: `aws login` refuses that sign-in, and Connect signs this profile in with `aws sso login`.
   */
  async addAwsSsoProfile(input: AwsSsoProfile): Promise<AwsProfile> {
    await this.requireTools(['aws']);
    if ((await this.tools.awsProfiles()).some((found) => found.name === input.profile)) {
      throw new ApiError(409, ErrorCode.Duplicate, `The AWS CLI already has a profile ${input.profile}`);
    }
    await this.tools.awsAddSsoProfile(input);
    return { name: input.profile, region: input.region };
  }

  /** The folder dialog for the Log folder: the one folder chosen, or null when the operator closes it. */
  async pickLogFolder(): Promise<string | null> {
    const [chosen] = await this.picker.pick({
      prompt: 'Choose the folder the Collector writes logs to',
      multiple: false,
    });
    return chosen ?? null;
  }

  /** A hosted server refused the sign-in during a read: the row reads needs auth, and the pane offers Reconnect. */
  needsSignIn(id: ConnectorId): void {
    this.record(id, {
      status: HealthStatus.Auth,
      detail: `${CONNECTOR_NAMES[id]} needs signing in again.`,
      accountLabel: null,
      login: null,
    });
  }

  /** Deletes the Keychain items of `RETIRED_KEYS`; one that is not there is left as it is. */
  private async dropRetiredKeys(): Promise<void> {
    for (const key of RETIRED_KEYS) {
      await this.keychain.delete(key).catch((error) => {
        this.logger.warn(`could not delete the Keychain item ${key}: ${String(error)}`);
      });
    }
  }

  /** The one wrong step of a CloudWatch Connect: an AWS CLI too old for `aws login`. */
  private async assertLoginCli(): Promise<void> {
    const version = await this.tools.awsVersion();
    if (version !== null && atLeast(version, AWS_LOGIN_VERSION)) return;
    throw new ApiError(
      409,
      ErrorCode.InvalidState,
      `AWS CLI ${version ?? '(version unknown)'} is too old for \`aws login\`: it needs ${AWS_LOGIN_VERSION}. Update it with \`brew upgrade awscli\`, then Connect again.`,
    );
  }

  /**
   * The provider's sign-in finished: the drawer stops waiting and the check records the account at once (or `proved`
   * does, when the CLI had answered before). Steps after it, such as registering the MCP server, run on; one that
   * fails records why.
   */
  private async landed(id: ConnectorId, signal: AbortSignal, proved?: Reading): Promise<void> {
    if (signal.aborted) return;
    this.prompts.delete(id);
    // A sign-in that was skipped because the CLI already answered has the account in hand: no second read.
    if (proved) this.record(id, proved);
    else await this.check(id);
  }

  /**
   * Installs each command not on the PATH: from Homebrew on macOS, where its formula has the command's name; on Linux and
   * Windows by the route Integrations uses for the same program (winget, the distribution's packages, or its own build).
   */
  private async installMissing(commands: LocalToolId[]): Promise<void> {
    const present = await Promise.all(commands.map((command) => this.tools.installed(command)));
    const missing = commands.filter((_, index) => !present[index]);
    if (missing.length === 0) return;
    if (this.programs.platform !== 'darwin') {
      for (const command of missing) {
        const route = await this.programs.route(command);
        if (route.kind === 'manual') {
          throw new ApiError(
            409,
            ErrorCode.InvalidState,
            `${command} is not installed. ${route.hint}, then Connect again`,
          );
        }
        try {
          await this.programs.install(route);
        } catch (error) {
          const why = error instanceof Error ? error.message.split('\n')[0] : 'it failed';
          throw new ApiError(502, ErrorCode.UpstreamFailed, `Installing ${command} failed: ${why}`);
        }
      }
      return;
    }
    if (!(await this.tools.installed('brew'))) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `${missing[0]} is not installed and Homebrew is missing: install Homebrew from brew.sh, then Connect again`,
      );
    }
    await this.tools.install(missing);
  }

  /** A sign-in that fails or is cancelled leaves `auth` with the reason (Behavior 6). */
  private fail(id: ConnectorId, error: unknown, parked: LogSetup | null = null): void {
    this.logger.warn(`${id} sign-in did not finish`);
    const detail = error instanceof ApiError ? error.message : 'the sign-in did not finish';
    // A sign-in for the parked setup is that setup's failure, not the Connector's.
    if (parked !== null && id === ConnectorId.LokiLogs) {
      this.saveParked(id, {}, { status: HealthStatus.Auth, detail, accountLabel: null, login: null });
      return;
    }
    // A picked group that is gone, or a server name already used, is a Connector that is down, not one that needs signing in.
    const down =
      error instanceof Microsoft365Down ||
      (error instanceof ApiError && (error.code === ErrorCode.LogGroupNotFound || error.code === ErrorCode.Duplicate));
    this.record(id, { status: down ? HealthStatus.Fail : HealthStatus.Auth, detail, accountLabel: null, login: null });
  }

  private async read(id: ConnectorId, row: Row): Promise<Reading> {
    const config = JSON.parse(row.config) as Record<string, string | null>;
    const signedOut = (detail: string): Reading => ({
      status: HealthStatus.Auth,
      detail,
      accountLabel: null,
      login: null,
    });
    const down = (detail: string): Reading => ({ status: HealthStatus.Fail, detail, accountLabel: null, login: null });
    switch (id) {
      case ConnectorId.Datadog: {
        const status = await this.tools.datadogStatus();
        this.keepCheck(id, status.signedIn, 'pup is not signed in');
        return status.signedIn
          ? { status: HealthStatus.Ok, detail: null, accountLabel: status.org ?? config.site ?? null, login: null }
          : signedOut('pup is not signed in');
      }
      case ConnectorId.OtelLogs:
        return folderReading(config.folder ?? '');
      case ConnectorId.CloudWatchLogs: {
        const profile = config.profile ?? '';
        const down = (detail: string): Reading => ({
          status: HealthStatus.Fail,
          detail,
          accountLabel: null,
          login: null,
        });
        if (!(await this.tools.installed('aws'))) return down(missingToolMessage('aws'));
        if (profile === '') return down('No AWS profile chosen');
        const signedIn = await this.tools.awsSignedIn(profile);
        this.keepCheck(id, signedIn, `the AWS profile ${profile} is not signed in`);
        if (signedIn) return cloudWatchReading(profile);
        return signedOut(
          (await this.tools.awsIsSso(profile))
            ? `The AWS session for ${profile} has expired. Connect to sign in again.`
            : signedOutDetail(profile),
        );
      }
      case ConnectorId.Aws: {
        // Who the profile is, not whether the proxy starts: a profile signed out between checks shows in the run.
        const profile = config.profile ?? '';
        if (!(await this.tools.installed('aws'))) return down(missingToolMessage('aws'));
        if (profile === '') return down('No AWS profile chosen');
        const found = await this.mcp.find((CONNECTOR_SERVERS[id] as McpSpec).name);
        if (!found?.registered) return down(`${(CONNECTOR_SERVERS[id] as McpSpec).name} is not registered`);
        if (!found.enabled) return down(`${found.name} is turned off in MCP servers`);
        const identity = await this.tools.awsIdentity(profile);
        this.keepCheck(id, identity !== null, `the AWS profile ${profile} is not signed in`);
        return identity === null ? signedOut(`The AWS profile ${profile} is signed out.`) : awsReading(identity);
      }
      case ConnectorId.Outlook:
      case ConnectorId.Teams: {
        const app = microsoftApp(id) as MicrosoftApp;
        const name = (CONNECTOR_SERVERS[id] as McpSpec).name;
        if (!(await this.tools.installed('npx'))) return down(missingToolMessage('npx'));
        const found = await this.mcp.find(name);
        if (!found?.registered) return down(`${name} is not registered`);
        if (!found.enabled) return down(`${name} is turned off in MCP servers`);
        const signedIn = await this.microsoft365.verify(app, this.microsoftAccount(id));
        // Signed in, but Graph did not answer or the sign-in was not saved: the server's own words, read `fail`.
        if (!signedIn.signedIn && signedIn.down) return down(signedIn.reason);
        this.keepCheck(id, signedIn.signedIn, signInAgain(id));
        return signedIn.signedIn ? microsoftReading(signedIn.email) : signedOut(signInAgain(id));
      }
      case ConnectorId.Jenkins: {
        const server = CONNECTOR_SERVERS[id] as McpSpec;
        const url = config.url ?? '';
        // The server is read too, so the reading the list follows agrees with this one.
        const [unhealthy, found] = await Promise.all([
          url === '' ? Promise.resolve(null) : jenkinsHealth(url),
          this.mcp.checkOne(server.name).catch(() => null),
        ]);
        if (found === null || !found.registered) {
          // A first Connect that failed registered nothing: its reason stays until the next Connect.
          if (row.status === HealthStatus.Fail && row.statusDetail) return down(row.statusDetail);
          return signedOut(`${server.name} is not registered`);
        }
        return unhealthy === null
          ? serverReading(found, config, true)
          : { ...serverReading(found, config), status: HealthStatus.Fail, detail: unhealthy };
      }
      case ConnectorId.LokiLogs: {
        const loki = lokiLogsConfig(this.store.db);
        return this.lokiReading(lokiFieldsOf(loki, loki.active_setup), loki.active_setup, row.statusDetail);
      }
      case ConnectorId.NewRelicLogs: {
        const { region, account_id: accountId, route } = newRelicLogsConfig(this.store.db);
        if (route === 'mcp' && !(await this.mcp.find(NEW_RELIC_SERVER))?.registered) {
          return signedOut(NEW_RELIC_SIGN_IN_DETAIL);
        }
        let accounts: Pickable[];
        try {
          accounts = await this.newRelicAccounts(route, region);
        } catch (error) {
          return hostedReading(error, 'New Relic');
        }
        if (accountId === '') return signedOut(NEW_RELIC_PICK_DETAIL);
        const account = accounts.find((found) => found.id === accountId);
        return account
          ? { status: HealthStatus.Ok, detail: null, accountLabel: accountLabelOf(account), login: null }
          : down('This sign-in cannot read the New Relic account any more. Reconnect to choose another.');
      }
      case ConnectorId.Github: {
        // Runs sign `gh` in with the token the Connector holds (ADR 0006): that is the one checked, when there is one.
        const token = (await this.mcp.envOf((CONNECTOR_SERVERS[id] as McpSpec).name)).GITHUB_PERSONAL_ACCESS_TOKEN;
        const login = await this.tools.githubUser(token);
        this.keepCheck(id, login !== null, 'GitHub refused the token runs use');
        return login === null
          ? signedOut(token ? 'GitHub refused the token runs use: Connect again' : 'gh is not signed in')
          : { status: HealthStatus.Ok, detail: null, accountLabel: config.org ?? login, login };
      }
      case ConnectorId.Gitlab: {
        const login = await this.tools.gitlabUser(config.host ?? 'gitlab.com');
        this.keepCheck(id, login !== null, 'glab is not signed in');
        return login === null
          ? signedOut('glab is not signed in')
          : { status: HealthStatus.Ok, detail: null, accountLabel: config.host ?? null, login };
      }
      case ConnectorId.Bitbucket: {
        const login = await this.tools.bitbucketUser({ fresh: true });
        this.keepCheck(id, login !== null, 'bkt is not signed in');
        return login === null
          ? signedOut('bkt is not signed in, or macOS did not let it read its Keychain item')
          : { status: HealthStatus.Ok, detail: null, accountLabel: config.workspace || login, login };
      }
      case ConnectorId.Slashdocs: {
        const user = await this.tools.slashdocsUser();
        return user === null
          ? signedOut('slashdocs is not signed in')
          : { status: HealthStatus.Ok, detail: null, accountLabel: config.server || null, login: user.email };
      }
      case ConnectorId.GoogleDocs:
      case ConnectorId.GoogleSheets:
      case ConnectorId.GoogleDrive:
      case ConnectorId.Gmail: {
        const token = (await this.mcp.envOf((CONNECTOR_SERVERS[id] as McpSpec).name))[GOOGLE_ENV.refreshToken];
        if (!token) return signedOut(`${CONNECTOR_NAMES[id]} needs signing in`);
        // Only a token Google refuses reads `auth`; a Google that does not answer reads `fail` (the caller's catch).
        return (await this.google.check(token))
          ? { status: HealthStatus.Ok, detail: null, accountLabel: row.accountLabel, login: row.login }
          : signedOut(`${CONNECTOR_NAMES[id]} needs signing in again`);
      }
      default: {
        const server = CONNECTOR_SERVERS[id] as McpSpec;
        const found = await this.mcp.checkOne(server.name).catch(() => null);
        if (found === null || !found.registered) return signedOut(`${server.name} is not registered`);
        return serverReading(found, config, KEYED.includes(id));
      }
    }
  }

  /** What a setup of Loki logs reads as, by the route it uses. `previous` is the detail the Connector kept. */
  private async lokiReading(fields: LokiFields, setup: LogSetup, previous: string | null): Promise<Reading> {
    if (fields.route !== 'grafana_cloud')
      return addressSetupReading(this.hosted, { ...fields, route: fields.route }, setup);
    const signedOut = (detail: string): Reading => ({
      status: HealthStatus.Auth,
      detail,
      accountLabel: null,
      login: null,
    });
    if (!(await this.hosted.grafanaSignIn.signedIn())) {
      // The self-hosted note stays until the operator signs in to Grafana Cloud.
      return signedOut(previous === LOKI_SELF_HOSTED_DETAIL ? previous : LOKI_SIGN_IN_DETAIL);
    }
    let sources: Pickable[];
    try {
      sources = await this.lokiSources();
    } catch (error) {
      if (error instanceof HostedAuthError) this.keepCheck(ConnectorId.LokiLogs, false, 'Grafana refused the sign-in');
      return hostedReading(error, 'Grafana');
    }
    // Listing the data sources is a call with the console's own sign-in.
    this.keepCheck(ConnectorId.LokiLogs, true, null);
    if (fields.datasource_uid === '') return signedOut(LOKI_PICK_DETAIL);
    const source = sources.find((found) => found.id === fields.datasource_uid);
    return source
      ? { status: HealthStatus.Ok, detail: null, accountLabel: source.name, login: null }
      : {
          status: HealthStatus.Fail,
          detail: 'The Loki data source is not in this Grafana stack any more. Reconnect to choose another.',
          accountLabel: null,
          login: null,
        };
  }

  /** The parked setup of Loki logs or OpenTelemetry logs read for its own status; the active setup is not touched. */
  private async checkParked(id: ConnectorId.LokiLogs | ConnectorId.OtelLogs): Promise<void> {
    const config = connectorConfigSchemas[id].parse(JSON.parse(this.row(id).config));
    const setup: LogSetup = config.active_setup === 'local' ? 'prod' : 'local';
    const parked = config.parked;
    const reading =
      'folder' in parked
        ? parked.folder === ''
          ? notSetUp(setup)
          : await folderReading(parked.folder)
        : lokiSetupEmpty(parked)
          ? notSetUp(setup)
          : await this.lokiReading(parked, setup, null).catch(unreachable);
    this.saveParked(id, {}, reading);
  }

  /** Keeps the fields and the status of the parked setup. Nothing else of the Connector changes. */
  private saveParked(id: ConnectorId, fields: Record<string, unknown>, reading: Reading): void {
    const config = connectorConfigSchemas[id].parse(JSON.parse(this.row(id).config)) as {
      parked: Record<string, unknown>;
    };
    this.setConfig(id, {
      parked: { ...config.parked, ...fields, ...parkedStatusOf(reading, new Date().toISOString()) },
    });
    // The pane reads both setups from the Connector: tell it to read again.
    this.announce(id);
  }

  /** The setup a Connect configures when it is not the active one; null for the active setup. */
  private parkedTarget(id: ConnectorId.LokiLogs | ConnectorId.OtelLogs, setup: LogSetup | undefined): LogSetup | null {
    const active = connectorConfigSchemas[id].parse(JSON.parse(this.row(id).config)).active_setup;
    return setup === undefined || setup === active ? null : setup;
  }

  /** The route a Loki Connect uses: the one asked for, else the stored route of that setup (an address alone means direct). */
  private lokiRouteOf(input: ConnectInput): LokiFields['route'] {
    if (input.route !== undefined) return input.route;
    const config = lokiLogsConfig(this.store.db);
    const stored = lokiFieldsOf(config, input.setup ?? config.active_setup).route;
    return input.url !== undefined && stored === 'grafana_cloud' ? 'direct' : stored;
  }

  /** A Connector whose sign-in is a CLI's or the console's own: one sign-in every Claude account uses. */
  private keepCheck(id: ConnectorId, worked: boolean, refused: string | null): void {
    this.checks.set(id, {
      result: worked ? SignedInResult.SignedIn : SignedInResult.NeedsSignIn,
      detail: worked ? null : refused,
      account: null,
      checked_at: new Date().toISOString(),
    });
  }

  /** The Signed-in check that speaks for a Connector: its server's, or its own. */
  private checkOf(id: ConnectorId, status: HealthStatus): SignedInCheck | null {
    if (status === HealthStatus.Off) return null;
    const server = CONNECTOR_SERVERS[id];
    if (SERVER_ONLY.includes(id) && server) return this.mcp.checkOf(server.name);
    return this.checks.get(id) ?? null;
  }

  private record(id: ConnectorId, reading: Reading): ConnectorCheck {
    const at = new Date().toISOString();
    this.store.write((tx, emit) => {
      tx.update(connectors)
        .set({
          status: reading.status,
          statusDetail: reading.detail,
          accountLabel: reading.accountLabel,
          login: reading.login,
          lastCheckedAt: at,
        })
        .where(eq(connectors.id, id))
        .run();
      emit('connection.checked', {
        target: CheckTarget.Connector,
        id,
        status: reading.status,
        detail: reading.detail,
        latency_ms: null,
      });
    });
    return {
      status: reading.status,
      status_detail: reading.detail,
      account_label: reading.accountLabel,
      login: reading.login,
      last_checked_at: at,
    };
  }

  /**
   * A Connector reached only through its MCP server reads as the server reads now, from the kept Probes: a server
   * that recovers or breaks moves the Connector at once instead of at its next check.
   */
  private async follow(): Promise<void> {
    const riders = this.rows().filter(
      (row) => SERVER_ONLY.includes(row.id) && row.status !== HealthStatus.Off && !this.signIns.has(row.id),
    );
    if (riders.length === 0) return;
    // The kept readings only: a list read starts no Probe.
    const servers = await this.mcp.list({ probe: false }).catch(() => null);
    for (const row of riders) {
      const found = servers?.data.find((server) => server.name === CONNECTOR_SERVERS[row.id]?.name);
      if (!found?.registered || found.status === HealthStatus.Checking) continue;
      const reading = serverReading(
        found,
        JSON.parse(row.config) as Record<string, string | null>,
        KEYED.includes(row.id),
      );
      // Jenkins's /mcp-health can fail while its MCP endpoint still answers: only its own check clears that.
      if (row.id === ConnectorId.Jenkins && row.status === HealthStatus.Fail && reading.status === HealthStatus.Ok) {
        continue;
      }
      // Same status: the stored reason stays, such as why the last sign-in failed.
      if (reading.status !== row.status) this.record(row.id, reading);
    }
  }

  private async recheck(id: ConnectorId): Promise<void> {
    // A sign-in under way records its own result.
    if (this.rechecking.has(id) || this.signIns.has(id)) return;
    this.rechecking.add(id);
    try {
      await this.check(id);
    } catch (error) {
      this.logger.warn(`checking ${id} failed: ${String(error)}`);
    } finally {
      this.rechecking.delete(id);
    }
  }

  private async view(row: Row): Promise<Connector> {
    // A row stored before the route or the Slack app existed reads with its default.
    const stored = JSON.parse(row.config) as Record<string, unknown>;
    const config: Record<string, unknown> =
      row.id === ConnectorId.NewRelicLogs
        ? { ...stored, route: stored.route ?? 'mcp' }
        : row.id === ConnectorId.Slack
          ? slackConfig(row.config)
          : row.id === ConnectorId.LokiLogs || row.id === ConnectorId.OtelLogs
            ? withSetups(row.id, stored)
            : row.id === ConnectorId.Outlook
              ? { account: 'work', ...stored }
              : stored;
    const via =
      row.id === ConnectorId.NewRelicLogs && config.route === 'key'
        ? NEW_RELIC_API_VIA
        : row.id === ConnectorId.LokiLogs && config.route === 'direct'
          ? LOKI_API_VIA
          : row.id === ConnectorId.LokiLogs && config.route === 'grafana_url'
            ? GRAFANA_API_VIA
            : row.id === ConnectorId.Slack && config.slack_app === 'own'
              ? SLACK_OWN_APP_VIA
              : row.id === ConnectorId.Aws && config.allow_writes === false
                ? `${CONNECTOR_VIA[row.id]} · read-only`
                : row.id === ConnectorId.AzureDevOps && config.auth === 'pat'
                  ? `${CONNECTOR_VIA[row.id]} · token`
                  : CONNECTOR_VIA[row.id];
    return {
      id: row.id,
      name: CONNECTOR_NAMES[row.id],
      via,
      status: row.status,
      status_detail: row.statusDetail,
      account_label: row.accountLabel,
      login: row.login,
      config,
      customized: !isDeepStrictEqual(config, DEFAULT_CONNECTOR_CONFIG[row.id]),
      last_checked_at: row.lastCheckedAt,
      sign_in: this.prompts.get(row.id) ?? null,
      pick: pickOf(row),
      check: this.checkOf(row.id, row.status),
    };
  }

  /** Keeps what the browser step needs and tells the drawer. */
  private prompt(id: ConnectorId, prompt: SignInPrompt): void {
    this.prompts.set(id, prompt);
    this.announce(id);
  }

  private announce(id: ConnectorId): void {
    const row = this.row(id);
    this.store.write((_tx, emit) => {
      emit('connection.checked', {
        target: CheckTarget.Connector,
        id,
        status: row.status,
        detail: row.statusDetail,
        latency_ms: null,
      });
    });
  }

  /** Whether another connected Connector rides the same MCP server, so Disconnect must leave it. */
  private sharedServer(id: ConnectorId, name: string): boolean {
    return this.rows().some(
      (row) => row.id !== id && row.status !== HealthStatus.Off && CONNECTOR_SERVERS[row.id]?.name === name,
    );
  }

  private rows(): Row[] {
    const all = this.store.db.select().from(connectors).all();
    return CONNECTOR_ORDER.flatMap((id) => all.filter((row) => row.id === id));
  }

  private row(id: ConnectorId): Row {
    const row = this.store.db.select().from(connectors).where(eq(connectors.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Connector');
    return row;
  }
}

/** Connectors with no CLI of their own: their status is their MCP server's. */
export const SERVER_ONLY: ConnectorId[] = [
  ConnectorId.Jira,
  ConnectorId.Slack,
  ConnectorId.Sentry,
  ConnectorId.Shopify,
  ConnectorId.Figma,
  ConnectorId.Notion,
  ConnectorId.Shortcut,
  ConnectorId.Render,
  ConnectorId.Terraform,
  ConnectorId.Vercel,
  ConnectorId.Cloudflare,
  ConnectorId.Stripe,
  ConnectorId.Jenkins,
  ConnectorId.AzureDevOps,
  ConnectorId.Gmail,
];

/**
 * The Connectors whose server holds a pasted key or token, or runs a sign-in of its own: a failure that says the
 * service refused it reads `auth`.
 */
const KEYED: ConnectorId[] = [ConnectorId.Render, ConnectorId.Terraform, ConnectorId.Jenkins, ConnectorId.AzureDevOps];

/** The env var Microsoft's Azure DevOps server reads its token from on the token route. */
const AZURE_DEVOPS_TOKEN_ENV = 'PERSONAL_ACCESS_TOKEN';

type McpSpec = NonNullable<(typeof CONNECTOR_SERVERS)[ConnectorId]>;

function isStale(lastCheckedAt: string | null): boolean {
  return lastCheckedAt === null || Date.now() - Date.parse(lastCheckedAt) > RECHECK_AFTER_MS;
}

/** A Log folder reads connected when it is a folder the daemon can list; an empty one is fine. */
async function folderReading(folder: string): Promise<Reading> {
  const down = (detail: string): Reading => ({ status: HealthStatus.Fail, detail, accountLabel: null, login: null });
  if (folder === '') return down('No Log folder chosen');
  const found = await stat(folder).catch(() => null);
  if (found === null || !found.isDirectory()) return down('Folder not found');
  const listed = await opendir(folder).then(
    (handle) => handle.close().then(() => true),
    () => false,
  );
  return listed
    ? { status: HealthStatus.Ok, detail: null, accountLabel: folder, login: null }
    : down('Folder not readable');
}

type CloudWatchConfig = ReturnType<typeof cloudWatchLogsConfig>;

type AwsConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.Aws]>;

/** The AWS MCP Server's region for calls acting in `region`: the same one when the server runs there, else `us-east-1`. */
function defaultServerRegion(region: string): string {
  return AWS_MCP_REGIONS.find((one) => one === region) ?? 'us-east-1';
}

/** A signed-in AWS profile reads as its account, and the role or user the ARN names. */
function awsReading(identity: { account: string; arn: string }): Reading {
  return { status: HealthStatus.Ok, detail: null, accountLabel: identity.account, login: principalOf(identity.arn) };
}

/** The role IAM Identity Center makes for a permission set: `AWSReservedSSO_<permission set>_<16 hex>`. */
const IDENTITY_CENTER_ROLE = /^AWSReservedSSO_(.+)_[0-9a-f]{16}$/;

/**
 * `role ShopReadOnly` for an assumed role, with an Identity Center role named by its permission set, `user ops-bot`
 * for an IAM user, `root`, or the ARN's resource as it is.
 */
function principalOf(arn: string): string {
  const resource = arn.split(':').slice(5).join(':');
  const [kind, ...rest] = resource.split('/');
  if (kind === 'assumed-role' && rest[0]) return `role ${IDENTITY_CENTER_ROLE.exec(rest[0])?.[1] ?? rest[0]}`;
  if (kind === 'user' && rest.length > 0) return `user ${rest.at(-1)}`;
  return resource;
}

/** What the pane's Connect sends. */
export type ConnectInput = ConnectBody;

/** The Connectors whose sign-in is a device code: a one-time code to enter on the provider's page. */
const DEVICE_CODE = [ConnectorId.Github, ConnectorId.Outlook, ConnectorId.Teams];

/** The Connectors whose Connect waits on a sign-in that a second Connect during the wait leaves alone. */
const ONE_SIGN_IN = [ConnectorId.LokiLogs, ConnectorId.NewRelicLogs, ConnectorId.CloudWatchLogs, ConnectorId.Aws];

const NEW_RELIC_PICK_DETAIL = 'Choose a New Relic account to finish connecting.';
const NEW_RELIC_SIGN_IN_DETAIL = 'Sign in again to use the New Relic MCP server.';
const NEW_RELIC_API_VIA = 'New Relic API';
const LOKI_API_VIA = 'Loki HTTP API';
const GRAFANA_API_VIA = 'Grafana API';
const SLACK_OWN_APP_VIA = 'Slack MCP · your own Slack app';

/** The Slack Connector's stored config, with the Slack app's defaults for a row kept before the choice existed. */
const slackConfig = (stored: string) => connectorConfigSchemas[ConnectorId.Slack].parse(JSON.parse(stored));

/** A config stored before the setups existed, with their defaults: Prod active, Local empty. */
function withSetups(
  id: ConnectorId.LokiLogs | ConnectorId.OtelLogs,
  stored: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = connectorConfigSchemas[id].safeParse(stored);
  return parsed.success ? parsed.data : stored;
}

/** The server earlier releases registered for CloudWatch logs, and its command: AWS Labs' server with the profile. */
const EARLIER_CLOUDWATCH = 'cloudwatch';
const EARLIER_CLOUDWATCH_COMMAND =
  /^env AWS_PROFILE=\S+ AWS_REGION=\S+ FASTMCP_LOG_LEVEL=ERROR uvx awslabs\.cloudwatch-mcp-server@latest$/;

/** Keychain items of Loki logs that nothing reads; removed at start. */
const RETIRED_KEYS = [`connection:${ConnectorId.LokiLogs}`];

/** The first AWS CLI with `aws login`. */
const AWS_LOGIN_VERSION = '2.32.0';

/** Whether dotted version `have` is at least `want`. */
function atLeast(have: string, want: string): boolean {
  const a = have.split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

const datasourcesAnswer = z.looseObject({
  datasources: z.array(z.looseObject({ uid: z.string(), name: z.string(), type: z.string() })),
});

/** The pick a Connector waits on: its sign-in finished and the data source or account is still to choose. */
function pickOf(row: Row): Connector['pick'] {
  if (row.status !== HealthStatus.Auth) return null;
  if (row.id === ConnectorId.LokiLogs && row.statusDetail === LOKI_PICK_DETAIL) return 'data_source';
  if (row.id === ConnectorId.NewRelicLogs && row.statusDetail === NEW_RELIC_PICK_DETAIL) return 'account';
  return null;
}

const accountLabelOf = (account: Pickable): string => `${account.name} (${account.id})`;

const invalidConfig = (message: string) => new ApiError(422, ErrorCode.ValidationFailed, message);

/** A hosted server's failure as a picker's error: a refused sign-in is `invalid_state`, any other the server's words. */
function pickerFailure(error: unknown, who: string, connector: string): ApiError {
  if (error instanceof HostedAuthError) {
    return new ApiError(409, ErrorCode.InvalidState, `${connector} is not signed in`);
  }
  return readFailure(error, who);
}

const INSTALL = {
  aws: 'the AWS CLI with `brew install awscli`',
  uvx: 'uv with `brew install uv`',
  npx: 'Node.js from nodejs.org or with `brew install node`',
};

/** The Microsoft app a Connector signs in to through Softeria's server, or null for any other Connector. */
const microsoftApp = (id: ConnectorId): MicrosoftApp | null =>
  id === ConnectorId.Outlook ? 'outlook' : id === ConnectorId.Teams ? 'teams' : null;

const signInAgain = (id: ConnectorId) => `${CONNECTOR_NAMES[id]} needs signing in again`;
/** The Keychain items a Connector holds of its own, beside its MCP server's: Delete removes them. */
const OWN_KEYS: Partial<Record<ConnectorId, string[]>> = {
  [ConnectorId.LokiLogs]: [LOKI_OAUTH_KEY, lokiTokenKey('local'), lokiTokenKey('prod')],
  [ConnectorId.NewRelicLogs]: [NEW_RELIC_KEY],
};

/** A folder under the home folder as `~/…`, as a POSIX shell takes it. */
const shownFolder = (folder: string): string =>
  process.platform !== 'win32' && folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder;

/** What an Outlook or Teams Connector reads when its server could not sign out. */
const signInKept = (id: ConnectorId): string =>
  `The server could not sign out, so its saved sign-in may remain on this machine. Delete ${CONNECTOR_NAMES[id]}'s folder ops-console-${microsoftApp(id)} under ${shownFolder(microsoftTokenRoot())} to clear it.`;

/** Signed in as the email `--verify-login` names. */
const microsoftReading = (email: string | null): Reading => ({
  status: HealthStatus.Ok,
  detail: null,
  accountLabel: email,
  login: email,
});

function missingToolMessage(command: keyof typeof INSTALL): string {
  return `${command} is not installed: install ${INSTALL[command]}, then Connect again`;
}

function signedOutDetail(profile: string): string {
  return `AWS profile ${profile} is signed out. Connect to sign in again.`;
}

const cloudWatchReading = (profile: string): Reading => ({
  status: HealthStatus.Ok,
  detail: null,
  accountLabel: profile,
  login: null,
});

/** Two picked groups with one Service name and env would be one Service. */
function assertUniqueServices(picked: LogGroupPick[]): void {
  const seen = new Set<string>();
  for (const { service, env } of picked) {
    const key = JSON.stringify([service, env]);
    if (seen.has(key)) {
      throw new ApiError(422, ErrorCode.DuplicateService, `Two log groups are the Service ${service} in ${env}`);
    }
    seen.add(key);
  }
}

function unreachable(error: unknown): Reading {
  const detail = error instanceof ApiError ? error.message : 'the check did not finish';
  return { status: HealthStatus.Fail, detail, accountLabel: null, login: null };
}

/** A stdio server that holds a key says so, in its failure, when the service refuses it. */
// A status number stands alone: `retry in 401ms` and `10.4.0.3` are not a refusal.
const REFUSED_KEY = /(?<![\w.])(?:401|403)(?![\w.])|\b(?:unauthori[sz]ed|forbidden|invalid (?:api )?(?:key|token))\b/i;

/** The key or token a key-only Connector's Connect needs, trimmed by the body's schema; 422 `validation_failed` without one. */
/** The env var a key-only Connector's server reads its `Authorization` value from. */
const keyEnv = (id: ConnectorId): string => `${id.toUpperCase()}_AUTH`;

function pastedKey(id: ConnectorId, input: ConnectInput): string {
  const noun = id === ConnectorId.Render ? 'API key' : 'API token';
  if (input.api_key === undefined) throw validationFailed(`an ${noun} is required`);
  // A shorter value is no key, and scrubbing it from an error would hide every letter it holds.
  if (input.api_key.length < 8) throw validationFailed(`that is too short to be a ${CONNECTOR_NAMES[id]} ${noun}`);
  return input.api_key;
}

/**
 * A Connector that rides an MCP Server reads as the server does. With `keyed`, a failure that says the service
 * refused the key reads `auth`, as a refused sign-in does, and keeps the service's words.
 */
function serverReading(found: McpServer, config: Record<string, string | null>, keyed = false): Reading {
  const off = found.status === HealthStatus.Off;
  const refused =
    keyed &&
    found.status === HealthStatus.Fail &&
    found.status_detail !== null &&
    REFUSED_KEY.test(found.status_detail);
  return {
    status: off ? HealthStatus.Fail : refused ? HealthStatus.Auth : found.status,
    detail: off ? `${found.name} is turned off in MCP servers` : found.status_detail,
    accountLabel: config.workspace || config.org || config.site || null,
    login: null,
  };
}

function ignoreMissing(error: unknown): void {
  if (!(error instanceof ApiError && error.status === 404)) throw error;
}
