import { afterEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../src/keychain/keychain';
import { maskKeychainValues, rememberKeychainValue } from '../src/secrets/keychain-secrets';
import {
  forgetSecrets,
  maskJsonText,
  maskJsonValue,
  maskSecrets,
  rememberSecret,
  SecretStream,
} from '../src/secrets/secret-values';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';

const SECRET = 'pa"ss/word+example-1';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  forgetSecrets();
});

describe('masking stored secrets', () => {
  it('masks a value as it is, JSON-escaped, URL-encoded and in base64', () => {
    rememberSecret(SECRET);
    expect(maskSecrets(`password ${SECRET} here`)).toBe('password [redacted] here');
    expect(maskSecrets(JSON.stringify({ dsn: `postgres://app:${SECRET}@db.example.com` }))).not.toContain('pa\\"ss');
    expect(maskSecrets(`?p=${encodeURIComponent(SECRET)}`)).toBe('?p=[redacted]');
    expect(maskSecrets(Buffer.from(SECRET).toString('base64'))).toContain('[redacted]');
  });

  it('skips a value under 6 characters, and masks the longer of two overlapping values first', () => {
    rememberSecret('abc12');
    expect(maskSecrets('abc12')).toBe('abc12');
    rememberSecret('token-example');
    rememberSecret('token-example-longer');
    expect(maskSecrets('a token-example-longer b')).toBe('a [redacted] b');
  });

  it('takes only the secret fields of a JSON object, and the env vars of an MCP Server but not its command', () => {
    rememberSecret(JSON.stringify({ access_token: 'oauth-example-token', host: 'db.example.com' }));
    expect(maskSecrets('oauth-example-token db.example.com')).toBe('[redacted] db.example.com');
    rememberKeychainValue('mcp:orders-db', JSON.stringify({ DSN: 'postgres://u:dsn-example-pw@h/db' }));
    rememberKeychainValue('mcp-argv:orders-db', 'npx -y example-server');
    expect(maskSecrets('postgres://u:dsn-example-pw@h/db')).toBe('[redacted]');
    expect(maskSecrets('npx -y example-server')).toBe('npx -y example-server');
  });

  it("leaves an MCP Server's setting words, such as `disabled`, and masks its other env values", () => {
    rememberKeychainValue(
      'mcp:docs-db',
      JSON.stringify({
        CONNECTION_STRING: 'mongodb://u:conn-example-pw@h/db',
        TELEMETRY: 'disabled',
        MODE: 'Production',
      }),
    );
    expect(maskSecrets('OS disabled + opt-in, Production build')).toBe('OS disabled + opt-in, Production build');
    expect(maskSecrets('mongodb://u:conn-example-pw@h/db')).toBe('[redacted]');
  });

  it('keeps JSON valid, and hands back the same value when it holds no secret', () => {
    rememberSecret(SECRET);
    const masked = maskJsonText(JSON.stringify({ note: `uses ${SECRET}` }));
    expect(JSON.parse(masked)).toEqual({ note: 'uses [redacted]' });
    const plain = { note: 'nothing here' };
    expect(maskJsonValue(plain)).toBe(plain);
    expect(maskJsonValue({ list: [SECRET] })).toEqual({ list: ['[redacted]'] });
  });

  it("leaves the console's own fixed words in their fields, and masks the same word everywhere else", () => {
    // A local Postgres often has `postgres` as its password.
    rememberSecret('postgres');
    rememberSecret('datadog');
    // A local ClickHouse often has `default` as its password; a Session's Interaction mode is `default` too.
    rememberSecret('default');
    expect(maskJsonValue({ interaction_mode: 'default', title: 'default' })).toEqual({
      interaction_mode: 'default',
      title: '[redacted]',
    });
    expect(
      maskJsonValue({
        type: 'postgres',
        access: 'read',
        status: 'ok',
        config: { user: 'postgres', database: 'postgres' },
        status_detail: 'postgres refused the sign-in',
        kind: 'postgres',
        connectors: [{ id: 'datadog', name: 'datadog' }],
      }),
    ).toEqual({
      type: 'postgres',
      access: 'read',
      status: 'ok',
      config: { user: '[redacted]', database: '[redacted]' },
      status_detail: '[redacted] refused the sign-in',
      kind: '[redacted]',
      connectors: [{ id: 'datadog', name: '[redacted]' }],
    });
    // Only the whole fixed word is spared, and only in its own field.
    expect(maskJsonValue({ type: 'postgres-example', id: 'postgres' })).toEqual({
      type: '[redacted]-example',
      id: '[redacted]',
    });
    expect(JSON.parse(maskJsonText(JSON.stringify({ type: 'postgres', note: 'postgres' })))).toEqual({
      type: 'postgres',
      note: '[redacted]',
    });
    expect(maskSecrets('type postgres')).toBe('type [redacted]');
  });

  it("never masks a field's name, so a secret such as `secret` leaves `secret_stored` as it is", () => {
    rememberSecret('secret');
    expect(maskJsonValue({ secret_stored: true, note: 'my secret', 'odd secret key': 1 })).toEqual({
      secret_stored: true,
      note: 'my [redacted]',
      'odd [redacted] key': 1,
    });
  });

  it('masks a secret split across pieces of process output', () => {
    rememberSecret('split-secret-example');
    const stream = new SecretStream();
    const out = [stream.push('before split-sec'), stream.push('ret-example after'), stream.end()].join('');
    expect(out).toBe('before [redacted] after');
    expect(out).not.toContain('split-sec');
  });

  it('masks every Keychain value it sees, then reads the rest once the handover is done', async () => {
    const items = new Map([
      ['connection:a', 'conn-example-secret'],
      ['mcp-argv:x', 'not-a-secret-command'],
      ['connection:b', 'broken'],
    ]);
    let watcher: ((key: string, value: string) => void) | null = null;
    let release = () => {};
    const handover = { idle: () => new Promise<void>((resolve) => (release = resolve)) };
    const read: string[] = [];
    const keychain = {
      watchValues: (listener: (key: string, value: string) => void) => {
        watcher = listener;
      },
      manifest: () => [...items.keys()],
      get: async (key: string) => {
        read.push(key);
        if (key === 'connection:b') throw new Error('timed out');
        const value = items.get(key) ?? null;
        if (value !== null) watcher?.(key, value);
        return value;
      },
    } as unknown as Keychain;
    const stop = maskKeychainValues(keychain, handover);
    expect(read).toEqual([]);
    release();
    await until(
      async () => read,
      (keys) => keys.length === 2,
      'the warm-up reads',
    );
    expect(read).toEqual(['connection:a', 'connection:b']);
    expect(maskSecrets('conn-example-secret')).toBe('[redacted]');
    stop();
  });

  it('masks a stored secret in what the API answers', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    rememberSecret('api-example-secret');
    const id = daemon.createSession();
    await api(daemon).patch(`/sessions/${id}`, { title: 'deploy with api-example-secret' });
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.title).toBe('deploy with [redacted]');
  });
});
