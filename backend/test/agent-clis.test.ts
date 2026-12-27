import {
  AccessMode,
  AgentCliId,
  AgentCliInstall,
  AgentCliStatus,
  Effort,
  Model,
  SessionKind,
  SessionState,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import {
  type AgentCliHost,
  AgentClisService,
  CLI_SPECS,
  type CliSpec,
  type InstallHow,
  installHow,
  parseVersion,
  RELEASE_AGE_MS,
  removeCommand,
} from '../src/updates/agent-clis.service';
import { UpdatesModule } from '../src/updates/updates.module';
import { removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

class FakeHost implements AgentCliHost {
  platform: NodeJS.Platform = 'darwin';
  home = '/Users/me';
  found: Record<string, string | null> = {
    claude: '/Users/me/.local/share/claude/versions/2.1.0',
    'cursor-agent': '/opt/homebrew/Caskroom/cursor-cli/2026.01.10-aaa/cursor-agent',
  };
  versions: Record<string, string | null> = { claude: '2.1.0', 'cursor-agent': '2026.01.10-aaa' };
  newest: Record<string, string | null> = { claude: '2.1.4', 'cursor-agent': '2026.01.10-aaa' };
  runs: string[][] = [];
  exit = 0;
  /** What the update leaves installed. */
  after: Record<string, string> = { claude: '2.1.4' };
  async loginPath() {
    return '/usr/bin';
  }
  async find(command: string) {
    return this.found[command] ?? null;
  }
  async version(program: string) {
    const id = Object.entries(this.found).find(([, at]) => at === program)?.[0] ?? '';
    return this.versions[id] ?? null;
  }
  async latest(cli: CliSpec) {
    return this.newest[cli.id] ?? null;
  }
  async run(command: string, args: string[]) {
    this.runs.push([command, ...args]);
    if (this.exit === 0) for (const [id, version] of Object.entries(this.after)) this.versions[id] = version;
    return { code: this.exit, output: this.exit === 0 ? 'done' : 'npm ERR! EACCES' };
  }
}

const started: { daemon: TestDaemon; dataDir: string }[] = [];
afterEach(async () => {
  for (const { daemon, dataDir } of started.splice(0)) {
    await daemon.stop();
    await removeDir(dataDir);
  }
});

async function start(host = new FakeHost()) {
  const dataDir = await tempDir();
  const daemon = await startTestDaemon({
    dataDir,
    modules: [
      UpdatesModule.forRoot({
        releases: { latest: async () => ({ version: '1.2.3', published_at: null, url: '', notes: null }) },
        installer: { install: async () => undefined, restart: () => undefined },
        agentClis: host,
      }),
    ],
  });
  started.push({ daemon, dataDir });
  const api = {
    get: (url: string) => request(daemon.url).get(`/api${url}`).set('Authorization', `Bearer ${daemon.token}`),
    post: (url: string, body: object = {}) =>
      request(daemon.url).post(`/api${url}`).set('Authorization', `Bearer ${daemon.token}`).send(body),
    patch: (url: string, body: object) =>
      request(daemon.url).patch(`/api${url}`).set('Authorization', `Bearer ${daemon.token}`).send(body),
    delete: (url: string) => request(daemon.url).delete(`/api${url}`).set('Authorization', `Bearer ${daemon.token}`),
  };
  return { daemon, host, api, service: daemon.app.get(AgentClisService) };
}

function runGoing(daemon: TestDaemon, model: Model): string {
  const id = crypto.randomUUID();
  daemon.app.get<Store>(STORE).write((tx) => {
    tx.insert(sessions)
      .values({
        id,
        kind: SessionKind.Anonymous,
        title: 'a run',
        model,
        effort: Effort.Medium,
        accessMode: AccessMode.Supervised,
        state: SessionState.Working,
      })
      .run();
  });
  return id;
}

const how = (id: AgentCliId, at: string, platform: NodeJS.Platform = 'darwin'): InstallHow =>
  installHow(CLI_SPECS[id], at, platform);

describe('how an agent CLI was installed', () => {
  it('reads each package manager and the CLI’s own installer from where it sits', () => {
    expect(how(AgentCliId.Claude, '/opt/homebrew/Caskroom/claude-code/2.1.0/claude')).toEqual({
      install: AgentCliInstall.Homebrew,
      command: ['brew', 'upgrade', '--cask', 'claude-code'],
      manual: null,
    });
    expect(how(AgentCliId.Claude, '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js').command).toEqual([
      'npm',
      'install',
      '-g',
      '--prefix',
      '/usr/local',
      '@anthropic-ai/claude-code@latest',
    ]);
    expect(
      how(
        AgentCliId.Claude,
        '/Users/me/.volta/tools/image/packages/@anthropic-ai/claude-code/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      ).install,
    ).toBe(AgentCliInstall.Volta);
    expect(
      how(AgentCliId.Claude, '/Users/me/Library/pnpm/global/5/node_modules/@anthropic-ai/claude-code/cli.js').install,
    ).toBe(AgentCliInstall.Pnpm);
    expect(
      how(AgentCliId.Claude, '/Users/me/.bun/install/global/node_modules/@anthropic-ai/claude-code/cli.js').install,
    ).toBe(AgentCliInstall.Bun);
    expect(
      how(AgentCliId.Claude, '/Users/me/.config/yarn/global/node_modules/@anthropic-ai/claude-code/cli.js').install,
    ).toBe(AgentCliInstall.Yarn);
    expect(how(AgentCliId.Claude, '/Users/me/.local/share/claude/versions/2.1.0')).toMatchObject({
      install: AgentCliInstall.Own,
      command: ['claude', 'update'],
    });
    expect(how(AgentCliId.Cursor, '/Users/me/.local/share/cursor-agent/versions/x/cursor-agent').command).toEqual([
      'cursor-agent',
      'update',
    ]);
  });

  it('leaves mise, Nix, MacPorts, Chocolatey and WinGet installs to the operator, saying how', () => {
    expect(
      how(AgentCliId.Claude, '/Users/me/.local/share/mise/installs/npm-anthropic-ai-claude-code/2.1.0/bin/claude'),
    ).toEqual({
      install: AgentCliInstall.Manual,
      command: null,
      manual: 'mise upgrade',
    });
    expect(how(AgentCliId.Claude, '/nix/store/abc-claude-code/bin/claude').manual).toBe('Update it through Nix.');
    expect(how(AgentCliId.Claude, '/opt/local/bin/claude').manual).toBe('sudo port upgrade claude-code');
    expect(how(AgentCliId.Claude, 'C:\\ProgramData\\chocolatey\\bin\\claude.exe', 'win32').manual).toBe(
      'choco upgrade claude-code',
    );
    expect(
      how(AgentCliId.Claude, 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe', 'win32').manual,
    ).toBe('winget upgrade --id Anthropic.ClaudeCode --exact');
  });

  it('reads a version from what --version prints', () => {
    expect(parseVersion('2.1.4 (Claude Code)')).toBe('2.1.4');
    expect(parseVersion('2026.01.15-1a2b3c')).toBe('2026.01.15-1a2b3c');
    expect(parseVersion('nothing')).toBeNull();
  });
});

describe('agent CLI updates', () => {
  it('lists each CLI with its version, the newest and how Update runs', async () => {
    const { api } = await start();
    const { clis, auto_update } = (await api.get('/updates/agent-clis')).body.data;
    expect(auto_update).toBe(false);
    expect(clis).toEqual([
      expect.objectContaining({
        id: 'claude',
        name: 'Claude Code',
        version: '2.1.0',
        latest: '2.1.4',
        status: AgentCliStatus.Behind,
        install: AgentCliInstall.Own,
        command: 'claude update',
      }),
      expect.objectContaining({
        id: 'cursor-agent',
        status: AgentCliStatus.UpToDate,
        install: AgentCliInstall.Homebrew,
      }),
    ]);
  });

  it('updates one, then says what it found', async () => {
    const { api, host, service } = await start();
    expect((await api.post('/updates/agent-clis/claude')).status).toBe(202);
    await service.settled();
    expect(host.runs).toEqual([['claude', 'update']]);
    const claude = (await api.get('/updates/agent-clis')).body.data.clis[0];
    expect(claude).toMatchObject({
      version: '2.1.4',
      status: AgentCliStatus.UpToDate,
      updating: false,
      last: { ok: true, message: 'Updated to 2.1.4.' },
    });

    // Run again with nothing newer.
    await api.post('/updates/agent-clis/claude');
    await service.settled();
    expect((await api.get('/updates/agent-clis')).body.data.clis[0].last.message).toBe('Already up to date.');
  });

  it('says the update failed, with its last line', async () => {
    const host = new FakeHost();
    host.exit = 1;
    const { api, service } = await start(host);
    await api.post('/updates/agent-clis/claude');
    await service.settled();
    expect((await api.get('/updates/agent-clis')).body.data.clis[0].last).toMatchObject({
      ok: false,
      message: 'The update failed: npm ERR! EACCES.',
    });
  });

  it('refuses while a run of that agent goes, and for a manual install', async () => {
    const host = new FakeHost();
    host.found.claude = '/nix/store/abc/bin/claude';
    const { api, daemon } = await start(host);
    const refused = await api.post('/updates/agent-clis/claude');
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      'This CLI does not support one-click updates. Update it with: Update it through Nix.',
    );

    runGoing(daemon, Model.CursorAuto);
    const busy = await api.post('/updates/agent-clis/cursor-agent');
    expect(busy.body.error.message).toBe('Runs are using Cursor. Finish or stop them, then try updating again.');
  });

  it('updates automatically only when on, a day after the release, with no run going, twice at most', async () => {
    const { api, host, service, daemon } = await start();
    const now = Date.now();
    await service.sweep(now);
    expect(host.runs).toEqual([]);
    await api.patch('/settings', { agent_cli_auto_update: true });
    host.after = {};
    host.exit = 1;
    await service.sweep(now + 60_000);
    expect(host.runs).toEqual([]);

    const run = runGoing(daemon, Model.Sonnet);
    await service.sweep(now + RELEASE_AGE_MS + 1);
    expect(host.runs).toEqual([]);
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ state: SessionState.Idle }).where(eq(sessions.id, run)).run();
    });

    await service.sweep(now + RELEASE_AGE_MS + 1);
    await service.settled();
    expect(host.runs).toHaveLength(1);
    // A failed attempt waits another day.
    await service.sweep(now + RELEASE_AGE_MS + 2);
    expect(host.runs).toHaveLength(1);
    await service.sweep(now + 2 * RELEASE_AGE_MS + 2);
    await service.settled();
    expect(host.runs).toHaveLength(2);
    await service.sweep(now + 4 * RELEASE_AGE_MS);
    await service.settled();
    expect(host.runs).toHaveLength(2);
  });

  it('with Check for newer agent CLIs off, the timed sweep reads nothing and updates nothing; a manual check still reads', async () => {
    const { api, host, service } = await start();
    await api.patch('/settings', { agent_cli_auto_update: true, agent_cli_update_checks: false });
    const now = Date.now();
    await service.sweep(now);
    await service.sweep(now + 2 * RELEASE_AGE_MS);
    await service.settled();
    expect(host.runs).toEqual([]);
    const first = (await api.get('/updates/agent-clis')).body.data;
    expect(first.update_checks).toBe(false);
    expect(first.clis.every((cli: { latest: string | null }) => cli.latest === null)).toBe(true);
    const checked = await api.post('/updates/agent-clis/checks');
    expect(checked.body.data.clis.some((cli: { latest: string | null }) => cli.latest !== null)).toBe(true);
  });
});

describe('removing an agent CLI', () => {
  it('names the removal by the package manager that installed it, and none for its own installer or a manual one', () => {
    const remove = (id: AgentCliId, at: string) => removeCommand(CLI_SPECS[id], how(id, at));
    expect(remove(AgentCliId.Cursor, '/opt/homebrew/Caskroom/cursor-cli/2026.01.10-aaa/cursor-agent')).toEqual([
      'brew',
      'uninstall',
      '--cask',
      'cursor-cli',
    ]);
    expect(remove(AgentCliId.Claude, '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js')).toEqual([
      'npm',
      'uninstall',
      '-g',
      '--prefix',
      '/usr/local',
      '@anthropic-ai/claude-code',
    ]);
    expect(
      remove(AgentCliId.Claude, '/Users/me/Library/pnpm/global/5/node_modules/@anthropic-ai/claude-code/cli.js'),
    ).toEqual(['pnpm', 'remove', '-g', '@anthropic-ai/claude-code']);
    expect(remove(AgentCliId.Claude, '/Users/me/.local/share/claude/versions/2.1.0')).toBeNull();
    expect(remove(AgentCliId.Claude, '/nix/store/abc/bin/claude')).toBeNull();
  });

  it('removes a Homebrew CLI, then lists it missing; refuses its own installer, and while a run of its agent goes', async () => {
    class RemovingHost extends FakeHost {
      override async run(command: string, args: string[]) {
        this.runs.push([command, ...args]);
        if (args[0] === 'uninstall') this.found['cursor-agent'] = null;
        return { code: 0, output: 'Uninstalling Cask cursor-cli' };
      }
    }
    const { api, host, service, daemon } = await start(new RemovingHost());
    const listed = (await api.get('/updates/agent-clis')).body.data.clis;
    expect(listed.map((cli: { remove_command: string | null }) => cli.remove_command)).toEqual([
      null,
      'brew uninstall --cask cursor-cli',
    ]);

    const own = await api.delete('/updates/agent-clis/claude');
    expect(own.status).toBe(409);
    expect(own.body.error.message).toBe("The console can't remove this CLI: remove it with its own installer.");

    const run = runGoing(daemon, Model.CursorAuto);
    const busy = await api.delete('/updates/agent-clis/cursor-agent');
    expect(busy.body.error.message).toBe('Runs are using Cursor. Finish or stop them, then remove it.');
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ state: SessionState.Idle }).where(eq(sessions.id, run)).run();
    });

    expect((await api.delete('/updates/agent-clis/cursor-agent')).status).toBe(202);
    await service.settled();
    expect(host.runs).toEqual([['brew', 'uninstall', '--cask', 'cursor-cli']]);
    const cursor = (await api.get('/updates/agent-clis')).body.data.clis[1];
    expect(cursor).toMatchObject({ status: AgentCliStatus.Missing, last: { ok: true, message: 'Removed.' } });
  });
});
