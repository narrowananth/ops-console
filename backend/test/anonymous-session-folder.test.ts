import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
    ],
  });
  running.push(daemon);
  return daemon;
}

describe('a Session with no Repo', () => {
  it('takes its working folder with it when it is deleted, and leaves the others’', async () => {
    const daemon = await start();
    const http = api(daemon);
    const make = async () => (await http.post('/sessions', { kind: 'anonymous' })).body.data.id as string;
    const [gone, kept] = [await make(), await make()];
    // A clone the agent made in the folder goes too.
    const clone = path.join(daemon.dataDir, 'anonymous', gone, 'orders-api', '.git');
    await mkdir(clone, { recursive: true });
    await writeFile(path.join(clone, 'HEAD'), 'ref: refs/heads/main\n');
    expect(existsSync(path.join(daemon.dataDir, 'anonymous', gone))).toBe(true);

    expect((await http.delete(`/sessions/${gone}`)).status).toBe(204);
    // The Session's removal hooks run after the answer, so the folder goes a moment later.
    await until(
      async () => existsSync(path.join(daemon.dataDir, 'anonymous', gone)),
      (there) => !there,
      'the Session’s folder to be deleted',
    );
    expect(existsSync(path.join(daemon.dataDir, 'anonymous', kept))).toBe(true);
  });
});
