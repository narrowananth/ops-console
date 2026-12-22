import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitHost, HostAccountStatus, HostAuth } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { SignInPrompt } from '../src/connectors/connector-tools';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { GitHostAccountsService } from '../src/workspace/git-host-accounts.service';
import type { AccountHost, HostSignIns } from '../src/workspace/host-sign-ins';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** Servers that know one good token each, and CLIs that sign in once the test lets them. */
class FakeHostSignIns implements HostSignIns {
  /** `server|token` → login. */
  readonly tokens = new Map<string, string>();
  /** `host|server` → the CLI's login; missing when signed out. */
  readonly cli = new Map<string, string>();
  /** Finishes the CLI's pending browser sign-in as this login. */
  finish: ((login: string) => void) | null = null;
  started: { host: AccountHost; server: string }[] = [];

  async tokenUser(_host: AccountHost, server: string, token: string): Promise<string | null> {
    return this.tokens.get(`${server}|${token}`) ?? null;
  }

  async cliUser(host: AccountHost, server: string): Promise<string | null> {
    return this.cli.get(`${host}|${server}`) ?? null;
  }

  cliLogin(host: AccountHost, server: string, signal: AbortSignal, onPrompt: (prompt: SignInPrompt) => void) {
    this.started.push({ host, server });
    onPrompt({ code: 'ABCD-1234', url: `https://${server}/login/device` });
    return new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')));
      this.finish = (login) => {
        this.cli.set(`${host}|${server}`, login);
        resolve();
      };
    });
  }

  async cliToken(): Promise<string | null> {
    return null;
  }
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

async function start() {
  const signIns = new FakeHostSignIns();
  const keychain = new FakeKeychain();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    keychain,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost(), signIns }),
    ],
  });
  running.push(daemon);
  return { daemon, signIns, keychain, http: api(daemon) };
}

/** A Repo whose `origin` is on `server`. */
async function importRepo(http: ReturnType<typeof api>, origin: string): Promise<string> {
  const dir = path.join(await tempDir('ops-console-hosts-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', origin);
  return (await http.post('/repos', { path: dir })).body.data.id as string;
}

describe('Git host accounts', () => {
  it('keeps a pasted token in the Keychain once the server says who it is, and never sends it back', async () => {
    const { daemon, signIns, keychain, http } = await start();
    signIns.tokens.set('git.example.com|glpat-good-token', 'octo-operator');
    const { events } = await listen(daemon);
    const created = await http.post('/git-host-accounts', {
      host: GitHost.Gitlab,
      server: 'GIT.example.com',
      auth: HostAuth.Token,
      token: 'glpat-good-token',
    });
    expect(created.status).toBe(201);
    const account = created.body.data.account;
    expect(account).toMatchObject({
      host: GitHost.Gitlab,
      server: 'git.example.com',
      login: 'octo-operator',
      status: HostAccountStatus.Ok,
      repo_count: 0,
    });
    expect(keychain.values.get(`git-host-token:${account.id}`)).toBe('glpat-good-token');
    const listed = await http.get('/git-host-accounts');
    expect(JSON.stringify(listed.body)).not.toContain('glpat-good-token');
    await until(
      () => events,
      (all) => all.some((one) => one.event === 'git_host_account.changed' && one.data.id === account.id),
      'the change event',
    );
  });

  it('refuses a token the server does not take, and keeps nothing', async () => {
    const { http, keychain } = await start();
    const refused = await http.post('/git-host-accounts', {
      host: GitHost.Github,
      server: 'github.com',
      auth: HostAuth.Token,
      token: 'ghp_wrong-token',
    });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'validation_failed']);
    expect((await http.get('/git-host-accounts')).body.data).toEqual([]);
    expect(keychain.values.size).toBe(0);
  });

  it('runs the CLI sign-in in the background and answers with its page and code', async () => {
    const { http, signIns } = await start();
    const started = await http.post('/git-host-accounts', {
      host: GitHost.Github,
      server: 'ghe.example.com',
      auth: HostAuth.Cli,
    });
    expect(started.status).toBe(201);
    expect(started.body.data).toMatchObject({
      code: 'ABCD-1234',
      url: 'https://ghe.example.com/login/device',
      account: { status: HostAccountStatus.SigningIn, login: null },
    });
    signIns.finish?.('octo-operator');
    const id = started.body.data.account.id as string;
    const done = await until(
      async () => (await http.get('/git-host-accounts')).body.data.find((one: { id: string }) => one.id === id),
      (account) => account?.status === HostAccountStatus.Ok,
      'the sign-in to finish',
    );
    expect(done.login).toBe('octo-operator');
    const again = await http.post('/git-host-accounts', {
      host: GitHost.Github,
      server: 'ghe.example.com',
      auth: HostAuth.Cli,
    });
    expect(again.status).toBe(409);
  });

  it('adds a CLI that is already signed in at once, and marks it failed once the CLI signs out', async () => {
    const { http, signIns } = await start();
    signIns.cli.set(`${GitHost.Github}|github.com`, 'octo-operator');
    const created = await http.post('/git-host-accounts', {
      host: GitHost.Github,
      server: 'github.com',
      auth: HostAuth.Cli,
    });
    expect(created.body.data).toMatchObject({ code: null, account: { status: HostAccountStatus.Ok } });
    expect(signIns.started).toEqual([]);
    signIns.cli.clear();
    const checked = await http.post(`/git-host-accounts/${created.body.data.account.id}/check`);
    expect(checked.body.data).toMatchObject({ status: HostAccountStatus.Failed, login: 'octo-operator' });
    expect(checked.body.data.error).toMatch(/signed out/);
  });

  it('refuses Forgejo through a CLI: it has none', async () => {
    const { http } = await start();
    const refused = await http.post('/git-host-accounts', {
      host: GitHost.Forgejo,
      server: 'codeberg.org',
      auth: HostAuth.Cli,
    });
    expect(refused.status).toBe(400);
  });

  it('replaces a token only with one the server takes', async () => {
    const { http, signIns, keychain } = await start();
    signIns.tokens.set('github.com|ghp_first-token', 'octo-operator');
    const id = (
      await http.post('/git-host-accounts', {
        host: GitHost.Github,
        server: 'github.com',
        auth: HostAuth.Token,
        token: 'ghp_first-token',
      })
    ).body.data.account.id as string;
    expect((await http.put(`/git-host-accounts/${id}/token`, { token: 'ghp_wrong-token' })).status).toBe(400);
    expect(keychain.values.get(`git-host-token:${id}`)).toBe('ghp_first-token');
    signIns.tokens.set('github.com|ghp_second-token', 'octo-second');
    const replaced = await http.put(`/git-host-accounts/${id}/token`, { token: 'ghp_second-token' });
    expect(replaced.body.data.login).toBe('octo-second');
    expect(keychain.values.get(`git-host-token:${id}`)).toBe('ghp_second-token');
  });

  it("is chosen per Repo on the Repo's own server, and removing it puts the Repo back on the CLI's sign-in", async () => {
    const { daemon, http, signIns, keychain } = await start();
    signIns.tokens.set('github.com|ghp_good-token', 'octo-operator');
    signIns.tokens.set('ghe.example.com|ghp_good-token', 'octo-enterprise');
    const publicId = (
      await http.post('/git-host-accounts', {
        host: GitHost.Github,
        server: 'github.com',
        auth: HostAuth.Token,
        token: 'ghp_good-token',
      })
    ).body.data.account.id as string;
    const enterpriseId = (
      await http.post('/git-host-accounts', {
        host: GitHost.Github,
        server: 'ghe.example.com',
        auth: HostAuth.Token,
        token: 'ghp_good-token',
      })
    ).body.data.account.id as string;
    const repoId = await importRepo(http, 'git@github.com:acme/orders-api.git');
    const wrong = await http.patch(`/repos/${repoId}`, { host_account_id: enterpriseId });
    expect(wrong.status).toBe(400);
    const chosen = await http.patch(`/repos/${repoId}`, { host_account_id: publicId });
    expect(chosen.body.data.host_account_id).toBe(publicId);
    const accounts = daemon.app.get(GitHostAccountsService);
    expect(accounts.get(publicId).repo_count).toBe(1);
    expect(await accounts.access(publicId, null).env()).toEqual({ GH_TOKEN: 'ghp_good-token' });
    expect(await accounts.access(enterpriseId, 'ghe.example.com').env()).toEqual({
      GH_ENTERPRISE_TOKEN: 'ghp_good-token',
      GH_HOST: 'ghe.example.com',
    });
    // A run in the Repo works as the account; once removed, as the CLI's own sign-in.
    expect(await accounts.forRepo(repoId)).toEqual({ GH_TOKEN: 'ghp_good-token' });
    expect((await http.delete(`/git-host-accounts/${publicId}`)).status).toBe(204);
    expect(await accounts.forRepo(repoId)).toEqual({});
    expect(keychain.values.has(`git-host-token:${publicId}`)).toBe(false);
    expect((await http.get(`/repos/${repoId}`)).body.data.host_account_id).toBeNull();
  });
});
