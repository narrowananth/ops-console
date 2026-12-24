import { WS_PROTOCOL, type WsEvent } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { drafts, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { DraftsModule } from '../src/drafts/drafts.module';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const running: { daemon: TestDaemon; dataDir: string }[] = [];
afterEach(async () => {
  forgetSecrets();
  for (const { daemon, dataDir } of running.splice(0)) {
    await daemon.stop();
    await removeDir(dataDir);
  }
});

async function start() {
  const dataDir = await tempDir();
  const daemon = await startTestDaemon({ dataDir, modules: [DraftsModule.forRoot()] });
  running.push({ daemon, dataDir });
  const { db } = daemon.app.get<Store>(STORE);
  db.insert(sessions)
    .values({
      id: 'ses_1',
      kind: 'anonymous',
      title: 'One',
      model: 'claude-opus-5-5',
      effort: 'high',
      accessMode: 'ask',
    } as never)
    .run();
  const auth = (call: request.Test) => call.set('Authorization', `Bearer ${daemon.token}`);
  return {
    daemon,
    db,
    list: async () => (await auth(request(daemon.url).get('/api/drafts'))).body.data,
    save: (key: string, value: unknown, second: number) =>
      auth(request(daemon.url).put('/api/drafts')).send({
        key,
        value,
        changed_at: `2026-12-24T10:00:0${second}.000Z`,
      }),
  };
}

const WORDS = 'workspace.draft.session.ses_1';

describe('drafts', () => {
  it('keeps the newest change of a draft, and a cleared one as null', async () => {
    const { save, list } = await start();
    expect((await save(WORDS, 'fix the', 2)).body.data).toEqual({ saved: true });
    expect((await save(WORDS, 'fix', 1)).body.data).toEqual({ saved: false });
    expect(await list()).toEqual([{ key: WORDS, value: 'fix the', changed_at: '2026-12-24T10:00:02.000Z' }]);
    await save(WORDS, null, 3);
    expect(await list()).toEqual([{ key: WORDS, value: null, changed_at: '2026-12-24T10:00:03.000Z' }]);
  });

  it('keeps a draft that holds a stored secret in the window that wrote it, and out of the database', async () => {
    const { db, save, list } = await start();
    rememberSecret('hunter2-hunter2');
    expect((await save(WORDS, 'sign in with hunter2-hunter2', 1)).body.data).toEqual({ saved: true });
    expect(await list()).toEqual([{ key: WORDS, value: null, changed_at: '2026-12-24T10:00:01.000Z' }]);
    expect(JSON.stringify(db.select().from(drafts).all())).not.toContain('hunter2');
    await save(WORDS, null, 2);
    expect(await list()).toEqual([{ key: WORDS, value: null, changed_at: '2026-12-24T10:00:02.000Z' }]);
  });

  it('tells every open window of a change', async () => {
    const { daemon, save } = await start();
    const socket = new WebSocket(`${daemon.url.replace('http', 'ws')}/ws`, [WS_PROTOCOL, daemon.token]);
    await new Promise((resolve) => socket.once('open', resolve));
    const heard = new Promise<WsEvent>((resolve) =>
      socket.on('message', (raw) => {
        const event = JSON.parse(String(raw)) as WsEvent;
        if (event.event === 'draft.changed') resolve(event);
      }),
    );
    await save('workspace.edit.ses_1.msg_1', { text: 'again' }, 1);
    expect((await heard).data).toEqual({
      key: 'workspace.edit.ses_1.msg_1',
      value: { text: 'again' },
      changed_at: '2026-12-24T10:00:01.000Z',
    });
    socket.close();
  });

  it('drops the drafts of a deleted Session and takes no more of them', async () => {
    const { db, save, list } = await start();
    await save(WORDS, 'fix the', 1);
    await save('workspace.draft.repo_1#12.changes', 'looks good', 1);
    db.delete(sessions).run();
    expect((await save(WORDS, 'late', 2)).body.data).toEqual({ saved: false });
    expect((await list()).map((draft: { key: string }) => draft.key)).toEqual(['workspace.draft.repo_1#12.changes']);
  });

  it('refuses a key that holds no draft', async () => {
    const { save } = await start();
    expect((await save('workspace.pr-search', 'x', 1)).status).toBe(400);
  });
});
