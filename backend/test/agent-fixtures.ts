import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type DynamicModule, Inject, Injectable, Module } from '@nestjs/common';
import { Agent, GitHost, SessionKind, WS_PROTOCOL, type WsEvent } from '@ops-console/shared';
import request from 'supertest';
import WebSocket from 'ws';
import type { RelayConfig } from '../src/accounts/console-relay';
import { AgentSignIns, type SignInEndpointsByAgent } from '../src/accounts/sign-in/agent-sign-ins';
import { AgentModule } from '../src/agent/agent.module';
import type { CodexCommand } from '../src/agent/drivers/codex-app-server';
import { SessionKinds } from '../src/agent/session-kinds';
import { type NewSession, SessionsService } from '../src/agent/sessions.service';
import { repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import type { KeychainHandoverTracker } from '../src/keychain/handover-state';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import type { KeychainWaitTracker } from '../src/keychain/keychain-wait';
import { FakeAgentSdk, type Step } from './fakes/agent-sdk';
import { FakeCloudCode } from './fakes/cloud-code';
import { FakeUsageSource } from './fakes/usage-source';
import { startTestDaemon, type TestDaemon, tempDir } from './helpers';

/** Every agent test daemon runs its Sessions here. */
export let WORKING_DIR = '';

/** Registers the kinds the way `07-workspace` does. */
@Injectable()
class KindsFixture {
  constructor(@Inject(SessionKinds) kinds: SessionKinds) {
    kinds.register(SessionKind.Repo, { workingDir: () => WORKING_DIR, acceptsMessages: true });
    kinds.register(SessionKind.PrReview, { workingDir: () => WORKING_DIR, acceptsMessages: false });
  }
}

@Module({ providers: [KindsFixture] })
class KindsFixtureModule {}

export type AgentDaemon = TestDaemon & {
  sdk: FakeAgentSdk;
  usage: FakeUsageSource;
  sockets: Set<WebSocket>;
  dataDir: string;
  /** The config dir of the first account, `default`; empty with `signedIn: false`. */
  home: string;
  auth: { Authorization: string };
  createSession(input?: Partial<NewSession>): string;
};

/** Signs the config dir in, as `claude auth login` would, for the fake `claude` CLI. */
export async function signIn(configDir: string, email: string, plan = 'max'): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(path.join(configDir, 'fake-auth.json'), JSON.stringify({ email, subscriptionType: plan }));
}

/**
 * A daemon with no Claude account, or with `signedIn` (the default) one signed-in account, `default`, that the
 * first sign-in made active. A daemon started again on the same `dataDir` keeps its accounts.
 */
let prNumbers = 0;

/** The Repo row every fixture Session runs in. */
function fixtureRepo(daemon: TestDaemon): string {
  const store = daemon.app.get<Store>(STORE);
  const existing = store.db.select({ id: repos.id }).from(repos).get();
  if (existing) return existing.id;
  const id = crypto.randomUUID();
  store.write((tx) => {
    tx.insert(repos)
      .values({ id, name: 'fixture', path: WORKING_DIR, host: GitHost.Local, remoteSlug: null, defaultBranch: 'main' })
      .run();
  });
  return id;
}

export async function startAgentDaemon(
  options: {
    dataDir?: string;
    signedIn?: boolean;
    modules?: DynamicModule[];
    fixtureKinds?: boolean;
    keychain?: Keychain;
    keychainWait?: KeychainWaitTracker;
    keychainHandover?: KeychainHandoverTracker;
    /** 1Password's `op`: a stand-in's path; none by default. */
    op?: string | null;
    jobRunLimit?: number;
    warmTtlMs?: number;
    /** Waits before automatic retries; none unless a test asks, since the real ones last seconds to minutes. */
    retryDelaysMs?: number[];
    silenceMs?: number;
    /** Runs scripted before the daemon starts, for a run it starts on its own at start-up. */
    scripts?: Step[][];
    /** The Console relay, pointed at a stand-in for Anthropic. */
    relay?: RelayConfig;
    /** Each agent's console sign-in, pointed at stand-ins. */
    signIns?: SignInEndpointsByAgent;
    /** What starts `codex app-server`: a fake for a Codex test. */
    codex?: CodexCommand;
    /** What starts Cursor's CLI: a fake for a Cursor test. */
    cursor?: CodexCommand;
    /** What starts the Console tools bridge for a Codex run: from source in a test. */
    consoleToolsBridge?: CodexCommand;
    /** A Managed policy document; none by default. */
    policy?: object;
    /** Runs the heavy reads on the read thread. */
    readThread?: boolean;
    /** Cursor's API, for a Cursor account's usage read: a stand-in. */
    cursorApi?: string;
  } = {},
): Promise<AgentDaemon> {
  const dataDir = options.dataDir ?? (await tempDir());
  WORKING_DIR ||= await tempDir('ops-console-repo-');
  const sdk = new FakeAgentSdk(dataDir);
  for (const steps of options.scripts ?? []) sdk.script(...steps);
  const usage = new FakeUsageSource();
  const daemon = await startTestDaemon({
    dataDir,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.keychain ? { keychain: options.keychain } : {}),
    ...(options.keychainWait ? { keychainWait: options.keychainWait } : {}),
    ...(options.keychainHandover ? { keychainHandover: options.keychainHandover } : {}),
    ...(options.op ? { op: options.op } : {}),
    ...(options.readThread ? { readThread: true } : {}),
    modules: [
      AgentModule.forRoot({
        sdk,
        usage,
        ...(options.jobRunLimit === undefined ? {} : { jobRunLimit: options.jobRunLimit }),
        ...(options.warmTtlMs === undefined ? {} : { warmTtlMs: options.warmTtlMs }),
        retryDelaysMs: options.retryDelaysMs ?? [],
        ...(options.silenceMs === undefined ? {} : { silenceMs: options.silenceMs }),
        ...(options.relay === undefined ? {} : { relay: options.relay }),
        ...(options.signIns === undefined ? {} : { signIns: options.signIns }),
        ...(options.codex === undefined ? {} : { codex: options.codex }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.consoleToolsBridge === undefined ? {} : { consoleToolsBridge: options.consoleToolsBridge }),
        ...(options.cursorApi === undefined ? {} : { cursorApi: options.cursorApi }),
      }),
      ...(options.fixtureKinds === false ? [] : [{ module: KindsFixtureModule }]),
      ...(options.modules ?? []),
    ],
  });
  const auth = { Authorization: `Bearer ${daemon.token}` };
  const listed = await request(daemon.url).get('/api/agent-accounts').set(auth);
  let first: { id: string } | undefined = listed.body.data[0];
  if (!first && (options.signedIn ?? true)) {
    const added = await request(daemon.url).post('/api/agent-accounts').set(auth).send();
    first = added.body.data.account;
    await signIn(path.join(dataDir, 'accounts', String(first?.id)), 'operator@example.com');
    await request(daemon.url).post(`/api/agent-accounts/${first?.id}/checks`).set(auth);
  }
  const home = first ? path.join(dataDir, 'accounts', first.id) : '';
  const sockets = new Set<WebSocket>();
  const stop = daemon.stop;
  return Object.assign(daemon, {
    sockets,
    // A test that fails before closing its socket would hold the HTTP server open.
    stop: async () => {
      for (const socket of sockets) socket.terminate();
      await stop();
    },
    sdk,
    usage,
    dataDir,
    home,
    auth,
    createSession: (input: Partial<NewSession> = {}) => {
      const kind = input.kind ?? SessionKind.Repo;
      const repoId = fixtureRepo(daemon);
      const fields =
        kind === SessionKind.Repo
          ? { repoId, branch: 'main' }
          : kind === SessionKind.PrReview
            ? { repoId, prNumber: ++prNumbers }
            : {};
      return daemon.app.get(SessionsService).create({ kind, ...fields, ...input }).id;
    },
  });
}

/** A daemon with its Claude account active and a signed-in Gemini account, `gemini`, with room. `stop` stops it all. */
export async function startWithGeminiAccount(): Promise<{
  daemon: AgentDaemon;
  gemini: string;
  stop: () => Promise<void>;
}> {
  const google = new FakeCloudCode();
  await google.start();
  const daemon = await startAgentDaemon({
    signIns: { [Agent.Gemini]: { codeAssistUrl: google.url, tokenUrl: `${google.url}/token` } },
  });
  await daemon.app.get<Keychain>(KEYCHAIN).set(`oauth-client:${Agent.Gemini}`, 'test-client-secret');
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Gemini });
  const gemini: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Gemini, gemini, {
    access_token: 'g-one',
    refresh_token: 'refresh-g-one',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    email: 'gemini@example.com',
    plan: null,
    account_id: 'sub-g-one',
    extra: {},
  });
  await api(daemon).post(`/agent-accounts/${gemini}/checks`);
  await api(daemon).post(`/agent-accounts/${path.basename(daemon.home)}/activate`);
  const stop = async () => {
    await daemon.stop();
    await google.close();
  };
  return { daemon, gemini, stop };
}

export async function until<T>(
  read: () => Promise<T> | T,
  done: (value: T) => boolean,
  what = 'condition',
  /** How long to wait; a CI job may shorten the default, so a run that never comes fails before its time runs out. */
  waitMs = Number(process.env.OPS_CONSOLE_TEST_WAIT_MS) || 30_000,
): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const api = (daemon: AgentDaemon) => ({
  get: (url: string) => request(daemon.url).get(`/api${url}`).set(daemon.auth),
  post: (url: string, body?: object) => request(daemon.url).post(`/api${url}`).set(daemon.auth).send(body),
  patch: (url: string, body: object) => request(daemon.url).patch(`/api${url}`).set(daemon.auth).send(body),
  put: (url: string, body: object) => request(daemon.url).put(`/api${url}`).set(daemon.auth).send(body),
  delete: (url: string) => request(daemon.url).delete(`/api${url}`).set(daemon.auth),
});

/** Sends a message and waits for the run to finish. */
export async function converse(daemon: AgentDaemon, sessionId: string, text: string) {
  const sent = await api(daemon).post(`/sessions/${sessionId}/messages`, { text });
  if (sent.status !== 202) throw new Error(`send failed: ${sent.status} ${JSON.stringify(sent.body)}`);
  return until(
    async () => (await api(daemon).get(`/sessions/${sessionId}`)).body.data,
    (session) => session.state === 'idle' || session.state === 'failed',
    'the run to end',
  );
}

/** Collects WebSocket events from the moment the socket opens. */
export async function listen(daemon: AgentDaemon): Promise<{ events: WsEvent[]; close: () => void }> {
  const socket = new WebSocket(`${daemon.url.replace('http', 'ws')}/ws`, [WS_PROTOCOL, daemon.token]);
  daemon.sockets.add(socket);
  const events: WsEvent[] = [];
  socket.on('message', (raw) => events.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return { events, close: () => socket.close() };
}

/** A promise the test settles by hand, to hold a run open. */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A job's one run of its Trigger skill: `steps` first, then the agent ends its turn. */
export const skillRun = (...steps: Step[]): Step[] => [...steps, { text: 'Worked through every step of the skill.' }];
