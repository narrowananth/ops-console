import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Agent } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { OnePassword } from '../src/secrets/onepassword';
import { ResolvingKeychain, referencesIn, SecretResolver } from '../src/secrets/secret-references';
import { forgetSecrets, maskSecrets } from '../src/secrets/secret-values';
import { FakeKeychain } from './fakes/keychain';
import { fakeProgram, tempDir, writeProgram } from './helpers';

const OP = fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs'));

async function logged(): Promise<{ log: string; runs: () => string[][] }> {
  const log = path.join(await tempDir(), 'op.log');
  process.env.OP_FAKE_LOG = log;
  return {
    log,
    runs: () => {
      try {
        return readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    },
  };
}

afterEach(() => {
  delete process.env.OP_FAKE_LOG;
  vi.unstubAllEnvs();
  forgetSecrets();
});

const onePassword = () => new OnePassword(async () => OP);

describe('Secret references', () => {
  it('finds a reference as the whole value or as strings in JSON', () => {
    expect(referencesIn('op://Dev/db/password')).toEqual(['op://Dev/db/password']);
    expect(referencesIn('{"PGPASSWORD":"op://Dev/db/password","PGUSER":"op://Dev/db/user","MODE":"on"}')).toEqual([
      'op://Dev/db/password',
      'op://Dev/db/user',
    ]);
    expect(referencesIn('plain-secret-value')).toEqual([]);
    expect(referencesIn('op://only-a-vault')).toEqual([]);
  });

  it('reads one reference with op read, several with one op inject, and masks what it read', async () => {
    const { runs } = await logged();
    const resolver = new SecretResolver([onePassword()]);
    expect(await resolver.resolve('op://Dev/db/password')).toBe('s3cr3t-pass-1');
    const env = JSON.parse(
      await resolver.resolve('{"A":"op://Dev/db/user","B":"op://Dev/key/private","C":"op://Dev/db/password","D":"on"}'),
    );
    expect(env).toEqual({ A: 'admin-user', B: 'line one\nline two', C: 's3cr3t-pass-1', D: 'on' });
    expect(runs().map((args) => args[0])).toEqual(['read', 'inject']);
    expect(maskSecrets('password s3cr3t-pass-1, user admin-user')).toBe('password [redacted], user [redacted]');
    expect(maskSecrets('op://Dev/db/password')).toBe('op://Dev/db/password');
  });

  it('keeps a read secret for a while instead of asking 1Password again', async () => {
    const { runs } = await logged();
    let now = 0;
    const resolver = new SecretResolver([onePassword()], () => now);
    await resolver.resolve('op://Dev/db/password');
    await resolver.resolve('op://Dev/db/password');
    expect(runs()).toHaveLength(1);
    now = 10 * 60_000;
    await resolver.resolve('op://Dev/db/password');
    expect(runs()).toHaveLength(2);
  });

  it('fails a read with 1Password’s own words', async () => {
    const resolver = new SecretResolver([onePassword()]);
    await expect(resolver.resolve('op://Dev/gone/password')).rejects.toThrow(
      '1Password could not read op://Dev/gone/password: "op://Dev/gone/password" isn\'t an item in any vault',
    );
  });

  it("gives op the operator's 1Password names and where things are, and no other name", async () => {
    const op = await writeProgram(
      path.join(await tempDir(), 'op'),
      '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.env));\n',
    );
    const needed = {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_example',
      XDG_CONFIG_HOME: '/tmp/config',
      HTTPS_PROXY: 'http://proxy.example.com:3128',
    };
    const others = { ANTHROPIC_AUTH_TOKEN: 'a-run-token', PGPASSWORD: 'pw', OPS_CONSOLE_PROCESS_ID: 'p1' };
    for (const [name, value] of Object.entries({ ...needed, ...others })) vi.stubEnv(name, value);
    const [seen] = await new OnePassword(async () => op).read(['op://Dev/db/password']);
    const env = JSON.parse(seen ?? '') as Record<string, string>;
    expect(env).toMatchObject(needed);
    for (const name of Object.keys(others)) expect(env).not.toHaveProperty(name);
  });

  it('says when op is not installed', async () => {
    await expect(new OnePassword(async () => null).read(['op://Dev/db/password'])).rejects.toThrow(
      '1Password CLI (op) is not installed',
    );
  });

  it('gives every Keychain reader the secret while the item keeps the reference', async () => {
    const stored = new FakeKeychain();
    const keychain = new ResolvingKeychain(stored, new SecretResolver([onePassword()]));
    await keychain.set('mcp:postgres', '{"PGPASSWORD":"op://Dev/db/password"}');
    await keychain.set('connection:plain', 'a-plain-password');
    expect(await keychain.get('mcp:postgres')).toBe('{"PGPASSWORD":"s3cr3t-pass-1"}');
    expect(stored.values.get('mcp:postgres')).toBe('{"PGPASSWORD":"op://Dev/db/password"}');
    expect(await keychain.get('connection:plain')).toBe('a-plain-password');
  });

  it('gives an account the secret for five minutes, then the one 1Password holds by then', async () => {
    const stored = new FakeKeychain();
    let now = 0;
    let secret = 'first-secret-value';
    const source = { prefix: 'op://', read: async (references: readonly string[]) => references.map(() => secret) };
    const signIns = new AgentSignIns(new ResolvingKeychain(stored, new SecretResolver([source], () => now)));
    const account = { refresh_token: null, expires_at: null, email: '', plan: null, account_id: null, extra: {} };
    await signIns.save(Agent.DeepSeek, 'one', { ...account, access_token: 'op://Dev/deepseek/key' });
    const key = async () => (await signIns.read(Agent.DeepSeek, 'one'))?.access_token;
    expect(await key()).toBe('first-secret-value');
    secret = 'second-secret-value';
    expect(await key()).toBe('first-secret-value');
    now = 5 * 60_000;
    expect(await key()).toBe('second-secret-value');
  });
});
