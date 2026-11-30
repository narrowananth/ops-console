import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode, type LocalTool } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type LocalToolsHost, MacHost } from '../src/machine/local-tools';
import { MachineModule } from '../src/machine/machine.module';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { mac } from './fakes/mac-host';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(host: LocalToolsHost, dataDir?: string) {
  const daemon = await startAgentDaemon({
    ...(dataDir ? { dataDir } : {}),
    modules: [MachineModule.forRoot({ localTools: host })],
  });
  running.push(daemon);
  return daemon;
}

/** The text the last run appended to Claude Code's system prompt. */
const promptOf = (daemon: AgentDaemon) =>
  (daemon.sdk.calls.at(-1)?.options.systemPrompt as { append?: string } | undefined)?.append ?? '';

const ANSWERS = {
  'docker --version': 'Docker version 27.1.1, build abc',
  'docker context show': 'colima\n',
  'docker info --format {{.ServerVersion}}': '27.1.1\n',
  'kubectl version --client': 'Client Version: v1.31.0\nKustomize Version: v5.4.2\n',
  'kubectl config get-contexts -o name': 'dev-cluster\nprod-cluster\n',
  'kubectl config current-context': 'prod-cluster\n',
  'terraform version': 'Terraform v1.9.5\non darwin_arm64\n',
  'aws --version': 'aws-cli/2.17.0 Python/3.12 Darwin/25',
  'aws configure list-profiles': 'default\nshop-ro\n',
};

const PROGRAM_ANSWERS = {
  'pup --version': 'pup 2.3.5',
  'gh --version': 'gh version 2.101.0 (2026-09-15)\nhttps://github.com/cli/cli/releases/tag/v2.101.0',
  'github-mcp-server --version': 'GitHub MCP Server\nVersion: 2.0.3\nCommit: b98d115bbb',
  'glab --version': 'glab 1.131.0 (206ebab4f)',
  'bkt --version': 'bkt version 0.36.0',
  'slashdocs version': 'slashdocs v0.4.0 (e3f165b8009e)',
  'uvx --version': 'uvx 0.13.6 (329bf9448 2026-10-26 aarch64-apple-darwin)',
  'npx --version': '11.17.0',
  'brew --version': 'Homebrew 7.0.15-119-gb7bb7b0',
};
const PROGRAMS = ['pup', 'gh', 'github-mcp-server', 'glab', 'bkt', 'slashdocs', 'uvx', 'npx', 'brew'];

describe('Local tools on this Mac', () => {
  it('lists each tool as found or not, with its version and the one fact worth showing', async () => {
    const { host } = await mac(ANSWERS, ['docker', 'kubectl', 'terraform', 'aws']);
    const daemon = await start(host);
    const { body } = await api(daemon).get('/machine/local-tools');
    const byId = Object.fromEntries(body.data.map((tool: { id: string }) => [tool.id, tool]));
    expect(
      body.data.filter((tool: { kind: string }) => tool.kind === 'tool').map((tool: { id: string }) => tool.id),
    ).toEqual(['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az']);
    expect(byId.docker).toMatchObject({
      found: true,
      version: '27.1.1',
      detail: null,
      items: [{ name: 'colima', note: 'context', prod: false }],
    });
    // The current context comes first, and only names are listed.
    expect(byId.kubectl).toMatchObject({
      found: true,
      version: 'v1.31.0',
      items: [
        { name: 'prod-cluster', note: 'current', prod: false },
        { name: 'dev-cluster', note: null, prod: false },
      ],
    });
    expect(byId.terraform).toMatchObject({ found: true, version: 'v1.9.5' });
    expect(byId.aws.items).toEqual([
      { name: 'default', note: null, prod: false },
      { name: 'shop-ro', note: null, prod: false },
    ]);
    for (const id of ['helm', 'tofu', 'gcloud', 'az']) {
      expect(byId[id], id).toMatchObject({ found: false, version: null, detail: null, items: [] });
    }
  });

  it('reads a Docker that is installed but stopped, and a tool whose check fails, without failing the list', async () => {
    const { host } = await mac(
      {
        ...ANSWERS,
        'docker info --format {{.ServerVersion}}': new Error('Cannot connect to the Docker daemon'),
        'terraform version': new Error('spawn timed out\nsecond line'),
      },
      ['docker', 'terraform'],
    );
    const daemon = await start(host);
    const { body } = await api(daemon).get('/machine/local-tools');
    const byId = Object.fromEntries(body.data.map((tool: { id: string }) => [tool.id, tool]));
    expect(byId.docker).toMatchObject({ found: true, detail: 'installed, not running' });
    expect(byId.terraform).toMatchObject({ found: true, version: null, detail: 'could not read: spawn timed out' });
  });

  it('asks the tools their own commands and never reads a config file or a credential', async () => {
    const { host, calls } = await mac(ANSWERS, ['docker', 'kubectl', 'terraform', 'aws']);
    const daemon = await start(host);
    await api(daemon).get('/machine/local-tools');
    expect(calls.sort()).toEqual(Object.keys(ANSWERS).sort());
  });

  it('gives the slow Python CLIs (az, gcloud) more time than the quick tools, since az takes 12 seconds on a cold start', async () => {
    const { host, limits } = await mac(
      {
        'docker --version': 'Docker version 27.1.1',
        'docker context show': 'colima',
        'docker info --format {{.ServerVersion}}': '27.1.1',
        'helm version --short': 'v3.15.0',
        'az --version': 'azure-cli                         2.93.0',
        'gcloud --version': 'Google Cloud SDK 594.0.1',
      },
      ['docker', 'helm', 'az', 'gcloud'],
    );
    const daemon = await start(host);
    const { body } = await api(daemon).get('/machine/local-tools');
    const byId = Object.fromEntries(body.data.map((tool: { id: string }) => [tool.id, tool]));
    expect(byId.az).toMatchObject({ found: true, version: '2.93.0', detail: null });
    expect(limits['az --version']).toBeGreaterThanOrEqual(30_000);
    expect(limits['gcloud --version']).toBeGreaterThanOrEqual(30_000);
    for (const key of ['docker --version', 'docker context show', 'helm version --short']) {
      expect(limits[key], key).toBeLessThanOrEqual(10_000);
    }
  });

  it('says a tool took too long in plain words, not as a failed command with its path', async () => {
    await expect(new MacHost().exec('/bin/sleep', ['5'], process.env, 150)).rejects.toThrow('took longer than 150 ms');
    await expect(new MacHost().exec('/bin/sleep', ['5'], process.env, 1500)).rejects.toThrow('took longer than 1.5 s');
    // Any other failure keeps its own message.
    await expect(new MacHost().exec('/bin/sh', ['-c', 'echo nope >&2; exit 3'], process.env, 5000)).rejects.toThrow(
      /nope|Command failed/,
    );
  });

  it('reads again on Refresh, and keeps nothing in the database', async () => {
    const { host, calls } = await mac(ANSWERS, ['docker']);
    const daemon = await start(host);
    await api(daemon).get('/machine/local-tools');
    const before = calls.length;
    const refreshed = await api(daemon).post('/machine/local-tools/refresh', {});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.find((tool: { id: string }) => tool.id === 'docker')).toMatchObject({ found: true });
    expect(calls.length).toBeGreaterThan(before);
  });

  it('tells a Session’s own runs what the Mac has, with the kube contexts, and a job without them', async () => {
    const { host } = await mac(ANSWERS, ['docker', 'kubectl', 'terraform']);
    const daemon = await start(host);
    await api(daemon).get('/machine/local-tools');
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'what is running?');
    const prompt = promptOf(daemon);
    expect(prompt).toContain('Tools on this Mac.');
    expect(prompt).toContain('docker (27.1.1');
    expect(prompt).toContain('context colima');
    expect(prompt).toContain('2 contexts, current prod-cluster: prod-cluster, dev-cluster');
    expect(prompt).toContain('terraform (v1.9.5)');
    expect(prompt).not.toContain('helm (');
  });

  it('says nothing when the Mac has none of them', async () => {
    const { host } = await mac({}, []);
    const daemon = await start(host);
    const { body } = await api(daemon).get('/machine/local-tools');
    expect(body.data.every((tool: { found: boolean }) => !tool.found)).toBe(true);
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'hello');
    expect(promptOf(daemon)).not.toContain('Tools on this Mac');
  });

  describe('marking a Kubernetes context PROD', () => {
    const kubeItems = async (daemon: AgentDaemon) =>
      ((await api(daemon).get('/machine/local-tools')).body.data as LocalTool[]).find((tool) => tool.id === 'kubectl')
        ?.items;
    const mark = (daemon: AgentDaemon, context: string, prod: boolean) =>
      api(daemon).put('/machine/local-tools/kubectl/prod', { context, prod });

    it('marks and unmarks a context, and the mark survives a restart of the daemon', async () => {
      const { host } = await mac(ANSWERS, ['kubectl']);
      const first = await start(host);
      expect((await mark(first, 'dev-cluster', true)).status).toBe(204);
      expect(await kubeItems(first)).toEqual([
        { name: 'prod-cluster', note: 'current', prod: false },
        { name: 'dev-cluster', note: null, prod: true },
      ]);
      const { dataDir } = first;
      await first.stop();
      running.splice(running.indexOf(first), 1);

      const second = await start(host, dataDir);
      expect((await kubeItems(second))?.map((item) => item.prod)).toEqual([false, true]);
      expect((await mark(second, 'dev-cluster', false)).status).toBe(204);
      // Unmarking what is not marked changes nothing.
      expect((await mark(second, 'prod-cluster', false)).status).toBe(204);
      expect((await kubeItems(second))?.map((item) => item.prod)).toEqual([false, false]);
    });

    it('takes a context of one to 200 characters and a true or false', async () => {
      const { host } = await mac(ANSWERS, ['kubectl']);
      const daemon = await start(host);
      for (const body of [
        {},
        { context: '', prod: true },
        { context: 'x'.repeat(201), prod: true },
        { context: 'dev-cluster' },
        { context: 'dev-cluster', prod: 'yes' },
        { context: 4, prod: true },
      ]) {
        const res = await api(daemon).put('/machine/local-tools/kubectl/prod', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.error.code).toBe('validation_failed');
      }
      expect((await kubeItems(daemon))?.every((item) => !item.prod)).toBe(true);
    });

    it('tells the agent which contexts always ask', async () => {
      const { host } = await mac(ANSWERS, ['docker', 'kubectl']);
      const daemon = await start(host);
      await mark(daemon, 'prod-cluster', true);
      const id = daemon.createSession({ access_mode: AccessMode.Full });
      await converse(daemon, id, 'what is running?');
      expect(promptOf(daemon)).toContain(
        '2 contexts, current prod-cluster: prod-cluster (PROD: changes always ask), dev-cluster',
      );
    });
  });

  describe('installing', () => {
    /** A Homebrew that puts the named tools on the PATH, as an install does. */
    const putOnPath = (names: string[], answers: Record<string, string>) => async (bin: string) => {
      for (const name of names) {
        const file = path.join(bin, name);
        await writeFile(file, '#!/bin/sh\n');
        await chmod(file, 0o755);
      }
      Object.assign(ANSWERS_LIVE, answers);
    };
    const ANSWERS_LIVE: Record<string, string | Error> = {};
    const listOf = async (daemon: AgentDaemon): Promise<LocalTool[]> =>
      (await api(daemon).get('/machine/local-tools')).body.data;
    const row = (list: LocalTool[], id: string) => list.find((tool) => tool.id === id);

    it('lists a tool that is not installed, installs it with its fixed Homebrew command, and reads it again', async () => {
      const { host, brewed } = await mac(
        ANSWERS_LIVE,
        ['brew'],
        putOnPath(['kubectl'], {
          'kubectl version --client': 'Client Version: v1.31.0',
          'kubectl config get-contexts -o name': 'dev\n',
          'kubectl config current-context': 'dev\n',
        }),
      );
      const daemon = await start(host);
      expect(row(await listOf(daemon), 'kubectl')).toMatchObject({ found: false, installing: false });
      const started = await api(daemon).post('/machine/local-tools/install', { ids: ['kubectl'] });
      expect(started.status).toBe(202);
      await until(
        async () => row(await listOf(daemon), 'kubectl'),
        (tool) => tool?.found === true && tool.installing === false,
        'kubectl to be installed',
      );
      expect(brewed).toEqual([['install', 'kubernetes-cli']]);
      expect(row(await listOf(daemon), 'kubectl')).toMatchObject({ version: 'v1.31.0', detail: null });
    });

    it('installs several one at a time, and each tool has its own command', async () => {
      const { host, brewed } = await mac({}, ['brew']);
      const daemon = await start(host);
      await api(daemon).post('/machine/local-tools/install', {
        ids: ['docker', 'terraform', 'gcloud', 'az', 'aws', 'tofu', 'helm', 'kubectl'],
      });
      await until(
        async () => brewed.length,
        (count) => count === 8,
        'every install to run',
      );
      expect(brewed).toEqual([
        ['install', 'docker', 'colima'],
        ['install', 'hashicorp/tap/terraform'],
        ['install', '--cask', 'gcloud-cli'],
        ['install', 'azure-cli'],
        ['install', 'awscli'],
        ['install', 'opentofu'],
        ['install', 'helm'],
        ['install', 'kubernetes-cli'],
      ]);
    });

    it('shows the row as installing while Homebrew runs, and refuses a second request meanwhile', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { host } = await mac({}, ['brew'], () => gate);
      const daemon = await start(host);
      await api(daemon).post('/machine/local-tools/install', { ids: ['helm'] });
      expect(row(await listOf(daemon), 'helm')).toMatchObject({ found: false, installing: true });
      const second = await api(daemon).post('/machine/local-tools/install', { ids: ['az'] });
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('invalid_state');
      release();
      await until(
        async () => row(await listOf(daemon), 'helm'),
        (tool) => tool?.installing === false,
        'the install to end',
      );
    });

    it('shows why an install failed on its row, until the next try', async () => {
      const { host } = await mac({}, ['brew'], async () => {
        throw new Error('Error: No available formula\nsecond line');
      });
      const daemon = await start(host);
      await api(daemon).post('/machine/local-tools/install', { ids: ['helm'] });
      const failed = await until(
        async () => row(await listOf(daemon), 'helm'),
        (tool) => tool?.installing === false && tool.detail !== null,
        'the failure',
      );
      expect(failed).toMatchObject({ found: false, detail: 'install failed: Error: No available formula' });
    });

    it('skips a tool that is already installed, and refuses when Homebrew is missing', async () => {
      const present = await mac(ANSWERS, ['brew', 'docker', 'kubectl', 'terraform', 'aws']);
      const one = await start(present.host);
      const skipped = await api(one).post('/machine/local-tools/install', { ids: ['kubectl'] });
      expect(skipped.status).toBe(202);
      expect(present.brewed).toEqual([]);

      const none = await mac({}, []);
      const two = await start(none.host);
      const refused = await api(two).post('/machine/local-tools/install', { ids: ['helm'] });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain('Homebrew is missing');
      expect(none.brewed).toEqual([]);
    });

    it('takes only known ids, one to seventeen of them', async () => {
      const { host, brewed } = await mac({}, ['brew']);
      const daemon = await start(host);
      const tooMany = { ids: new Array(18).fill('helm') };
      for (const body of [
        { ids: [] },
        { ids: ['rm -rf /'] },
        { ids: ['helm', 'nope'] },
        {},
        { ids: 'helm' },
        tooMany,
      ]) {
        const res = await api(daemon).post('/machine/local-tools/install', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.error.code).toBe('validation_failed');
      }
      expect(brewed).toEqual([]);
    });
  });
});

describe('Connector programs on this Mac', () => {
  const listOf = async (daemon: AgentDaemon): Promise<LocalTool[]> =>
    (await api(daemon).get('/machine/local-tools')).body.data;
  const row = (list: LocalTool[], id: string) => list.find((tool) => tool.id === id);

  it('lists the nine after the eight tools, each with its version and the Connectors that use it', async () => {
    const { host } = await mac(PROGRAM_ANSWERS, PROGRAMS);
    const daemon = await start(host);
    const list = await listOf(daemon);
    expect(list.map((tool) => tool.id)).toEqual([
      'docker',
      'kubectl',
      'helm',
      'terraform',
      'tofu',
      'aws',
      'gcloud',
      'az',
      ...PROGRAMS,
    ]);
    expect(list.slice(8).every((tool) => tool.kind === 'connector' && tool.found)).toBe(true);
    expect(list.slice(0, 8).every((tool) => tool.kind === 'tool' && tool.used_by.length === 0)).toBe(true);
    const seen = Object.fromEntries(list.slice(8).map((tool) => [tool.id, [tool.version, tool.used_by]]));
    expect(seen).toEqual({
      pup: ['2.3.5', ['Datadog']],
      gh: ['2.101.0', ['GitHub']],
      'github-mcp-server': ['2.0.3', ['GitHub']],
      glab: ['1.131.0', ['GitLab']],
      bkt: ['0.36.0', ['Bitbucket']],
      slashdocs: ['v0.4.0', ['slashdocs']],
      uvx: ['0.13.6', ['CloudWatch logs']],
      npx: ['11.17.0', ['Render', 'Terraform']],
      brew: ['7.0.15', ['GitHub', 'GitLab']],
    });
  });

  it('asks each program only its own version command, and nothing else', async () => {
    const { host, calls } = await mac(PROGRAM_ANSWERS, PROGRAMS);
    const daemon = await start(host);
    await listOf(daemon);
    expect(calls.sort()).toEqual(Object.keys(PROGRAM_ANSWERS).sort());
  });

  it('reads a missing program as not installed, and says where to get the ones the console cannot install', async () => {
    const { host } = await mac({}, []);
    const daemon = await start(host);
    const list = await listOf(daemon);
    for (const id of PROGRAMS) expect(row(list, id), id).toMatchObject({ found: false, version: null, detail: null });
    for (const id of ['gh', 'github-mcp-server', 'glab', 'uvx']) {
      expect(row(list, id), id).toMatchObject({ installable: true, hint: null });
    }
    expect(row(list, 'pup')).toMatchObject({
      installable: false,
      hint: expect.stringContaining('github.com/datadog-labs/pup'),
    });
    expect(row(list, 'bkt')).toMatchObject({
      installable: false,
      hint: expect.stringContaining('github.com/avivsinai/bitbucket-cli'),
    });
    expect(row(list, 'slashdocs')).toMatchObject({
      installable: false,
      hint: expect.stringContaining('slashdocs CLI'),
    });
    expect(row(list, 'npx')).toMatchObject({ installable: false, hint: expect.stringContaining('Node.js') });
    expect(row(list, 'brew')).toMatchObject({ installable: false, hint: expect.stringContaining('brew.sh') });
    // The eight tools are all installable, with no hint.
    expect(list.slice(0, 8).every((tool) => tool.installable && tool.hint === null)).toBe(true);
  });

  it('reads a program whose check fails without failing the list', async () => {
    const { host } = await mac({ ...PROGRAM_ANSWERS, 'pup --version': new Error('took longer than 8 s') }, PROGRAMS);
    const daemon = await start(host);
    expect(row(await listOf(daemon), 'pup')).toMatchObject({
      found: true,
      version: null,
      detail: 'could not read: took longer than 8 s',
    });
  });

  it('does not tell the agent about them, and says nothing when only they are installed', async () => {
    const both = await mac({ ...ANSWERS, ...PROGRAM_ANSWERS }, ['docker', 'terraform', ...PROGRAMS]);
    const daemon = await start(both.host);
    await listOf(daemon);
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'what is installed?');
    const prompt = promptOf(daemon);
    expect(prompt).toContain('docker (27.1.1');
    expect(prompt).toContain('terraform (v1.9.5)');
    for (const name of PROGRAMS) expect(prompt, name).not.toContain(`${name} (`);

    const only = await mac(PROGRAM_ANSWERS, PROGRAMS);
    const second = await start(only.host);
    await listOf(second);
    const other = second.createSession({ access_mode: AccessMode.Full });
    await converse(second, other, 'hello');
    expect(promptOf(second)).not.toContain('Tools on this Mac');
  });

  describe('installing', () => {
    it('installs the ones Homebrew has, each with its own fixed command', async () => {
      const { host, brewed } = await mac({}, ['brew']);
      const daemon = await start(host);
      const started = await api(daemon).post('/machine/local-tools/install', {
        ids: ['gh', 'glab', 'github-mcp-server', 'uvx'],
      });
      expect(started.status).toBe(202);
      await until(
        async () => brewed.length,
        (count) => count === 4,
        'every install to run',
      );
      expect(brewed).toEqual([
        ['install', 'gh'],
        ['install', 'glab'],
        ['install', 'github-mcp-server'],
        ['install', 'uv'],
      ]);
    });

    it('refuses a program the console cannot install, names where to get it, and runs nothing', async () => {
      const { host, brewed } = await mac({}, ['brew']);
      const daemon = await start(host);
      for (const ids of [['pup'], ['gh', 'bkt'], ['slashdocs'], ['npx'], ['brew']]) {
        const res = await api(daemon).post('/machine/local-tools/install', { ids });
        expect(res.status, ids.join()).toBe(400);
        expect(res.body.error.code).toBe('validation_failed');
      }
      const named = await api(daemon).post('/machine/local-tools/install', { ids: ['pup'] });
      expect(named.body.error.message).toContain('github.com/datadog-labs/pup');
      expect(brewed).toEqual([]);
    });

    it('skips a program that is already installed', async () => {
      const { host, brewed } = await mac(PROGRAM_ANSWERS, ['brew', 'gh']);
      const daemon = await start(host);
      const res = await api(daemon).post('/machine/local-tools/install', { ids: ['gh'] });
      expect(res.status).toBe(202);
      expect(brewed).toEqual([]);
    });
  });
});
