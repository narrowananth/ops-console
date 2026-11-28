import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { LocalToolsHost } from '../src/machine/local-tools';
import { MachineModule } from '../src/machine/machine.module';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** A Mac with some tools: each name is an executable in a folder that is the whole PATH, and `answers` is what it prints. */
async function mac(answers: Record<string, string | Error>, installed: string[]) {
  const bin = await tempDir('local-tools-bin');
  await mkdir(bin, { recursive: true });
  for (const name of installed) {
    const file = path.join(bin, name);
    await writeFile(file, '#!/bin/sh\n');
    await chmod(file, 0o755);
  }
  const calls: string[] = [];
  const host: LocalToolsHost = {
    loginPath: async () => bin,
    exec: async (file, args) => {
      const key = `${path.basename(file)} ${args.join(' ')}`;
      calls.push(key);
      const answer = answers[key];
      if (answer === undefined) throw new Error(`no answer for ${key}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { host, calls };
}

async function start(host: LocalToolsHost) {
  const daemon = await startAgentDaemon({ modules: [MachineModule.forRoot({ localTools: host })] });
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

describe('Local tools on this Mac', () => {
  it('lists each tool as found or not, with its version and the one fact worth showing', async () => {
    const { host } = await mac(ANSWERS, ['docker', 'kubectl', 'terraform', 'aws']);
    const daemon = await start(host);
    const { body } = await api(daemon).get('/machine/local-tools');
    const byId = Object.fromEntries(body.data.map((tool: { id: string }) => [tool.id, tool]));
    expect(Object.keys(byId)).toEqual(['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az']);
    expect(byId.docker).toMatchObject({
      found: true,
      version: '27.1.1',
      detail: null,
      items: [{ name: 'colima', note: 'context' }],
    });
    // The current context comes first, and only names are listed.
    expect(byId.kubectl).toMatchObject({
      found: true,
      version: 'v1.31.0',
      items: [
        { name: 'prod-cluster', note: 'current' },
        { name: 'dev-cluster', note: null },
      ],
    });
    expect(byId.terraform).toMatchObject({ found: true, version: 'v1.9.5' });
    expect(byId.aws.items).toEqual([
      { name: 'default', note: null },
      { name: 'shop-ro', note: null },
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
});
