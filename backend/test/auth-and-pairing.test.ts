import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Scope } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsController } from '../src/accounts/accounts.controller';
import { CliProxyController } from '../src/accounts/cliproxy.controller';
import { RelayController } from '../src/accounts/relay.controller';
import { BrowserController } from '../src/browser/browser.controller';
import { isServerInternal, refuseServerInternal } from '../src/common/server-internal';
import { DiagnosticsController } from '../src/diagnostics/diagnostics.controller';
import { tokenHashForProof } from '../src/remote/device-proof';
import { scopeOf } from '../src/remote/route-scope';
import { AgentClisController } from '../src/updates/agent-clis.controller';
import { UpdatesController } from '../src/updates/updates.controller';
import { freePort, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const running: TestDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(dataDir?: string) {
  const daemon = await startTestDaemon(dataDir === undefined ? {} : { dataDir });
  running.push(daemon);
  return daemon;
}

async function stop(daemon: TestDaemon) {
  running.splice(running.indexOf(daemon), 1);
  await daemon.stop();
}

const local = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function lan(daemon: TestDaemon): Promise<string> {
  const port = await freePort();
  const put = await request(daemon.url).put('/api/remote-access').set(local(daemon)).send({ mode: 'lan', port });
  expect(put.status).toBe(200);
  return `http://127.0.0.1:${port}`;
}

/** A Device key as a browser holds one, and the DPoP proofs it signs. */
function deviceKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' });
  return (method: string, url: string, token: string | null, iat = Math.floor(Date.now() / 1000)) => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const head = encode({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } });
    const body = encode({
      jti: randomUUID(),
      htm: method,
      htu: url,
      iat,
      ...(token === null ? {} : { ath: tokenHashForProof(token) }),
    });
    const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return `${head}.${body}.${signature.toString('base64url')}`;
  };
}

async function signIn(daemon: TestDaemon, proof?: string, userAgent = 'Mozilla/5.0 (Macintosh) Chrome/130.0') {
  const code = await request(daemon.url).post('/api/sign-in-codes').set(local(daemon));
  expect(code.status).toBe(201);
  const call = request(daemon.url).post('/api/sign-ins').set('User-Agent', userAgent);
  if (proof !== undefined) call.set('DPoP', proof);
  const made = await call.send({ code: code.body.data.code });
  expect(made.status).toBe(201);
  return made.body.data as { token: string; sign_in: { id: string; bound: boolean; label: string } };
}

describe('sign-ins', () => {
  it('swaps a Sign-in code once for a token that survives a restart and ends on sign-out', async () => {
    const dataDir = await tempDir();
    const first = await start(dataDir);
    const code = await request(first.url).post('/api/sign-in-codes').set(local(first));
    const made = await request(first.url).post('/api/sign-ins').send({ code: code.body.data.code });
    expect(made.status).toBe(201);
    const again = await request(first.url).post('/api/sign-ins').send({ code: code.body.data.code });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('sign_in_code_invalid');

    const { token } = made.body.data;
    await stop(first);
    const second = await start(dataDir);
    const list = await request(second.url).get('/api/sign-ins').set(bearer(token));
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([expect.objectContaining({ current: true, bound: false })]);

    const id = list.body.data[0].id;
    expect((await request(second.url).delete(`/api/sign-ins/${id}`).set(local(second))).status).toBe(204);
    expect((await request(second.url).get('/api/sign-ins').set(bearer(token))).status).toBe(401);
  });

  it('names the browser and never answers a Sign-in code from the Remote port', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const { sign_in } = await signIn(daemon);
    expect(sign_in.label).toBe('Chrome on macOS');

    const code = await request(daemon.url).post('/api/sign-in-codes').set(local(daemon));
    const there = await request(remote).post('/api/sign-ins').send({ code: code.body.data.code });
    expect(there.status).toBe(401);
  });

  it('holds a token bound to a Device key to a fresh, unseen proof for that request', async () => {
    const daemon = await start();
    const prove = deviceKey();
    const { token, sign_in } = await signIn(daemon, prove('POST', `${daemon.url}/api/sign-ins`, null));
    expect(sign_in.bound).toBe(true);
    const url = `${daemon.url}/api/sign-ins`;

    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token))).status).toBe(401);
    const proof = prove('GET', url, token);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', proof)).status).toBe(200);
    // The same proof twice, one for another path, one for another token, and an old one are refused.
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', proof)).status).toBe(401);
    const elsewhere = prove('GET', `${daemon.url}/api/pairing-codes`, token);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', elsewhere)).status).toBe(401);
    const otherToken = prove('GET', url, 'not-the-token');
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', otherToken)).status).toBe(
      401,
    );
    const stale = prove('GET', url, token, Math.floor(Date.now() / 1000) - 6 * 60);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', stale)).status).toBe(401);
    // A copied token signed by another key is refused too.
    const thief = deviceKey()('GET', url, token);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(token)).set('DPoP', thief)).status).toBe(401);
  });

  it('refuses a sign-in whose proof is there but wrong', async () => {
    const daemon = await start();
    const code = await request(daemon.url).post('/api/sign-in-codes').set(local(daemon));
    const bad = deviceKey()('POST', `${daemon.url}/api/pairings`, null);
    const made = await request(daemon.url).post('/api/sign-ins').set('DPoP', bad).send({ code: code.body.data.code });
    expect(made.status).toBe(401);
  });

  it('signs out every Paired device and other Sign-in, keeping the caller’s', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const pairing = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes: [] });
    const paired = await request(remote).post('/api/pairings').send({ code: pairing.body.data.code, name: 'Phone' });
    const mine = await signIn(daemon);
    const other = await signIn(daemon);

    const out = await request(daemon.url).post('/api/sign-outs').set(bearer(mine.token));
    expect(out.status).toBe(200);
    expect(out.body.data).toEqual({ devices: 1, sign_ins: 1 });
    expect((await request(remote).get('/api/remote-access').set(bearer(paired.body.data.token))).status).toBe(401);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(other.token))).status).toBe(401);
    expect((await request(daemon.url).get('/api/sign-ins').set(bearer(mine.token))).status).toBe(200);
  });
});

describe('pairing codes as rows', () => {
  it('lists unused codes without their secret, survives a restart and cancels', async () => {
    const dataDir = await tempDir();
    const first = await start(dataDir);
    await lan(first);
    const made = await request(first.url)
      .post('/api/pairing-codes')
      .set(local(first))
      .send({ scopes: ['sessions'], label: 'Tablet' });
    expect(made.status).toBe(201);
    await stop(first);

    const second = await start(dataDir);
    const list = await request(second.url).get('/api/pairing-codes').set(local(second));
    expect(list.body.data).toEqual([
      expect.objectContaining({ id: made.body.data.id, label: 'Tablet', scopes: ['read', 'sessions'] }),
    ]);
    expect(JSON.stringify(list.body.data)).not.toContain(made.body.data.code);

    const cancel = await request(second.url).delete(`/api/pairing-codes/${made.body.data.id}`).set(local(second));
    expect(cancel.status).toBe(204);
    expect((await request(second.url).get('/api/pairing-codes').set(local(second))).body.data).toEqual([]);
  });

  it('keeps a Pairing address only when Remote access shows it', async () => {
    const daemon = await start();
    await lan(daemon);
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    const wrong = await request(daemon.url)
      .patch('/api/remote-access')
      .set(local(daemon))
      .send({ pairing_address: 'http://203.0.113.9:1' });
    expect(wrong.status).toBe(400);
    const code = await request(daemon.url)
      .post('/api/pairing-codes')
      .set(local(daemon))
      .send({ scopes: [], address: 'http://203.0.113.9:1' });
    expect(code.status).toBe(400);

    const addresses: string[] = view.body.data.addresses;
    if (addresses.length === 0) return;
    const picked = addresses[addresses.length - 1];
    const set = await request(daemon.url)
      .patch('/api/remote-access')
      .set(local(daemon))
      .send({ pairing_address: picked });
    expect(set.body.data.pairing_address).toBe(picked);
    const made = await request(daemon.url).post('/api/pairing-codes').set(local(daemon)).send({ scopes: [] });
    expect(made.body.data.link.startsWith(`${picked}/pair#code=`)).toBe(true);
  });
});

describe('script tokens', () => {
  it('holds only its Scopes on both ports, opens no socket, and stops on revoke', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const issued = await request(daemon.url)
      .post('/api/script-tokens')
      .set(local(daemon))
      .send({ name: 'backup', scopes: [], ttl_days: 7 });
    expect(issued.status).toBe(201);
    const { token, script_token } = issued.body.data;
    expect(token.startsWith('opsc_')).toBe(true);
    expect(script_token).toMatchObject({ name: 'backup', scopes: ['read'], state: 'active' });

    expect((await request(daemon.url).get('/api/desktop-app').set(bearer(token))).status).toBe(200);
    expect((await request(remote).get('/api/desktop-app').set(bearer(token))).status).toBe(200);
    const updates = await request(daemon.url)
      .post('/api/desktop-app/requests')
      .set(bearer(token))
      .send({ action: 'check' });
    expect(updates.status).toBe(403);
    expect(updates.body.error.code).toBe('scope_missing');
    expect((await request(daemon.url).get('/api/script-tokens').set(bearer(token))).status).toBe(403);
    expect((await request(daemon.url).post('/api/socket-tickets').set(bearer(token))).status).toBe(409);

    const list = await request(daemon.url).get('/api/script-tokens').set(local(daemon));
    expect(list.body.data).toEqual([
      expect.objectContaining({ id: script_token.id, last_used_at: expect.any(String) }),
    ]);
    expect((await request(daemon.url).delete(`/api/script-tokens/${script_token.id}`).set(local(daemon))).status).toBe(
      204,
    );
    expect((await request(daemon.url).get('/api/desktop-app').set(bearer(token))).status).toBe(401);
  });

  it('refuses a lifetime past 365 days', async () => {
    const daemon = await start();
    const issued = await request(daemon.url)
      .post('/api/script-tokens')
      .set(local(daemon))
      .send({ name: 'long', scopes: [], ttl_days: 366 });
    expect(issued.status).toBe(400);
  });
});

describe('media tickets', () => {
  it('answers GETs of its one path without a header', async () => {
    const daemon = await start();
    const issued = await request(daemon.url)
      .post('/api/media-tickets')
      .set(local(daemon))
      .send({ path: '/api/desktop-app' });
    expect(issued.status).toBe(201);
    const { ticket } = issued.body.data;
    expect((await request(daemon.url).get(`/api/desktop-app?media_ticket=${ticket}`)).status).toBe(200);
    expect((await request(daemon.url).get(`/api/remote-access?media_ticket=${ticket}`)).status).toBe(401);
    expect((await request(daemon.url).put(`/api/desktop-app?media_ticket=${ticket}`).send({})).status).toBe(401);
  });
});

describe('desktop app on the console’s machine', () => {
  const state = {
    version: '3.2.0',
    channel: 'stable',
    status: 'available',
    available_version: '3.3.0',
    progress: null,
    blocker: null,
    error: null,
    error_context: null,
    managed: null,
    allow_nightly: false,
    not_applied_version: null,
    release_notes: null,
  };

  it('shows the state it reports and hands it the actions asked since', async () => {
    const daemon = await start();
    expect((await request(daemon.url).get('/api/desktop-app').set(local(daemon))).body.data).toBeNull();
    const early = await request(daemon.url)
      .post('/api/desktop-app/requests')
      .set(local(daemon))
      .send({ action: 'check' });
    expect(early.status).toBe(409);

    const report = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state });
    expect(report.body.data).toEqual({ actions: [] });
    const seen = await request(daemon.url).get('/api/desktop-app').set(local(daemon));
    expect(seen.body.data.state).toMatchObject({ status: 'available', available_version: '3.3.0' });

    for (const action of ['download', 'download', 'install']) {
      const asked = await request(daemon.url).post('/api/desktop-app/requests').set(local(daemon)).send({ action });
      expect(asked.status).toBe(202);
    }
    const next = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state });
    expect(next.body.data.actions).toEqual(['download', 'install']);
    const after = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state });
    expect(after.body.data.actions).toEqual([]);
  });

  it('takes a report only from this machine, and asks with the updates Scope', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const made = await request(daemon.url)
      .post('/api/pairing-codes')
      .set(local(daemon))
      .send({ scopes: ['updates'] });
    const paired = await request(remote).post('/api/pairings').send({ code: made.body.data.code, name: 'Phone' });
    const device = bearer(paired.body.data.token);
    expect((await request(remote).put('/api/desktop-app').set(device).send({ state })).status).toBe(403);
    await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state });
    const asked = await request(remote).post('/api/desktop-app/requests').set(device).send({ action: 'check' });
    expect(asked.status).toBe(202);
  });
});

describe('finer Scopes', () => {
  it('puts agent accounts, updates, diagnostics and the browser panel behind their own Scope', () => {
    const write = () => undefined;
    const expected: [{ name: string }, Scope][] = [
      [AccountsController, Scope.Accounts],
      [CliProxyController, Scope.Accounts],
      [RelayController, Scope.Accounts],
      [UpdatesController, Scope.Updates],
      [AgentClisController, Scope.Updates],
      [DiagnosticsController, Scope.Diagnostics],
      [BrowserController, Scope.Browser],
    ];
    for (const [controller, scope] of expected) {
      expect(scopeOf(controller, write, false), controller.name).toBe(scope);
      expect(scopeOf(controller, write, true), controller.name).toBe(Scope.Read);
    }
  });
});

describe('server-internal files', () => {
  it('names the daemon’s own state files in the data folder and /dev/fd, nothing else', async () => {
    const dataDir = await tempDir();
    for (const name of ['runtime.json', 'service.env', 'state.db', 'state.db-wal', 'state.db-shm']) {
      expect(isServerInternal(path.join(dataDir, name), dataDir), name).toBe(true);
    }
    expect(isServerInternal('/dev/fd/3', dataDir)).toBe(true);
    expect(isServerInternal(path.join(dataDir, 'logs', 'state.db'), dataDir)).toBe(false);
    expect(isServerInternal(path.join(dataDir, 'notes.txt'), dataDir)).toBe(false);
  });

  it('refuses a link that leads to one', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, 'runtime.json'), '{}');
    const repo = await tempDir();
    await mkdir(path.join(repo, 'src'));
    await symlink(path.join(dataDir, 'runtime.json'), path.join(repo, 'src', 'config.json'));
    await expect(refuseServerInternal(path.join(repo, 'src', 'config.json'), dataDir)).rejects.toMatchObject({
      status: 403,
    });
    await writeFile(path.join(repo, 'src', 'plain.json'), '{}');
    await expect(refuseServerInternal(path.join(repo, 'src', 'plain.json'), dataDir)).resolves.toBeUndefined();
  });
});
