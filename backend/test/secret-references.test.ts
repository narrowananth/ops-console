import { readFileSync } from 'node:fs';
import path from 'node:path';
import { secretsOverviewSchema } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { OnePassword } from '../src/secrets/onepassword';
import { ResolvingKeychain, referencesIn, SecretResolver } from '../src/secrets/secret-references';
import { forgetSecrets, maskSecrets } from '../src/secrets/secret-values';
import { FakeKeychain } from './fakes/keychain';
import { fakeProgram, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const OP = fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs'));

async function logged(): Promise<{ log: string; runs: () => string[][] }> {
  const log = path.join(await tempDir(), 'op.log');
  process.env.FAKE_OP_LOG = log;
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
  delete process.env.FAKE_OP_LOG;
  forgetSecrets();
});

const onePassword = (account = '') =>
  new OnePassword(
    async () => OP,
    () => account,
  );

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

  it('checks a reference without giving back the secret', async () => {
    const resolver = new SecretResolver([onePassword()]);
    expect(await resolver.check('op://Dev/db/password')).toEqual({
      ok: true,
      message: 'It resolved to a secret of 13 characters.',
    });
    expect((await resolver.check('op://Dev/gone/password')).ok).toBe(false);
  });

  it('passes the account named in Settings to op', async () => {
    const { runs } = await logged();
    await onePassword('team.example.com').read(['op://Dev/db/user']);
    expect(runs()[0]).toEqual(['read', '--no-newline', '--account', 'team.example.com', 'op://Dev/db/user']);
    const status = await onePassword('other.example.com').status();
    expect(status.signed_in_as).toBeNull();
    expect(status.problem).toContain('Not signed in to other.example.com');
  });

  it('says when op is not installed', async () => {
    const status = await new OnePassword(
      async () => null,
      () => '',
    ).status();
    expect(status).toMatchObject({ version: null, problem: 'The 1Password CLI (op) is not installed.' });
  });

  it('gives every Keychain reader the secret while the item keeps the reference', async () => {
    const stored = new FakeKeychain();
    const keychain = new ResolvingKeychain(stored, new SecretResolver([onePassword()]));
    await keychain.set('mcp:postgres', '{"PGPASSWORD":"op://Dev/db/password"}');
    await keychain.set('connection:plain', 'a-plain-password');
    expect(await keychain.get('mcp:postgres')).toBe('{"PGPASSWORD":"s3cr3t-pass-1"}');
    expect(stored.values.get('mcp:postgres')).toBe('{"PGPASSWORD":"op://Dev/db/password"}');
    expect(keychain.uses()).toEqual([{ key: 'mcp:postgres', references: ['op://Dev/db/password'] }]);
    await keychain.delete('mcp:postgres');
    expect(keychain.uses()).toEqual([]);
  });
});

describe('Settings › Secrets', () => {
  const running: TestDaemon[] = [];
  afterEach(async () => {
    for (const daemon of running.splice(0)) await daemon.stop();
  });

  it('shows 1Password, saves its account and checks a reference', async () => {
    const daemon = await startTestDaemon({ op: OP });
    running.push(daemon);
    const auth = { Authorization: `Bearer ${daemon.token}` };
    const overview = await request(daemon.url).get('/api/secrets').set(auth).expect(200);
    const [provider] = secretsOverviewSchema.parse(overview.body.data).providers;
    expect(provider).toMatchObject({
      id: 'onepassword',
      version: '2.30.0',
      signed_in_as: 'ops@example.com on team.example.com',
    });

    await request(daemon.url)
      .put('/api/secrets/onepassword-account')
      .set(auth)
      .send({ account: 'nobody.example.com' })
      .expect(200);
    const after = await request(daemon.url).get('/api/secrets').set(auth).expect(200);
    expect(after.body.data.providers[0]).toMatchObject({ account: 'nobody.example.com', signed_in_as: null });
    await request(daemon.url)
      .put('/api/secrets/onepassword-account')
      .set(auth)
      .send({ account: 'team.example.com' })
      .expect(200);

    const check = await request(daemon.url)
      .post('/api/secrets/checks')
      .set(auth)
      .send({ reference: 'op://Dev/db/password' })
      .expect(200);
    expect(check.body.data).toEqual({ ok: true, message: 'It resolved to a secret of 13 characters.' });
    expect(JSON.stringify(check.body)).not.toContain('s3cr3t');
    await request(daemon.url).post('/api/secrets/checks').set(auth).send({ reference: 'not a reference' }).expect(400);
  });
});
