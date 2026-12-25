import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Inject, Injectable, Module } from '@nestjs/common';
import { AccessMode, InteractionMode, SessionKind } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionKinds } from '../src/agent/session-kinds';
import { SessionsService } from '../src/agent/sessions.service';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

let FOLDERS = '';

/** A Repo kind whose Sessions each work in a folder of their own, so a side chat's folder shows whose it is. */
@Injectable()
class OwnFolders {
  constructor(@Inject(SessionKinds) kinds: SessionKinds) {
    const folder = (id: string) => {
      const dir = path.join(FOLDERS, id);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    kinds.register(SessionKind.Repo, { workingDir: (session) => folder(session.id), acceptsMessages: true });
    kinds.register(SessionKind.PrReview, { workingDir: (session) => folder(session.id), acceptsMessages: false });
  }
}

@Module({ providers: [OwnFolders] })
class OwnFoldersModule {}

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  FOLDERS = await tempDir('ops-console-folders-');
  const daemon = await startAgentDaemon({ fixtureKinds: false, modules: [{ module: OwnFoldersModule }] });
  running.push(daemon);
  return daemon;
}

type Said = { role: string; parts: { kind: string; text?: string }[] };
const said = async (daemon: AgentDaemon, id: string) =>
  ((await api(daemon).get(`/sessions/${id}/messages`)).body.data as Said[]).map(
    (message) => `${message.role}: ${message.parts.map((part) => part.text ?? '').join('')}`,
  );
const view = async (daemon: AgentDaemon, id: string) => (await api(daemon).get(`/sessions/${id}`)).body.data;
const idle = (daemon: AgentDaemon, id: string) =>
  until(
    () => view(daemon, id),
    (session) => session.state === 'idle' && session.side_chats !== undefined,
    'the side chat to finish',
  );

describe('side chats', () => {
  it("starts with the Session's conversation, folder and model, and leaves the Session's history alone", async () => {
    const daemon = await start();
    const parent = daemon.createSession();
    await api(daemon).patch(`/sessions/${parent}`, { effort: 'high' });
    await converse(daemon, parent, 'read the checkout handler');

    daemon.sdk.script({ text: 'It retries twice.' });
    const made = await api(daemon).post(`/sessions/${parent}/side-chats`, { text: 'how often does it retry?' });
    expect(made.status).toBe(201);
    const chat = made.body.data;
    expect(chat).toMatchObject({ title: 'Side chat', kind: 'repo', effort: 'high', side_chat_of: { id: parent } });
    await until(
      () => said(daemon, chat.id),
      (lines) => lines.length === 4,
      'the side chat to answer',
    );
    expect(await said(daemon, chat.id)).toEqual([
      'user: read the checkout handler',
      'agent: Done.',
      'user: how often does it retry?',
      'agent: It retries twice.',
    ]);
    expect(await said(daemon, parent)).toEqual(['user: read the checkout handler', 'agent: Done.']);
    const call = daemon.sdk.calls.at(-1);
    expect(call?.options.cwd).toBe(path.join(FOLDERS, parent));
    expect(JSON.stringify(call?.options.systemPrompt)).toContain(`Side chat. This Session is a side chat beside`);
    // The answer is there a moment before its run ends.
    const listed = await until(
      () => view(daemon, parent),
      (session) => session.side_chats[0]?.state === 'idle',
      'the side chat to finish',
    );
    // Its first message names it, as a new Session's does.
    expect(listed.side_chats).toEqual([{ id: chat.id, title: 'How often does it retry', state: 'idle', used: true }]);
  });

  it('starts from /side and /btw, while the Session keeps working', async () => {
    const daemon = await start();
    const parent = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'Main work done.' });
    await api(daemon).post(`/sessions/${parent}/messages`, { text: 'refactor the handler' });
    // Its run has taken the script that waits, so the side chat gets the next one.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the Session to work',
    );

    daemon.sdk.script({ text: 'Side answer.' });
    const side = await api(daemon).post(`/sessions/${parent}/side-chats`, { text: 'what is a retry budget?' });
    await until(
      () => said(daemon, side.body.data.id),
      (lines) => lines.at(-1) === 'agent: Side answer.',
      'the side chat to answer while the Session works',
    );
    expect((await view(daemon, parent)).state).toBe('working');
    hold.open();
    await idle(daemon, parent);

    daemon.sdk.script({ text: 'By the way, yes.' });
    const btw = await api(daemon).post(`/sessions/${parent}/messages`, { text: '/btw is the cache warm?' });
    expect(btw.status).toBe(202);
    const chatId = btw.body.data.side_chat_id;
    expect(chatId).toEqual(expect.any(String));
    await until(
      () => said(daemon, chatId),
      (lines) => lines.at(-1) === 'agent: By the way, yes.',
      'the /btw side chat to answer',
    );
    expect((await said(daemon, chatId)).filter((line) => line.startsWith('user:')).at(-1)).toBe(
      'user: is the cache warm?',
    );
    // The Session itself got no message.
    expect(await said(daemon, parent)).toEqual(['user: refactor the handler', 'agent: Main work done.']);

    const bare = await api(daemon).post(`/sessions/${parent}/messages`, { text: '/side' });
    expect((await view(daemon, bare.body.data.side_chat_id)).side_chat_of.id).toBe(parent);
    expect((await view(daemon, parent)).side_chats.map((one: { used: boolean }) => one.used)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('plans when its Session does, and asks the operator before an edit', async () => {
    const daemon = await start();
    const parent = daemon.createSession({ access_mode: AccessMode.Full });
    await api(daemon).patch(`/sessions/${parent}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, parent, 'plan the fix');

    const made = await api(daemon).post(`/sessions/${parent}/messages`, { text: '/side fix it' });
    const chat = made.body.data.side_chat_id;
    await until(
      () => said(daemon, chat),
      (lines) => lines.at(-1) === 'agent: Done.',
      'the side chat to answer',
    );
    expect((await view(daemon, chat)).interaction_mode).toBe('plan');
    expect(daemon.sdk.calls.map((call) => call.options.permissionMode)).toEqual(['plan', 'plan']);
  });

  it('reads a command only in a message the operator sent', async () => {
    const daemon = await start();
    const parent = daemon.createSession();
    daemon.app.get(AgentRuntime).send(parent, '/side what is a retry budget?');
    await until(
      () => said(daemon, parent),
      (lines) => lines.length === 2,
      'the Session to answer',
    );
    expect(await said(daemon, parent)).toEqual(['user: /side what is a retry budget?', 'agent: Done.']);
    expect((await view(daemon, parent)).side_chats).toEqual([]);
  });

  it('is deleted with its Session, and archived and unarchived with it', async () => {
    const daemon = await start();
    const parent = daemon.createSession();
    const one = (await api(daemon).post(`/sessions/${parent}/side-chats`, {})).body.data.id;
    const two = (await api(daemon).post(`/sessions/${parent}/side-chats`, {})).body.data.id;

    expect((await api(daemon).post(`/sessions/${parent}/archive`)).status).toBe(200);
    expect((await view(daemon, one)).archived_at).not.toBeNull();
    expect((await api(daemon).post(`/sessions/${one}/messages`, { text: 'hi' })).status).toBe(409);
    expect((await api(daemon).post(`/sessions/${parent}/side-chats`, {})).status).toBe(409);
    await api(daemon).post(`/sessions/${parent}/unarchive`);
    expect((await view(daemon, two)).archived_at).toBeNull();

    expect((await api(daemon).delete(`/sessions/${parent}`)).status).toBe(204);
    expect((await api(daemon).get(`/sessions/${one}`)).status).toBe(404);
    expect((await api(daemon).get(`/sessions/${two}`)).status).toBe(404);
  });

  it('closing an unused side chat deletes it, and its folder stays the Session’s', async () => {
    const daemon = await start();
    const parent = daemon.createSession();
    const chat = (await api(daemon).post(`/sessions/${parent}/side-chats`, {})).body.data.id;
    expect((await api(daemon).delete(`/sessions/${chat}`)).status).toBe(204);
    expect((await view(daemon, parent)).side_chats).toEqual([]);
    const row = daemon.app.get(SessionsService).get(parent);
    expect(daemon.app.get(SessionKinds).get(SessionKind.Repo)?.workingDir(row)).toBe(path.join(FOLDERS, parent));
  });

  it("lets a run read another Session's conversation with read_session and session_id", async () => {
    const daemon = await start();
    const other = daemon.createSession();
    daemon.sdk.script({ text: 'The answer is 42.' });
    await converse(daemon, other, 'what is the answer?');
    const asking = daemon.createSession();
    await converse(daemon, asking, `look at [@The answer](session:${other})`);
    const server = daemon.sdk.calls.at(-1)?.options.mcpServers?.['ops-console'] as unknown as {
      instance: {
        _registeredTools: Record<
          string,
          { handler: (args: object, extra: unknown) => Promise<{ content: { text: string }[] }> }
        >;
      };
    };
    const read = server.instance._registeredTools.read_session;
    const answer = await read?.handler({ session_id: other }, {});
    const items = JSON.parse(answer?.content[0]?.text ?? '{}').items as { text: string }[];
    expect(items.map((item) => item.text)).toEqual(['what is the answer?', 'The answer is 42.']);
    const missing = await read?.handler({ session_id: 'nope' }, {});
    expect(missing?.content[0]?.text).toMatch(/^Could not read that Session/);
  });
});
