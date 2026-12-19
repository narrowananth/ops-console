import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FileClaudeCredentials,
  MacClaudeCredentials,
  systemClaudeCredentials,
} from '../src/connectors/claude-credentials';

const URL = 'https://mcp.example.com/mcp';

/** What Claude Code writes to `.credentials.json`: its own sign-in and its MCP servers' sign-ins. */
const credentials = JSON.stringify({
  claudeAiOauth: { accessToken: 'claude-token', expiresAt: 1_900_000_000_000 },
  mcpOAuth: {
    'example|abc': { serverName: 'example', serverUrl: `${URL}/`, accessToken: 'mcp-token', expiresAt: 1_900_000_000 },
  },
});

async function folderWith(content: string | null): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'claude-config-'));
  if (content !== null) await writeFile(path.join(folder, '.credentials.json'), content);
  return folder;
}

describe('Claude Code sign-ins from a file (Linux and Windows)', () => {
  it("reads an account folder's Claude sign-in and MCP sign-ins", async () => {
    const folder = await folderWith(credentials);
    const reader = new FileClaudeCredentials('/nowhere', {});
    expect(await reader.claudeToken(folder)).toEqual({ accessToken: 'claude-token', expiresAt: 1_900_000_000_000 });
    expect(await reader.mcpSignIn('example', URL, folder)).toEqual({
      token: { accessToken: 'mcp-token', expiresAt: 1_900_000_000_000 },
    });
    expect(await reader.mcpSignIn('other', URL, folder)).toEqual({ none: true });
  });

  it('reads a missing file as no sign-in', async () => {
    const folder = await folderWith(null);
    const reader = new FileClaudeCredentials('/nowhere', {});
    expect(await reader.mcpSignIn('example', URL, folder)).toEqual({
      unread: 'Claude Code keeps no sign-in item for this account',
    });
    expect(await reader.claudeToken(folder)).toBeNull();
    expect(await reader.mcpToken('example', URL, folder)).toBeNull();
  });

  it('reads Claude Code with no account folder from CLAUDE_CONFIG_DIR, else ~/.claude', async () => {
    const configDir = await folderWith(credentials);
    expect(
      await new FileClaudeCredentials('/nowhere', { CLAUDE_CONFIG_DIR: configDir }).mcpToken('example', URL),
    ).toEqual({ accessToken: 'mcp-token', expiresAt: 1_900_000_000_000 });
    const home = await mkdtemp(path.join(tmpdir(), 'home-'));
    await mkdir(path.join(home, '.claude'));
    await writeFile(path.join(home, '.claude', '.credentials.json'), credentials);
    expect(await new FileClaudeCredentials(home, {}).mcpToken('example', URL)).toEqual({
      accessToken: 'mcp-token',
      expiresAt: 1_900_000_000_000,
    });
  });

  it('is what Linux and Windows use; macOS reads the Keychain item', () => {
    expect(systemClaudeCredentials('linux')).toBeInstanceOf(FileClaudeCredentials);
    expect(systemClaudeCredentials('win32')).toBeInstanceOf(FileClaudeCredentials);
    expect(systemClaudeCredentials('darwin')).toBeInstanceOf(MacClaudeCredentials);
  });
});
