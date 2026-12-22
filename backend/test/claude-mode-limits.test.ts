import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeModeLimits, managedSettingsFile } from '../src/agent/claude-mode-limits';
import { type AgentDaemon, api, startAgentDaemon, WORKING_DIR } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
});

async function settings(dir: string, name: string, body: unknown): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
}

describe('Claude permission-mode availability', () => {
  it('turns off Full access and Auto where Claude settings disable them, naming the broadest file', async () => {
    const dir = await tempDir();
    const user = await settings(dir, 'user.json', { permissions: { disableBypassPermissionsMode: 'disable' } });
    const project = await settings(dir, 'project.json', { disableAutoMode: 'disable' });
    const managed = await settings(dir, 'managed.json', { permissions: { disableAutoMode: 'disable' } });
    const broken = await settings(dir, 'broken.json', '{ not json');
    expect(
      await claudeModeLimits([
        { file: user, source: 'user' },
        { file: project, source: 'project' },
        { file: managed, source: 'managed' },
        { file: broken, source: 'managed' },
        { file: path.join(dir, 'missing.json'), source: 'user' },
      ]),
    ).toEqual([
      { mode: AccessMode.Full, reason: 'Full access is turned off in your Claude settings.' },
      { mode: AccessMode.Auto, reason: "Auto is turned off in your organization's Claude managed settings." },
    ]);
    // `false` keeps the mode on, and so does no file at all.
    const off = await settings(dir, 'off.json', { permissions: { disableBypassPermissionsMode: false } });
    expect(await claudeModeLimits([{ file: off, source: 'user' }])).toEqual([]);
  });

  it("reads the managed settings from Claude Code's place on each platform", () => {
    expect(managedSettingsFile('darwin')).toBe('/Library/Application Support/ClaudeCode/managed-settings.json');
    expect(managedSettingsFile('linux')).toBe('/etc/claude-code/managed-settings.json');
    expect(managedSettingsFile('win32')).toBe('C:\\Program Files\\ClaudeCode\\managed-settings.json');
  });

  it("lists a Session's limits from its folder's settings and refuses a change to a mode they turn off", async () => {
    // Its own Claude settings folder: the operator's ~/.claude must not decide what this test sees.
    process.env.CLAUDE_CONFIG_DIR = await tempDir();
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    expect((await api(daemon).get(`/sessions/${id}/access-limits`)).body.data).toEqual([]);

    await settings(path.join(WORKING_DIR, '.claude'), 'settings.local.json', {
      permissions: { disableBypassPermissionsMode: 'disable' },
    });
    expect((await api(daemon).get(`/sessions/${id}/access-limits`)).body.data).toEqual([
      { mode: AccessMode.Full, reason: "Full access is turned off in this folder's Claude settings." },
    ]);
    const refused = await api(daemon).patch(`/sessions/${id}`, { access_mode: AccessMode.Full });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('Full access is turned off');
    expect((await api(daemon).patch(`/sessions/${id}`, { access_mode: AccessMode.Auto })).status).toBe(200);
  });
});
