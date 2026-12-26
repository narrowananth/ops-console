import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  AccessMode,
  Effort,
  InteractionMode,
  SessionKind,
  splitAttachments,
  withAttachments,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { Attachments, saveAttachment } from '../src/agent/attachments';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionKinds } from '../src/agent/session-kinds';
import { SessionsService } from '../src/agent/sessions.service';
import { runAgents, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, gate, listen, startAgentDaemon, until, WORKING_DIR } from './agent-fixtures';
import type { Step } from './fakes/agent-sdk';
import { zipOf } from './fakes/zip';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
/** The eight bytes every PNG starts with. */
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Auto-switch and Smart usage off: a run the restart cut off stays interrupted. */
async function switchingOff(daemon: AgentDaemon) {
  const [account] = (await api(daemon).get('/agent-accounts')).body.data;
  const off = { active_account_id: account.id, auto_switch: false, threshold: 95, smart_usage: false };
  await api(daemon).patch('/settings', { agent_accounts: off });
}
async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe('Session creation', () => {
  it('takes model, effort and access mode from session_defaults unless the creator passes them', async () => {
    const daemon = await start();
    const plain = await api(daemon).get(`/sessions/${daemon.createSession()}`);
    expect(plain.body.data).toMatchObject({
      title: 'New session',
      state: 'idle',
      model: 'claude-sonnet-5-6',
      effort: 'high',
      access_mode: AccessMode.Full,
      account_id: null,
    });

    await api(daemon).patch('/settings', {
      session_defaults: { model: 'claude-opus-5-5', effort: 'max', access_mode: 'auto' },
    });
    const changed = await api(daemon).get(`/sessions/${daemon.createSession({ effort: Effort.Low })}`);
    expect(changed.body.data).toMatchObject({ model: 'claude-opus-5-5', effort: 'low', access_mode: 'auto' });
  });
});

describe('runs', () => {
  it('runs the first message under the active account and names the Session for its task', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const long = `Why does POST /fb/webhook return 500 for every order placed after midnight UTC?\nMore detail.`;
    const session = await converse(daemon, id, long);

    expect(session).toMatchObject({
      title: 'Why does POST /fb/webhook return 500 for every…',
      state: 'idle',
      last_message_preview: 'Done.',
      last_error: null,
    });
    const accounts = await api(daemon).get('/agent-accounts');
    expect(session.account_id).toBe(accounts.body.meta.active_account_id);
    expect(daemon.sdk.calls[0]).toMatchObject({ prompt: long, configDir: daemon.home });
    expect(daemon.sdk.calls[0]?.options).toMatchObject({
      cwd: WORKING_DIR,
      model: 'claude-sonnet-5-6',
      effort: 'high',
    });
  });

  it("takes Claude Code's name for the task after the first run; an operator's rename and a later name stay", async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ aiTitle: 'Hermes Atlas stores API response' }, { text: 'Done.' });
    await converse(daemon, id, "curl --url 'https://hermes.example.com/api/v1/stores' -H 'accept: */*'");
    const named = await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.title,
      (title) => title === 'Hermes Atlas stores API response',
      'the title from the transcript',
    );
    expect(named).toBe('Hermes Atlas stores API response');

    daemon.sdk.script({ aiTitle: 'Something else' }, { text: 'Done.' });
    await converse(daemon, id, 'and the reviews route?');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.title).toBe('Hermes Atlas stores API response');

    // The operator renames the Session while its first run goes: Claude Code's name does not replace theirs.
    const renamed = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { aiTitle: 'Cart totals' }, { text: 'Done.' });
    const { events, close } = await listen(daemon);
    expect((await api(daemon).post(`/sessions/${renamed}/messages`, { text: 'look at the cart' })).status).toBe(202);
    expect((await api(daemon).patch(`/sessions/${renamed}`, { title: 'Cart check' })).status).toBe(200);
    held.open();
    await until(async () => events.some((e) => e.event === 'session.finished'), Boolean, 'the run to end');
    close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await api(daemon).get(`/sessions/${renamed}`)).body.data.title).toBe('Cart check');
  });

  it('waits for its MCP servers to connect before the first turn', async () => {
    const daemon = await start();
    await converse(daemon, daemon.createSession(), 'read /apps/1 from example-dev');
    expect(daemon.sdk.calls[0]?.options.env).toMatchObject({ CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '10000' });
  });

  it('resumes the same SDK session for later messages', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    await converse(daemon, id, 'second');

    expect(daemon.sdk.calls[1]?.options.resume).toBe(daemon.sdk.calls[0]?.sessionId);
    const messages = await api(daemon).get(`/sessions/${id}/messages`);
    expect(messages.body.data.map((message: { role: string }) => message.role)).toEqual([
      'user',
      'agent',
      'user',
      'agent',
    ]);
  });

  it('lists messages from the transcript, with tool calls, edits, code and questions as parts', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script(
      { text: 'Checking the handler.\n```ts\nconst total = order.total;\n```\nThat is the bug.' },
      { tool: 'Read', input: { file_path: 'src/webhook.ts' }, output: '     1→const total = 0;' },
      { tool: 'Edit', input: { file_path: 'src/webhook.ts', old_string: 'a\nb', new_string: 'c' } },
      { tool: 'Bash', input: { command: 'pnpm test' }, fails: 'Exit code 1\n1 failed' },
    );
    await converse(daemon, id, 'Fix the webhook');

    const messages = await api(daemon).get(`/sessions/${id}/messages`);
    expect(messages.status).toBe(200);
    expect(messages.body.data).toEqual([
      {
        id: expect.any(String),
        role: 'user',
        status: 'done',
        parts: [{ kind: 'text', text: 'Fix the webhook' }],
        created_at: expect.any(String),
        skill: null,
      },
      {
        id: expect.any(String),
        role: 'agent',
        status: 'done',
        created_at: expect.any(String),
        ended_at: expect.any(String),
        parts: [
          { kind: 'text', text: 'Checking the handler.' },
          { kind: 'code', lang: 'ts', text: 'const total = order.total;' },
          { kind: 'text', text: 'That is the bug.' },
          {
            kind: 'step',
            text: 'Read src/webhook.ts',
            tool: {
              id: expect.any(String),
              name: 'Read',
              kind: 'read',
              path: 'src/webhook.ts',
              start_line: null,
              status: 'completed',
              output: '     1→const total = 0;',
            },
          },
          {
            kind: 'diff',
            file: 'src/webhook.ts',
            lines: [
              { sign: '-', text: 'a' },
              { sign: '-', text: 'b' },
              { sign: '+', text: 'c' },
            ],
          },
          {
            kind: 'step',
            text: '$ pnpm test',
            tool: {
              id: expect.any(String),
              name: 'Bash',
              kind: 'command',
              command: 'pnpm test',
              status: 'failed',
              output: '1 failed',
              exit_code: 1,
            },
          },
        ],
      },
    ]);
  });

  it('streams a tool result onto its step while the run goes', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    const hold = gate();
    daemon.sdk.script({ tool: 'Bash', input: { command: 'ls' }, output: 'a.ts\nb.ts' }, { wait: hold.promise });
    const { events, close } = await listen(daemon);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'List' });
    const tool = await until(
      () =>
        events
          .flatMap((event) =>
            event.event === 'session.output' && event.data.part.kind === 'step' && event.data.part.tool
              ? [event.data.part.tool]
              : [],
          )
          .at(-1),
      (found) => found?.status === 'completed',
    );
    expect(tool).toMatchObject({ kind: 'command', command: 'ls', output: 'a.ts\nb.ts', exit_code: 0 });
    hold.open();
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    close();
  });

  it("shows a tool call's command while its input streams, and the call's whole block takes its place", async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    const halfway = gate();
    daemon.sdk.script({
      tool: 'Bash',
      input: { command: 'pnpm exec vitest run backend/test/agent-sessions.test.ts' },
      streams: { hold: halfway.promise },
    });
    const { events, close } = await listen(daemon);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'Test' });
    const tools = () =>
      events.flatMap((event) =>
        event.event === 'session.output' && event.data.part.kind === 'step' && event.data.part.tool
          ? [{ index: event.data.part_index, tool: event.data.part.tool }]
          : [],
      );
    const streaming = await until(
      () => tools().at(-1),
      (found) => found?.tool.kind === 'command' && found.tool.command !== '',
    );
    expect(streaming?.tool).toMatchObject({ name: 'Bash', status: 'running' });
    expect('pnpm exec vitest run backend/test/agent-sessions.test.ts'.startsWith(String(streaming?.tool.command))).toBe(
      true,
    );
    halfway.open();
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    const last = tools().at(-1);
    expect(last?.index).toBe(streaming?.index);
    expect(last?.tool).toMatchObject({
      command: 'pnpm exec vitest run backend/test/agent-sessions.test.ts',
      status: 'completed',
    });
    close();
  });

  it('marks a call whose input stopped streaming before it ran as failed', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script({ tool: 'Read', input: { file_path: '/repo/src/app.ts' }, streams: { abandon: true } });
    const { events, close } = await listen(daemon);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'Read' });
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    const last = events
      .flatMap((event) =>
        event.event === 'session.output' && event.data.part.kind === 'step' && event.data.part.tool
          ? [event.data.part.tool]
          : [],
      )
      .at(-1);
    expect(last).toMatchObject({ name: 'Read', status: 'failed', output: 'The call stopped before it ran.' });
    expect(daemon.sdk.ran).toEqual([]);
    close();
  });

  it('streams parts, resending a growing part whole, and serves the in-flight message after a reload', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ text: 'Looking at the logs.' }, { wait: hold.promise }, { text: 'Found it.' });
    const { events, close } = await listen(daemon);

    const sent = await api(daemon).post(`/sessions/${id}/messages`, { text: 'Look' });
    const messageId = sent.body.data.message_id;
    const outputs = () => events.flatMap((event) => (event.event === 'session.output' ? [event.data] : []));
    await until(
      () => outputs().at(-1)?.part,
      (part) => part?.kind === 'text' && part.text === 'Looking at the logs.',
    );

    // Deltas grow part 0 and the finished block resends it whole. Changes close together go out as one event, so how
    // many events there are is not fixed; each carries the part whole, every one is a start of the final text, and
    // the last is the finished block.
    const part0 = outputs().filter((output) => output.part_index === 0);
    expect(part0.every((output) => output.message_id === messageId)).toBe(true);
    for (const output of part0) {
      expect(output.part.kind === 'text' && 'Looking at the logs.'.startsWith(output.part.text)).toBe(true);
    }
    expect(part0.at(-1)?.part).toEqual({ kind: 'text', text: 'Looking at the logs.' });

    // A reload mid-run: the list holds the in-flight message, and output continues from the next index.
    const midRun = await api(daemon).get(`/sessions/${id}/messages`);
    expect(midRun.body.data.at(-1)).toMatchObject({
      id: messageId,
      role: 'agent',
      status: 'streaming',
      parts: [{ kind: 'text', text: 'Looking at the logs.' }],
    });
    expect(midRun.body.data.filter((message: { role: string }) => message.role === 'agent')).toHaveLength(1);

    hold.open();
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    expect(outputs().at(-1)).toEqual({
      session_id: id,
      message_id: messageId,
      part_index: 1,
      part: { kind: 'text', text: 'Found it.' },
    });
    expect(events.find((event) => event.event === 'session.finished')?.data).toEqual({
      session_id: id,
      message_id: messageId,
      status: 'done',
      state: 'idle',
      error_code: null,
      started_by: 'operator',
      outcome: 'done',
    });
    close();
  });

  it('refuses a message while the run goes, and runs other Sessions side by side', async () => {
    const daemon = await start();
    const first = daemon.createSession();
    const second = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${first}/messages`, { text: 'one' });
    // The fake hands out scripts in call order: the second Session's run must not reach it first and take the hold.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the first run to reach the agent',
    );

    const busy = await api(daemon).post(`/sessions/${first}/messages`, { text: 'again' });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('session_busy');

    expect((await converse(daemon, second, 'two')).state).toBe('idle');
    hold.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${first}`)).body.data.state,
      (state) => state === 'idle',
      'the first run to end',
    );
    expect((await converse(daemon, first, 'three')).state).toBe('idle');
  });

  it('refuses messages to a kind that takes none', async () => {
    const daemon = await start();
    const id = daemon.createSession({ kind: SessionKind.PrReview });
    const sent = await api(daemon).post(`/sessions/${id}/messages`, { text: 'hello' });
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe('invalid_state');
  });

  it('ends failed when the run errors', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const { events, close } = await listen(daemon);
    daemon.sdk.script({ text: 'Starting.' }, { crash: 'Claude Code process exited with code 1' });

    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    await until(() => events.find((event) => event.event === 'session.finished'), Boolean);
    expect(events.find((event) => event.event === 'session.finished')?.data).toMatchObject({
      status: 'failed',
      state: 'failed',
      error_code: 'upstream_failed',
    });
    close();
  });

  it('lists nothing for a transcript deleted outside the console, and starts a new SDK session next', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    await rm(path.join(daemon.home, 'projects'), { recursive: true });

    expect((await api(daemon).get(`/sessions/${id}/messages`)).body.data).toEqual([]);
    await converse(daemon, id, 'again');
    expect(daemon.sdk.calls[1]?.options.resume).toBeUndefined();
    expect((await api(daemon).get(`/sessions/${id}/messages`)).body.data).toHaveLength(2);
  });

  it('applies a changed model, effort and access mode from the next run', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    const patched = await api(daemon).patch(`/sessions/${id}`, {
      model: 'claude-haiku-5-5',
      effort: 'ultrathink',
      access_mode: 'full',
    });
    expect(patched.body.data).toMatchObject({ model: 'claude-haiku-5-5', effort: 'ultrathink', access_mode: 'full' });

    await converse(daemon, id, 'second');
    expect(daemon.sdk.calls[1]?.options).toMatchObject({
      model: 'claude-haiku-5-5',
      permissionMode: 'bypassPermissions',
    });
    // Haiku 5.5 takes Ultrathink as a keyword in the prompt, with no effort beside it.
    expect(daemon.sdk.calls[1]?.options).not.toHaveProperty('effort');
    expect(daemon.sdk.calls[1]?.prompt).toBe('Ultrathink:\nsecond');
  });

  it('lists Sessions newest first, by kind and title', async () => {
    const daemon = await start();
    const older = daemon.createSession();
    const newer = daemon.createSession();
    await converse(daemon, older, 'Webhook 500s');
    await converse(daemon, newer, 'Slow checkout');
    const review = daemon.createSession({ kind: SessionKind.PrReview });

    const all = await api(daemon).get('/sessions');
    expect(all.body.data.map((session: { id: string }) => session.id)).toEqual([review, newer, older]);
    const repo = await api(daemon).get('/sessions?kind=repo&q=webhook');
    expect(repo.body.data.map((session: { id: string }) => session.id)).toEqual([older]);
  });
});

describe('searching messages', () => {
  it("finds the Sessions whose messages hold a query, the operator's own message first, archived ones left out", async () => {
    const daemon = await start();
    const asked = daemon.createSession();
    daemon.sdk.script({ text: 'The Webhook Retry loop backs off twice.' });
    await converse(daemon, asked, 'Why does the webhook retry loop spin?');
    const answered = daemon.createSession();
    daemon.sdk.script({ text: 'I traced it to the webhook retry budget.' });
    await converse(daemon, answered, 'Look at the payment logs');
    const archived = daemon.createSession();
    daemon.sdk.script({ text: 'Done.' });
    await converse(daemon, archived, 'webhook retry once more');
    await api(daemon).post(`/sessions/${archived}/archive`, {});

    const found = await api(daemon).get('/message-search?q=WEBHOOK%20retry');
    expect(found.status).toBe(200);
    const matches = found.body.data.matches as { session_id: string; source: string; snippet: string }[];
    expect(matches.map((match) => match.session_id).sort()).toEqual([asked, answered].sort());
    expect(matches.find((match) => match.session_id === asked)).toMatchObject({
      source: 'user',
      snippet: 'Why does the webhook retry loop spin?',
    });
    expect(matches.find((match) => match.session_id === answered)?.source).toBe('agent');
    expect((await api(daemon).get('/message-search?q=zz')).body.error.code).toBe('validation_failed');
  });
});

describe('attachments', () => {
  it('saves a file in the data folder, and the message naming it lets the agent read that folder', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const saved = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=${encodeURIComponent('../shot one.png')}`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('png bytes'));
    expect(saved.status).toBe(201);
    const folder = path.join(daemon.dataDir, 'attachments', id);
    expect(saved.body.data).toMatchObject({ name: 'shot one.png', size: 9, type: 'image/png' });
    expect(path.dirname(saved.body.data.path)).toBe(folder);
    expect(await readFile(saved.body.data.path, 'utf8')).toBe('png bytes');

    const text = withAttachments('why does this page break?', [saved.body.data]);
    expect(text).toBe(
      `why does this page break?\n\nAttached files (open each with the Read tool):\n- shot one.png: ${saved.body.data.path} (image/png, 9 B)`,
    );
    await converse(daemon, id, text);
    expect(daemon.sdk.calls[0]).toMatchObject({ prompt: text });
    expect(daemon.sdk.calls[0]?.options.additionalDirectories).toEqual([
      folder,
      path.join(daemon.dataDir, 'outputs', id),
    ]);
    const messages = await api(daemon).get(`/sessions/${id}/messages`);
    expect(splitAttachments(messages.body.data[0].parts[0].text)).toEqual({
      text: 'why does this page break?',
      attachments: [{ name: 'shot one.png', path: saved.body.data.path, type: 'image/png', sizeLabel: '9 B' }],
    });
    // Each OS's absolute paths come back out, a Windows one too.
    for (const file of ['/Users/op/a.png', 'C:\\Users\\op\\a.png', '\\\\server\\share\\a.png']) {
      const listed = withAttachments('see', [{ name: 'a: b.png', path: file, type: 'image/png', size: 9 }]);
      expect(splitAttachments(listed).attachments).toEqual([
        { name: 'a: b.png', path: file, type: 'image/png', sizeLabel: '9 B' },
      ]);
    }

    const missing = await request(daemon.url)
      .post('/api/sessions/nope/attachments?name=a.txt')
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('x'));
    expect(missing.status).toBe(404);
  });

  it('tells the agent the type of each file, and refuses an empty one', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const upload = (name: string, body: Buffer) =>
      request(daemon.url)
        .post(`/api/sessions/${id}/attachments?name=${encodeURIComponent(name)}`)
        .set(daemon.auth)
        .set('Content-Type', 'application/octet-stream')
        .send(body);
    const types: Record<string, string> = {
      'clip.mp4': 'video/mp4',
      'voice.m4a': 'audio/mp4',
      'plan.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'sheet.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'data.csv': 'text/csv',
      'notes.md': 'text/markdown',
      'bundle.zip': 'application/zip',
      'blob.xyz': 'application/octet-stream',
    };
    for (const [name, type] of Object.entries(types)) {
      const saved = await upload(name, Buffer.from('x'));
      expect(saved.status).toBe(201);
      expect(saved.body.data.type).toBe(type);
    }

    const empty = await upload('empty.txt', Buffer.alloc(0));
    expect(empty.status).toBe(400);
    expect(empty.body.error).toEqual({ code: 'validation_failed', message: 'empty.txt is empty: nothing to attach' });
    // The refused file is not left in the Session's folder.
    const left = await readdir(path.join(daemon.dataDir, 'attachments', id));
    expect(left).toHaveLength(Object.keys(types).length);
  });

  it("reads an Office document's text into a file beside it, and the message points the agent there", async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const docx = zipOf({
      'word/document.xml': '<w:document><w:p><w:r><w:t>Ship on Friday</w:t></w:r></w:p></w:document>',
    });
    const saved = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=plan.docx`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(docx);
    expect(saved.status).toBe(201);
    const { path: file, text_path: textPath } = saved.body.data;
    expect(path.dirname(textPath)).toBe(path.dirname(file));
    expect(await readFile(textPath, 'utf8')).toBe('Ship on Friday');
    const text = withAttachments('when do we ship?', [saved.body.data]);
    expect(text).toContain(`- plan.docx: ${file} (`);
    expect(text).toContain(`\n  Its text, read out for you: ${textPath}`);
    expect(splitAttachments(text).attachments.map((one) => one.path)).toEqual([file]);

    // A damaged document is attached as it is, with no text.
    const broken = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=broken.xlsx`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('x'));
    expect(broken.status).toBe(201);
    expect(broken.body.data.text_path).toBeUndefined();
  });

  it('serves a saved file back for the console to open, and nothing outside the Session folder', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const saved = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=shot.png`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.concat([PNG_HEAD, Buffer.from('png bytes')]));
    const file = path.basename(saved.body.data.path);
    const read = await request(daemon.url)
      .get(`/api/sessions/${id}/attachments/${file}`)
      .set(daemon.auth)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(read.status).toBe(200);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['content-security-policy']).toMatch(/^sandbox/);
    expect(read.body.subarray(PNG_HEAD.length).toString()).toBe('png bytes');
    // A copy the browser holds is reused; a video seeks by byte range without loading whole.
    const again = await request(daemon.url)
      .get(`/api/sessions/${id}/attachments/${file}`)
      .set(daemon.auth)
      .set('If-None-Match', String(read.headers.etag));
    expect(again.status).toBe(304);
    const part = await request(daemon.url)
      .get(`/api/sessions/${id}/attachments/${file}`)
      .set(daemon.auth)
      .set('Range', `bytes=${PNG_HEAD.length + 4}-`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(
      `bytes ${PNG_HEAD.length + 4}-${PNG_HEAD.length + 8}/${PNG_HEAD.length + 9}`,
    );
    expect(part.body.toString()).toBe('bytes');
    const outside = await request(daemon.url)
      .get(`/api/sessions/${id}/attachments/${encodeURIComponent('../../daemon.json')}`)
      .set(daemon.auth);
    expect(outside.status).toBe(404);
    expect((await request(daemon.url).get(`/api/sessions/${id}/attachments/${file}`)).status).toBe(401);
  });
});

describe('attachment store', () => {
  const upload = (daemon: AgentDaemon, id: string, name: string, body: Buffer) =>
    request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=${encodeURIComponent(name)}`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(body);
  const typeServed = async (daemon: AgentDaemon, id: string, file: string) =>
    (
      await request(daemon.url)
        .get(`/api/sessions/${id}/attachments/${path.basename(file)}`)
        .set(daemon.auth)
    ).headers['content-type'];

  it('keeps the same file attached twice once, under the hash of its bytes', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const first = await upload(daemon, id, 'shot.png', Buffer.from('same bytes'));
    const again = await upload(daemon, id, 'shot again.png', Buffer.from('same bytes'));
    expect(again.body.data.path).toBe(first.body.data.path);
    expect(again.body.data.name).toBe('shot again.png');
    expect(path.basename(first.body.data.path)).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(await readdir(path.join(daemon.dataDir, 'attachments', id))).toHaveLength(1);
  });

  it('types an image by its bytes: a JPEG named .png is served as one, a page named .png as bytes', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const jpeg = await upload(daemon, id, 'photo.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    expect(jpeg.body.data.type).toBe('image/jpeg');
    expect(await typeServed(daemon, id, jpeg.body.data.path)).toBe('image/jpeg');
    const page = await upload(daemon, id, 'trap.png', Buffer.from('<script>alert(1)</script>'));
    expect(await typeServed(daemon, id, page.body.data.path)).toBe('application/octet-stream');
    // A screenshot pasted with no extension is still told to the agent as an image.
    const bare = await upload(daemon, id, 'pasted', Buffer.concat([PNG_HEAD, Buffer.from('x')]));
    expect(bare.body.data.type).toBe('image/png');
  });

  it('refuses a file over the limit, or one that would leave too little free disk, and leaves nothing behind', async () => {
    const folder = await tempDir('ops-console-attach-');
    const body = () => Readable.from([Buffer.from('0123456789')]);
    await expect(saveAttachment(folder, 'big.log', body(), null, { maxBytes: 4, headroom: 0 })).rejects.toMatchObject({
      status: 413,
    });
    await expect(saveAttachment(folder, 'big.log', body(), 10, { maxBytes: 4, headroom: 0 })).rejects.toMatchObject({
      status: 413,
    });
    await expect(
      saveAttachment(folder, 'any.log', body(), 10, { maxBytes: 100, headroom: Number.MAX_SAFE_INTEGER }),
    ).rejects.toMatchObject({ status: 507 });
    expect(await readdir(folder)).toEqual([]);
    const kept = await saveAttachment(folder, 'ok.log', body(), 10, { maxBytes: 100, headroom: 0 });
    expect(kept).toMatchObject({ name: 'ok.log', size: 10, type: 'text/plain' });
  });

  it('clears uploads a stopped daemon left half-written', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const folder = path.join(daemon.dataDir, 'attachments', id);
    await mkdir(folder, { recursive: true });
    const left = path.join(folder, `.${crypto.randomUUID()}.part`);
    await writeFile(left, 'half');
    const kept = await upload(daemon, id, 'whole.txt', Buffer.from('whole'));
    await daemon.app.get(Attachments).sweepPending(Date.now() + 1000);
    expect(await readdir(folder)).toEqual([path.basename(kept.body.data.path)]);
  });
});

describe('deleting a Session', () => {
  it('is refused while its run goes, then removes the row and its transcripts and keeps the Action Log', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    const hold = gate();
    daemon.sdk.script({ tool: 'Bash', input: { command: 'git status' } }, { wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'status' });
    await until(
      async () => (await api(daemon).get('/action-log')).body.data.length,
      (count) => count === 1,
    );

    const busy = await api(daemon).delete(`/sessions/${id}`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('session_busy');

    hold.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
    );
    // A conversation the run held in the Console relay's home goes too.
    const store = daemon.app.get<Store>(STORE);
    const sdkId = store.db.select({ id: sessions.sdkSessionId }).from(sessions).where(eq(sessions.id, id)).get()?.id;
    const shared = path.join(daemon.dataDir, 'claude-home', 'projects', '-repo');
    await mkdir(shared, { recursive: true });
    await writeFile(path.join(shared, `${sdkId}.jsonl`), '{}\n');
    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    expect((await api(daemon).get(`/sessions/${id}`)).status).toBe(404);
    await until(
      () => readdir(shared),
      (left) => left.length === 0,
    );
    const log = await api(daemon).get('/action-log');
    expect(log.body.data).toEqual([
      expect.objectContaining({ session_id: null, command: 'git status', outcome: 'ok' }),
    ]);
    await until(
      async () =>
        (await readdir(path.join(daemon.home, 'projects'), { recursive: true })).filter((f) => f.endsWith('.jsonl')),
      (left) => left.length === 0,
    );
  });
});

describe('editing the last message', () => {
  type Said = { id: string; role: string; parts: { kind: string; text?: string }[] };
  const said = async (daemon: AgentDaemon, id: string) =>
    ((await api(daemon).get(`/sessions/${id}/messages`)).body.data as Said[]).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.parts.map((part) => part.text ?? '').join(''),
    }));
  // The fixture's folder is no git repository: its turns have no checkpoint, so an edit leaves the files.
  const edit = (daemon: AgentDaemon, id: string, messageId: string, text: string, restoreFiles = false) =>
    api(daemon).post(`/sessions/${id}/messages/${messageId}/edit`, { text, restore_files: restoreFiles });
  const settled = (daemon: AgentDaemon, id: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle' || state === 'failed',
      'the run to end',
    );

  it('rewinds the conversation to just before the prompt and runs the new text from there', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    daemon.sdk.script({ text: 'Changed src/a.ts.' });
    await converse(daemon, id, 'second');
    const before = await said(daemon, id);
    const last = before.filter((message) => message.role === 'user').at(-1);
    const sdkSessionId = daemon.sdk.calls[1]?.sessionId;

    daemon.sdk.script({ text: 'Did the edited thing.' });
    const edited = await edit(daemon, id, last?.id ?? '', 'second, edited');
    expect(edited.status).toBe(202);
    expect(edited.body.data).toEqual({ message_id: expect.any(String), reverted: null, unrestored: [] });
    expect(await settled(daemon, id)).toBe('idle');

    expect((await said(daemon, id)).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'first' },
      { role: 'agent', text: 'Done.' },
      { role: 'user', text: 'second, edited' },
      { role: 'agent', text: 'Did the edited thing.' },
    ]);
    // The run goes on from a copy of the transcript cut just before the edited prompt.
    expect(daemon.sdk.calls[2]?.options.resume).toEqual(expect.any(String));
    expect(daemon.sdk.calls[2]?.options.resume).not.toBe(sdkSessionId);
    expect(daemon.sdk.calls[2]?.options.resumeSessionAt).toBeUndefined();
  });

  it('undoes the Claude auto-memory notes the rewound turns wrote, and keeps one another Session changed since', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    await converse(daemon, id, 'second');
    const call = daemon.sdk.calls[1];
    const projects = path.join(call?.configDir ?? '', 'projects');
    // The folder Claude Code writes to; a copy under the cwd's real path (macOS's /private/var) is never read.
    const folder = (call?.options.cwd ?? '').replace(/[^A-Za-z0-9]/g, '-');
    const transcript = path.join(projects, folder, `${call?.sessionId}.jsonl`);
    const memory = path.join(projects, folder, 'memory');
    await mkdir(memory, { recursive: true });
    const index = path.join(memory, 'MEMORY.md');
    const made = path.join(memory, 'checkout.md');
    const other = path.join(memory, 'other.md');
    await writeFile(index, '- [Checkout](checkout.md)\n- [Deploys](deploys.md)\n');
    await writeFile(made, 'Totals round half-up.\n');
    await writeFile(other, 'changed by another Session\n');
    // The second turn's memory writes, as Claude Code records them after its reply.
    const lines = (await readFile(transcript, 'utf8')).trim().split('\n');
    let parent = JSON.parse(lines.at(-1) ?? '{}').uuid as string;
    const recorded = async (toolUseResult: object) => {
      const uuid = crypto.randomUUID();
      const entry = {
        parentUuid: parent,
        isSidechain: false,
        type: 'user',
        uuid,
        toolUseResult,
        sessionId: call?.sessionId,
      };
      await writeFile(transcript, `${JSON.stringify(entry)}\n`, { flag: 'a' });
      parent = uuid;
    };
    await recorded({ type: 'create', filePath: made, content: 'Totals round half-up.\n', originalFile: null });
    await recorded({
      filePath: index,
      oldString: '- [Deploys](deploys.md)\n',
      newString: '- [Checkout](checkout.md)\n- [Deploys](deploys.md)\n',
      originalFile: '- [Deploys](deploys.md)\n',
    });
    await recorded({ type: 'create', filePath: other, content: 'written by the rewound turn\n', originalFile: null });
    const outside = path.join(daemon.dataDir, 'notes.md');
    await writeFile(outside, 'kept\n');
    await recorded({ type: 'create', filePath: outside, content: 'kept\n', originalFile: null });

    const second = (await said(daemon, id)).filter((message) => message.role === 'user').at(-1);
    const rewound = await api(daemon).post(`/sessions/${id}/messages/${second?.id}/rewind`, { restore_files: false });
    expect(rewound.status).toBe(200);
    expect(await readFile(index, 'utf8')).toBe('- [Deploys](deploys.md)\n');
    await expect(readFile(made, 'utf8')).rejects.toThrow();
    // Not what the rewound turn left, so another Session wrote it since: it stays.
    expect(await readFile(other, 'utf8')).toBe('changed by another Session\n');
    // Outside the memory folder: no note of Claude's, left alone.
    expect(await readFile(outside, 'utf8')).toBe('kept\n');
  });

  it('refuses Revert files too with no checkpoint before the prompt, and changes nothing', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'only');
    const [first] = await said(daemon, id);

    const refused = await edit(daemon, id, first?.id ?? '', 'only, edited', true);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'invalid_state']);
    expect(daemon.sdk.calls).toHaveLength(1);
    expect((await said(daemon, id)).map(({ text }) => text)).toEqual(['only', 'Done.']);

    expect((await edit(daemon, id, first?.id ?? '', 'only, edited')).status).toBe(202);
    await settled(daemon, id);
    // The first message has nothing before it, so the conversation starts over.
    expect(daemon.sdk.calls[1]?.options.resume).toBeUndefined();
    expect((await said(daemon, id)).map(({ text }) => text)).toEqual(['only, edited', 'Done.']);
  });

  it('is refused for any message but the last, and while a run goes', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'first');
    await converse(daemon, id, 'second');
    const [first] = await said(daemon, id);
    const old = await edit(daemon, id, first?.id ?? '', 'again');
    expect(old.status).toBe(409);
    expect(old.body.error).toMatchObject({ code: 'invalid_state', message: 'only the last message can be edited' });

    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'third' });
    const busy = await edit(daemon, id, first?.id ?? '', 'again');
    expect(busy.body.error.code).toBe('session_busy');
    hold.open();
    await settled(daemon, id);
  });

  it('runs the edited text with the files it lists, as a send does', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'look at this');
    const [first] = await said(daemon, id);
    const saved = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=shot.png`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('png bytes'));
    const text = withAttachments('[📎 shot.png] look at this', [saved.body.data]);

    expect((await edit(daemon, id, first?.id ?? '', text)).status).toBe(202);
    await settled(daemon, id);
    expect(daemon.sdk.calls[1]?.prompt).toBe(text);
    expect(daemon.sdk.calls[1]?.options.additionalDirectories).toContain(path.join(daemon.dataDir, 'attachments', id));
    const [edited] = await said(daemon, id);
    expect(splitAttachments(edited?.text ?? '')).toEqual({
      text: '[📎 shot.png] look at this',
      attachments: [{ name: 'shot.png', path: saved.body.data.path, type: 'image/png', sizeLabel: '9 B' }],
    });
  });
});

describe('deleting the last prompt', () => {
  const said = async (daemon: AgentDaemon, id: string) =>
    (
      (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
        id: string;
        role: string;
        parts: { text?: string }[];
      }[]
    ).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.parts.map((part) => part.text ?? '').join(''),
    }));
  const lastPrompt = async (daemon: AgentDaemon, id: string) =>
    (await said(daemon, id)).findLast((message) => message.role === 'user')?.id ?? '';
  // The fixture's folder is no git repository: a delete leaves the files.
  const remove = (daemon: AgentDaemon, id: string, messageId: string) =>
    api(daemon).delete(`/sessions/${id}/messages/${messageId}?restore_files=false`);
  const sdkSessionOf = (daemon: AgentDaemon, id: string) => daemon.app.get(SessionsService).get(id).sdkSessionId;

  it('cuts the prompt and its reply, starts no run, and the next message goes on from before it', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    await converse(daemon, id, 'second');
    // An edit leaves the old prompt in the file on a branch of its own; the cut must not bring it back.
    daemon.sdk.script({ text: 'Changed src/a.ts.' });
    await api(daemon).post(`/sessions/${id}/messages/${await lastPrompt(daemon, id)}/edit`, {
      text: 'second, edited',
      restore_files: false,
    });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the edited run to end',
    );
    const prompt = await lastPrompt(daemon, id);
    const source = sdkSessionOf(daemon, id);
    const runs = daemon.sdk.calls.length;

    const deleted = await remove(daemon, id, prompt);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toEqual({ reverted: null, unrestored: [] });
    expect(daemon.sdk.calls).toHaveLength(runs);
    expect((await said(daemon, id)).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'first' },
      { role: 'agent', text: 'Done.' },
    ]);
    const cut = sdkSessionOf(daemon, id);
    expect(cut).not.toBe(source);

    await converse(daemon, id, 'third');
    expect(daemon.sdk.calls.at(-1)?.options.resume).toBe(cut);
    expect((await said(daemon, id)).map(({ text }) => text)).toEqual(['first', 'Done.', 'third', 'Done.']);
  });

  it('turns a failed Session idle, and deleting its only prompt starts the next message anew', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ text: 'Starting.' }, { crash: 'process died' });
    expect((await converse(daemon, id, 'only')).state).toBe('failed');

    expect((await remove(daemon, id, await lastPrompt(daemon, id))).status).toBe(200);
    expect((await api(daemon).get(`/sessions/${id}`)).body.data).toMatchObject({ state: 'idle', last_error: null });
    expect(await said(daemon, id)).toEqual([]);
    expect(sdkSessionOf(daemon, id)).toBeNull();
    await converse(daemon, id, 'again');
    expect(daemon.sdk.calls.at(-1)?.options.resume).toBeUndefined();
  });

  it('takes the stopped run with it: out of the tray, no Play, no held message, no cut subagents', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'first');
    const hold = gate();
    daemon.sdk.script({ task: { id: 't1', description: 'Run the tests' } }, { wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'second' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'working',
      'the run to start',
    );
    await api(daemon).post(`/sessions/${id}/queue`, { text: 'then this' });
    await api(daemon).post(`/sessions/${id}/stop`);
    const runOf = async () =>
      (await api(daemon).get('/agent-runs')).body.data.find(
        (run: { session: { id: string } }) => run.session.id === id,
      );
    await until(runOf, (run) => run?.outcome === 'stopped', 'the stopped run in the tray');
    hold.open();

    expect((await remove(daemon, id, await lastPrompt(daemon, id))).status).toBe(200);
    expect(await runOf()).toBeUndefined();
    expect((await api(daemon).get(`/sessions/${id}`)).body.data).toMatchObject({
      state: 'idle',
      queued_messages: [],
      subagents: [],
    });
  });

  it('is refused while a run goes, for an older prompt and for one the Session does not have', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'first');
    const first = await lastPrompt(daemon, id);
    await converse(daemon, id, 'second');

    const old = await remove(daemon, id, first);
    expect([old.status, old.body.error]).toEqual([
      409,
      expect.objectContaining({ code: 'invalid_state', message: 'only the last message can be deleted' }),
    ]);
    const unknown = await remove(daemon, id, 'no-such-prompt');
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'not_found']);

    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'third' });
    const busy = await remove(daemon, id, await lastPrompt(daemon, id));
    expect([busy.status, busy.body.error.code]).toEqual([409, 'session_busy']);
    hold.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect((await said(daemon, id)).filter(({ role }) => role === 'user').map(({ text }) => text)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });
});

describe('stopping a run', () => {
  const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (value) => value === state,
      state,
    );

  it('ends a working run, sets the Session idle, and lets it be deleted or take a new message', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    const { events, close } = await listen(daemon);
    daemon.sdk.script({ tool: 'Bash', input: { command: 'git status' } }, { wait: gate().promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'status' });
    await until(
      async () => (await api(daemon).get('/action-log')).body.data.length,
      (count) => count === 1,
    );

    expect((await api(daemon).post(`/sessions/${id}/stop`, {})).status).toBe(204);
    await stateOf(daemon, id, 'idle');
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    close();
    expect(events.find((event) => event.event === 'session.finished')?.data).toMatchObject({
      session_id: id,
      status: 'done',
      state: 'idle',
      error_code: null,
    });

    await converse(daemon, id, 'again');
    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
  });

  it('ends a run waiting on a question or an Approval, and expires the Approval', async () => {
    const daemon = await start();
    const asking = daemon.createSession();
    daemon.sdk.script({
      tool: 'AskUserQuestion',
      input: { questions: [{ question: 'Which branch?', header: 'Branch', multiSelect: false, options: [] }] },
    });
    await api(daemon).post(`/sessions/${asking}/messages`, { text: 'Fix it' });
    await stateOf(daemon, asking, 'waiting_input');
    expect((await api(daemon).post(`/sessions/${asking}/stop`, {})).status).toBe(204);
    await stateOf(daemon, asking, 'idle');

    // Only a mode short of Full asks: Claude Code's own prompt.
    const approving = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'rm -rf build' } });
    await api(daemon).post(`/sessions/${approving}/messages`, { text: 'clean' });
    await stateOf(daemon, approving, 'waiting_approval');
    expect((await api(daemon).post(`/sessions/${approving}/stop`, {})).status).toBe(204);
    await stateOf(daemon, approving, 'idle');
    expect((await api(daemon).get('/approvals')).body.data).toEqual([
      expect.objectContaining({ session_id: approving, status: 'expired' }),
    ]);
    expect(daemon.sdk.ran).toEqual([]);
  });

  it('ends a run stopped before its query starts, while its conversation is still being found', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    const { events, close } = await listen(daemon);
    daemon.sdk.script({ wait: gate().promise });
    const runtime = daemon.app.get(AgentRuntime);
    // A resumed run looks for its transcript before it queries; Stop lands in between.
    runtime.send(id, 'second');
    runtime.stop(id);
    await stateOf(daemon, id, 'idle');
    expect(daemon.sdk.calls).toHaveLength(1);
    // A stopped run ends `done` for the job that waits on it; its outcome keeps notifications quiet.
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    expect(events.find((event) => event.event === 'session.finished')?.data).toMatchObject({
      status: 'done',
      outcome: 'stopped',
    });
    close();
  });

  it('is refused with invalid_state when no run is going', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const idle = await api(daemon).post(`/sessions/${id}/stop`, {});
    expect(idle.status).toBe(409);
    expect(idle.body.error.code).toBe('invalid_state');
  });
});

describe('the Running tray', () => {
  const tray = async (daemon: AgentDaemon) => (await api(daemon).get('/agent-runs')).body.data;
  const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (value) => value === state,
      state,
    );

  it('lists a run going with its subagents nested, and drops it once it finishes', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Search the repo', type: 'Explore' } },
      { task: { id: 't2', description: 'Read the router', parent: 't1' } },
      { taskEnds: { id: 't2', status: 'completed' } },
      { wait: hold.promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    const [run] = await until(
      () => tray(daemon),
      (runs) => runs[0]?.subagents.length === 2,
      'both subagents',
    );
    expect(run).toMatchObject({ running: true, outcome: null, can_resume: true, session: { id } });
    expect(run.started_at).toBeTruthy();
    expect(run.subagents).toEqual([
      expect.objectContaining({ id: 't1', parent_id: null, type: 'Explore', status: 'working' }),
      expect.objectContaining({ id: 't2', parent_id: 't1', status: 'done' }),
    ]);
    // The Session carries the same subagents, for the waiting row and the Session panel.
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.subagents).toEqual([
      expect.objectContaining({ id: 't1', status: 'working' }),
      expect.objectContaining({ id: 't2', status: 'done' }),
    ]);

    hold.open();
    await stateOf(daemon, id, 'idle');
    expect(await tray(daemon)).toEqual([]);
  });

  it('gives each subagent the model of its first message, and none before it has spoken', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Search the repo' } },
      { task: { id: 't2', description: 'Read the router' } },
      { usage: { id: 'm1', task: 't1', model: 'claude-haiku-5-5', input: 10, output: 5 } },
      { usage: { id: 'm2', task: 't1', model: 'claude-sonnet-5-5', input: 10, output: 5 } },
      { wait: hold.promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    const subagents = await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.subagents,
      (list) => list.find((one: { id: string }) => one.id === 't1')?.model !== null && list.length === 2,
      'the first subagent has a model',
    );
    expect(subagents).toEqual([
      expect.objectContaining({ id: 't1', model: 'claude-haiku-5-5' }),
      expect.objectContaining({ id: 't2', model: null }),
    ]);
    hold.open();
    await stateOf(daemon, id, 'idle');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.subagents[0].model).toBe('claude-haiku-5-5');
  });

  it('records which subagent an Approval was asked for, and none for the main agent', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script(
      { task: { id: 't1', description: 'Run the tests' } },
      { tool: 'Bash', input: { command: 'pnpm test' }, agent: 't1' },
      { tool: 'Bash', input: { command: 'pnpm lint' } },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    for (const command of ['pnpm test', 'pnpm lint']) {
      const [pending] = await until(
        async () => (await api(daemon).get('/approvals?status=pending')).body.data,
        (list) => list.length === 1 && list[0].summary.includes(command),
        `the Approval for ${command}`,
      );
      expect(pending.subagent_id).toBe(command === 'pnpm test' ? 't1' : null);
      await api(daemon).post(`/approvals/${pending.id}/decision`, { decision: 'approved' });
    }
    await stateOf(daemon, id, 'idle');
  });

  it('keeps a stopped run with its subagents interrupted, and Play has the agent resume each by its id', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Search the repo', type: 'explorer' } },
      { tool: 'Grep', input: { pattern: 'router' }, agent: 't1' },
      { task: { id: 't2', description: 'Read the docs' } },
      { taskEnds: { id: 't2', status: 'completed' } },
      { wait: gate().promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.subagents.length === 2,
      'the subagents',
    );
    await api(daemon).post(`/sessions/${id}/stop`, {});
    await stateOf(daemon, id, 'idle');

    const [kept] = await tray(daemon);
    expect(kept).toMatchObject({ running: false, outcome: 'stopped' });
    expect(kept.finished_at).toBeTruthy();
    expect(kept.subagents).toEqual([
      expect.objectContaining({ id: 't1', status: 'interrupted' }),
      expect.objectContaining({ id: 't2', status: 'done' }),
    ]);

    // The agent resumes `t1` by its id: Claude Code starts it again under the same task id.
    const resumed = gate();
    daemon.sdk.script(
      { wait: resumed.promise },
      { task: { id: 't1', description: 'Search the repo', type: 'explorer' } },
      { taskEnds: { id: 't1', status: 'completed' } },
    );
    const before = daemon.sdk.calls.length;
    const played = await api(daemon).post(`/sessions/${id}/resume`, {});
    expect(played.status).toBe(202);
    await until(
      () => daemon.sdk.calls.length,
      (count) => count > before,
      'the Play run',
    );
    const call = daemon.sdk.calls.at(-1);
    expect(call?.prompt).toMatch(/^Carry on from where you stopped\.\n\n/);
    expect(call?.prompt).toMatch(/- `t1` \(explorer\): Search the repo\. Last step: \S+/);
    expect(call?.prompt).not.toContain('t2');
    expect(call?.prompt).toContain('SendMessage, its id as `to`');
    expect(call?.prompt).toContain('check whether it already took effect');
    expect(call?.options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBe('1');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.subagents).toEqual([
      expect.objectContaining({ id: 't1', status: 'interrupted' }),
    ]);

    resumed.open();
    await stateOf(daemon, id, 'idle');
    const [again] = (await api(daemon).get(`/sessions/${id}`)).body.data.subagents;
    expect(again).toMatchObject({ id: 't1', status: 'done', finished_at: expect.any(String) });
    // Its time counts from the resume, not from the run that cut it off.
    const cutAt = kept.subagents.find((one: { id: string }) => one.id === 't1').finished_at;
    expect(again.started_at >= cutAt).toBe(true);
    expect(await tray(daemon)).toEqual([]);
  });

  it('names no interrupted subagent once the run was dismissed', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ task: { id: 't1', description: 'Search the repo' } }, { wait: gate().promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.subagents.length === 1,
      'the subagent',
    );
    await api(daemon).post(`/sessions/${id}/stop`, {});
    await stateOf(daemon, id, 'idle');
    expect((await api(daemon).delete(`/agent-runs/${id}`)).status).toBe(204);

    await api(daemon).post(`/sessions/${id}/resume`, {});
    await stateOf(daemon, id, 'idle');
    expect(daemon.sdk.calls.at(-1)?.prompt).not.toContain('t1');
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.subagents).toEqual([]);
  });

  it('says on the run that Claude Code retries a failed request, until a reply streams', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const first = gate();
    const second = gate();
    daemon.sdk.script(
      { apiRetry: { attempt: 2, max: 10, delayMs: 4_000 } },
      { wait: first.promise },
      { text: 'Back.' },
      { wait: second.promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    const [retrying] = await until(
      () => tray(daemon),
      (runs) => runs[0]?.retry !== null && runs[0]?.retry !== undefined,
      'the retry',
    );
    expect(retrying.retry).toMatchObject({ attempt: 2, max_retries: 10, retry_at: expect.any(String) });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
    expect(messages.at(-1).parts).toContainEqual({ kind: 'step', text: 'Retrying 2/10 in 4s' });

    first.open();
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.retry === null,
      'the retry to clear',
    );
    second.open();
    await stateOf(daemon, id, 'idle');
  });

  it('keeps a paused run for Play, and a run that hit its limit for Retry, until dismissed', async () => {
    const daemon = await start();
    const paused = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${paused}/messages`, { text: 'work' });
    await stateOf(daemon, paused, 'working');
    // Paused once the agent took the scripted wait, so the next run gets its own script.
    await until(
      async () => daemon.sdk.calls.length,
      (calls) => calls > 0,
      'the agent to get the prompt',
    );
    expect((await api(daemon).post(`/sessions/${paused}/pause`, {})).status).toBe(204);
    await stateOf(daemon, paused, 'idle');

    const limited = daemon.createSession();
    daemon.sdk.script({ task: { id: 't1', description: 'Run the tests' } }, { rejected: true });
    await api(daemon).post(`/sessions/${limited}/messages`, { text: 'work' });
    await stateOf(daemon, limited, 'failed');

    const runs = await tray(daemon);
    expect(
      runs.map((run: { session: { id: string }; outcome: string }) => [run.session.id, run.outcome]).sort(),
    ).toEqual(
      [
        [paused, 'paused'],
        [limited, 'rate_limited'],
      ].sort(),
    );

    expect(runs.find((run: { session: { id: string } }) => run.session.id === limited).subagents).toEqual([
      expect.objectContaining({ id: 't1', status: 'interrupted' }),
    ]);

    // The agent resumes `t1`, so no follow-up goes out.
    daemon.sdk.script(
      { task: { id: 't1', description: 'Run the tests' } },
      { taskEnds: { id: 't1', status: 'completed' } },
    );
    await api(daemon).post(`/sessions/${limited}/resume`, {});
    await stateOf(daemon, limited, 'idle');
    expect(daemon.sdk.calls.at(-1)?.prompt).toContain('Try again');
    expect(daemon.sdk.calls.at(-1)?.prompt).toContain('- `t1`');
    // The run ended on a refused request: Claude Code is not asked to run its turn again.
    expect(daemon.sdk.calls.at(-1)?.options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBeUndefined();

    expect((await api(daemon).delete(`/agent-runs/${paused}`)).status).toBe(204);
    expect(await tray(daemon)).toEqual([]);
  });

  it('keeps a run the daemon restart interrupted', async () => {
    const dataDir = (await start()).dataDir;
    const first = running[0] as AgentDaemon;
    const id = first.createSession();
    first.sdk.script({ task: { id: 't1', description: 'Search the repo' } }, { wait: gate().promise });
    await api(first).post(`/sessions/${id}/messages`, { text: 'work' });
    await until(
      () => tray(first),
      (runs) => runs[0]?.subagents.length === 1,
      'the subagent',
    );
    await api(first).patch('/settings', { continue_after_restart: false });
    await running.pop()?.stop();

    const again = await start({ dataDir });
    expect(await tray(again)).toEqual([
      expect.objectContaining({
        running: false,
        outcome: 'interrupted',
        subagents: [expect.objectContaining({ id: 't1', status: 'interrupted' })],
      }),
    ]);
    const agents = again.app.get<Store>(STORE).db.select().from(runAgents).all();
    expect(agents).toEqual([expect.objectContaining({ taskId: 't1', status: 'interrupted' })]);
  });

  it('refuses Play while a run is going and Dismiss on it', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    await stateOf(daemon, id, 'working');
    expect((await api(daemon).post(`/sessions/${id}/resume`, {})).body.error.code).toBe('session_busy');
    expect((await api(daemon).delete(`/agent-runs/${id}`)).body.error.code).toBe('session_busy');
  });
});

describe('daemon restart', () => {
  it('fails Sessions left waiting and expires their Approvals', async () => {
    const dataDir = (await start()).dataDir;
    const daemon = running[0] as AgentDaemon;
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'rm -rf build' } });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'clean' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'waiting_approval',
    );
    await switchingOff(daemon);
    await running.pop()?.stop();

    const again = await start({ dataDir });
    expect((await api(again).get(`/sessions/${id}`)).body.data.state).toBe('failed');
    const approvals = await api(again).get('/approvals');
    expect(approvals.body.data).toEqual([expect.objectContaining({ kind: 'command', status: 'expired' })]);
    const log = await api(again).get('/action-log');
    expect(log.body.data).toEqual([
      expect.objectContaining({ command: 'rm -rf build', outcome: 'failed', error_message: 'interrupted' }),
    ]);
  });
});

describe('the Agent runs page', () => {
  const detail = async (daemon: AgentDaemon, id: string) => (await api(daemon).get(`/agent-runs/${id}`)).body.data;
  const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (value) => value === state,
      state,
    );

  it('keeps each tool call with its phase and time, and says where the run is', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    const hold = gate();
    daemon.sdk.script(
      { tool: 'Read', input: { file_path: 'a.ts' } },
      { tool: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } },
      { tool: 'Bash', input: { command: 'pnpm test backend' }, hold: hold.promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'fix it' });
    const open = await until(
      () => detail(daemon, id),
      (value) => value.steps.some((step: { finished_at: string | null }) => step.finished_at === null),
      'the open command',
    );

    expect(open.steps.map((step: { tool: string; phase: string }) => [step.tool, step.phase])).toEqual([
      ['Read', 'reading'],
      ['Edit', 'editing'],
      ['Bash', 'commands'],
    ]);
    expect(open.run).toMatchObject({ running: true, health: 'on_track', activity: 'Running pnpm test backend' });
    expect(open.stages.find((one: { state: string }) => one.state === 'now').id).toBe('run_tests');
    expect(open.run.split.map((one: { phase: string }) => one.phase)).toEqual([
      'thinking',
      'reading',
      'editing',
      'commands',
      'subagents',
      'waiting_you',
      'waiting_limit',
    ]);

    hold.open();
    await stateOf(daemon, id, 'idle');
    const done = await detail(daemon, id);
    expect(done.steps.every((step: { ok: boolean | null }) => step.ok === true)).toBe(true);
    expect(done.failure).toBeNull();
  });

  it('says a run waits on the operator, and for what', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'rm -rf build' } });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'clean' });
    const [run] = await until(
      async () => (await api(daemon).get('/agent-runs')).body.data,
      (runs) => runs[0]?.health === 'needs_you',
      'needs you',
    );
    expect(run.health_reason).toMatch(/^Waiting on you for \d+s: Running rm -rf build$/);
    const [approval] = (await api(daemon).get('/approvals')).body.data;
    await api(daemon).post(`/approvals/${approval.id}/decision`, { decision: 'approved' });
    await stateOf(daemon, id, 'idle');
    // Time spent on the Approval is kept apart from the call's own time.
    const ended = await detail(daemon, id);
    expect(ended.run.split.find((one: { phase: string }) => one.phase === 'waiting_you').ms).toBeGreaterThanOrEqual(0);
  });

  it('explains a run the network could not reach', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    daemon.sdk.script(
      {
        tool: 'Bash',
        input: { command: 'pnpm install' },
        fails: 'getaddrinfo ENOTFOUND registry.example.com',
      },
      { crash: 'process died' },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'bump deps' });
    await stateOf(daemon, id, 'failed');

    const [run] = (await api(daemon).get('/agent-runs')).body.data;
    expect(run).toMatchObject({ health: 'failed', outcome: 'failed' });
    expect(run.health_reason).toContain('pnpm install');
    const { failure } = await detail(daemon, id);
    expect(failure).toMatchObject({ kind: 'network_blocked' });
    expect(failure.raw).toContain('ENOTFOUND');
  });

  it('explains a usage limit, and reports 404 for a Session that never ran', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    expect((await api(daemon).get(`/agent-runs/${id}`)).status).toBe(404);
    daemon.sdk.script({ rejected: true });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    await stateOf(daemon, id, 'failed');
    expect((await detail(daemon, id)).failure).toMatchObject({ kind: 'rate_limited' });
  });

  it('keeps what a run cost and adds the day up', async () => {
    const daemon = await start();
    const first = daemon.createSession();
    const second = daemon.createSession();
    daemon.sdk.script({ cost: { usd: 0.25, tokens: 1000 } }, { text: 'ok' });
    await api(daemon).post(`/sessions/${first}/messages`, { text: 'one' });
    await stateOf(daemon, first, 'idle');
    daemon.sdk.script({ cost: { usd: 0.5, tokens: 2000 } }, { text: 'ok' });
    await api(daemon).post(`/sessions/${second}/messages`, { text: 'two' });
    await stateOf(daemon, second, 'idle');

    expect((await detail(daemon, first)).run).toMatchObject({ cost_usd: 0.25, tokens: 1000 });
    expect((await api(daemon).get('/agent-runs/usage')).body.data).toEqual({ cost_usd: 0.75, tokens: 3000, runs: 2 });
  });

  describe('follow-ups: Queue and Steer', () => {
    const queued = async (daemon: AgentDaemon, id: string): Promise<string[]> =>
      (await api(daemon).get(`/sessions/${id}`)).body.data.queued_messages.map((one: { text: string }) => one.text);
    const idOf = async (daemon: AgentDaemon, id: string, text: string): Promise<string> =>
      (await api(daemon).get(`/sessions/${id}`)).body.data.queued_messages.find(
        (one: { text: string }) => one.text === text,
      ).id;
    const prompts = (daemon: AgentDaemon) => daemon.sdk.calls.map((call) => call.prompt);
    const drained = (daemon: AgentDaemon, id: string) =>
      until(
        async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
        (session) => session.state === 'idle' && session.queued_messages.length === 0,
        'the queue to run out',
      );
    /**
     * Starts a run on `first` that waits on `hold`, then plays `after`. It returns once the agent is at that wait: a stop
     * before then could end the run before the agent got `first`, and a Steer before then is read as the turn starts.
     */
    const runningWith = async (daemon: AgentDaemon, id: string, hold: Promise<void>, ...after: Step[]) => {
      const waiting = gate();
      daemon.sdk.script({ act: () => waiting.open() }, { wait: hold }, ...after);
      await api(daemon).post(`/sessions/${id}/messages`, { text: 'first' });
      await waiting.promise;
      await stateOf(daemon, id, 'working');
    };

    it('queues any number of messages in order, and the oldest goes out each time a run ends done', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      await runningWith(daemon, id, hold.promise);
      const two = await api(daemon).post(`/sessions/${id}/queue`, { text: 'two' });
      expect(two.body.data).toEqual({ steered: false, queued: true, id: expect.any(String), note: null });
      for (const text of ['three', 'four', 'five']) await api(daemon).post(`/sessions/${id}/queue`, { text });
      expect(await queued(daemon, id)).toEqual(['two', 'three', 'four', 'five']);

      hold.open();
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'two', 'three', 'four', 'five']);
    });

    it('starts the message at once when no run goes and nothing is queued', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const sent = await api(daemon).post(`/sessions/${id}/queue`, { text: 'nothing runs' });
      expect(sent.body.data).toEqual({ steered: false, queued: false, id: null, note: null });
      await stateOf(daemon, id, 'idle');
      expect(prompts(daemon)).toEqual(['nothing runs']);
    });

    it('holds the whole queue after Stop, until Resume starts the oldest and the rest follow', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      await runningWith(daemon, id, gate().promise);
      for (const text of ['a', 'b']) await api(daemon).post(`/sessions/${id}/queue`, { text });
      await api(daemon).post(`/sessions/${id}/stop`, {});
      await stateOf(daemon, id, 'idle');
      expect(prompts(daemon)).toEqual(['first']);
      expect(await queued(daemon, id)).toEqual(['a', 'b']);

      expect((await api(daemon).post(`/sessions/${id}/queue/resume`, {})).status).toBe(204);
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'a', 'b']);
    });

    it('releases a held queue on a new message: it joins the end and the oldest starts', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      await runningWith(daemon, id, gate().promise);
      await api(daemon).post(`/sessions/${id}/queue`, { text: 'held' });
      await api(daemon).post(`/sessions/${id}/stop`, {});
      await stateOf(daemon, id, 'idle');

      const added = await api(daemon).post(`/sessions/${id}/queue`, { text: 'new' });
      expect(added.body.data).toMatchObject({ steered: false, queued: true });
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'held', 'new']);
    });

    it('Send now starts a held message, and the rest of the queue follows it', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      await runningWith(daemon, id, gate().promise);
      for (const text of ['a', 'b']) await api(daemon).post(`/sessions/${id}/queue`, { text });
      await api(daemon).post(`/sessions/${id}/stop`, {});
      await stateOf(daemon, id, 'idle');

      const sent = await api(daemon).post(`/sessions/${id}/queue/${await idOf(daemon, id, 'b')}/send`, {});
      expect(sent.body.data).toEqual({ steered: false, queued: false, id: null, note: null });
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'b', 'a']);
    });

    it('moves a queued message before another or to the end, and the run takes them in the new order', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      await runningWith(daemon, id, hold.promise);
      for (const text of ['a', 'b', 'c']) await api(daemon).post(`/sessions/${id}/queue`, { text });
      const a = await idOf(daemon, id, 'a');
      const c = await idOf(daemon, id, 'c');

      expect((await api(daemon).post(`/sessions/${id}/queue/${c}/move`, { before_id: a })).status).toBe(204);
      expect(await queued(daemon, id)).toEqual(['c', 'a', 'b']);
      expect((await api(daemon).post(`/sessions/${id}/queue/${c}/move`, { before_id: null })).status).toBe(204);
      expect(await queued(daemon, id)).toEqual(['a', 'b', 'c']);
      expect((await api(daemon).post(`/sessions/${id}/queue/no-such/move`, { before_id: null })).status).toBe(404);
      expect((await api(daemon).post(`/sessions/${id}/queue/${a}/move`, { before_id: 'no-such' })).status).toBe(404);

      hold.open();
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'a', 'b', 'c']);
    });

    it('edits a message in its place, removes one without sending it, and answers 404 once one has left', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      await runningWith(daemon, id, hold.promise);
      for (const text of ['x', 'y', 'z']) await api(daemon).post(`/sessions/${id}/queue`, { text });
      const y = await idOf(daemon, id, 'y');
      const z = await idOf(daemon, id, 'z');

      const edited = await api(daemon).patch(`/sessions/${id}/queue/${y}`, { text: 'y, edited' });
      expect(edited.body.data).toMatchObject({ id: y, text: 'y, edited' });
      expect((await api(daemon).delete(`/sessions/${id}/queue/${z}`)).status).toBe(204);
      expect((await api(daemon).delete(`/sessions/${id}/queue/${z}`)).status).toBe(204);
      expect(await queued(daemon, id)).toEqual(['x', 'y, edited']);
      expect((await api(daemon).patch(`/sessions/${id}/queue/${z}`, { text: 'back' })).status).toBe(404);
      expect((await api(daemon).post(`/sessions/${id}/queue/${z}/send`, {})).status).toBe(404);
      expect((await api(daemon).patch(`/sessions/${id}/queue/${y}`, { text: '  ' })).status).toBe(400);

      hold.open();
      await drained(daemon, id);
      expect(prompts(daemon)).toEqual(['first', 'x', 'y, edited']);
    });

    it('steers into the running Claude Code turn: the agent reads it at its next step, and the turn shows it', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      await runningWith(daemon, id, hold.promise, { text: 'Skipped it.' });

      const steer = await api(daemon).post(`/sessions/${id}/steer`, { text: 'skip the migration' });
      expect(steer.body.data).toEqual({ steered: true, queued: false, id: null, note: null });
      const live = (await api(daemon).get(`/sessions/${id}/messages`)).body.data;
      expect(live.at(-1).parts).toContainEqual({ kind: 'steer', text: 'skip the migration' });
      expect(live.filter((one: { role: string }) => one.role === 'user')).toHaveLength(1);

      hold.open();
      await stateOf(daemon, id, 'idle');
      expect(daemon.sdk.steers).toEqual(['skip the migration']);
      expect(prompts(daemon)).toEqual(['first']);
      const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
        role: string;
        parts: object[];
      }[];
      expect(messages.map((one) => one.role)).toEqual(['user', 'agent']);
      expect(messages[1]?.parts).toEqual([
        { kind: 'steer', text: 'skip the migration' },
        { kind: 'text', text: 'Noted.' },
        { kind: 'text', text: 'Skipped it.' },
      ]);
    });

    it('takes a steer sent while the run starts into its turn once the turn opens', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      daemon.sdk.script({ wait: hold.promise });
      await api(daemon).post(`/sessions/${id}/messages`, { text: 'first' });
      const steer = await api(daemon).post(`/sessions/${id}/steer`, { text: 'early' });
      expect(steer.body.data).toEqual({ steered: true, queued: false, id: null, note: null });

      hold.open();
      await stateOf(daemon, id, 'idle');
      expect(daemon.sdk.steers).toEqual(['early']);
      expect(prompts(daemon)).toEqual(['first']);
      expect(await queued(daemon, id)).toEqual([]);
    });

    it('Send now steers a queued message into the running turn', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      const hold = gate();
      await runningWith(daemon, id, hold.promise);
      for (const text of ['now please', 'later']) await api(daemon).post(`/sessions/${id}/queue`, { text });

      const sent = await api(daemon).post(`/sessions/${id}/queue/${await idOf(daemon, id, 'now please')}/send`, {});
      expect(sent.body.data).toMatchObject({ steered: true });
      expect(await queued(daemon, id)).toEqual(['later']);
      hold.open();
      await drained(daemon, id);
      expect(daemon.sdk.steers).toEqual(['now please']);
      expect(prompts(daemon)).toEqual(['first', 'later']);
    });

    it('queues a steer that is a command, or that comes while an Approval waits, and says why', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      await runningWith(daemon, id, gate().promise);
      const command = await api(daemon).post(`/sessions/${id}/steer`, { text: '/compact' });
      expect(command.body.data).toMatchObject({
        steered: false,
        queued: true,
        note: expect.stringContaining('Commands'),
      });

      const approving = daemon.createSession({ access_mode: AccessMode.Supervised });
      daemon.sdk.script({ tool: 'Bash', input: { command: 'rm -rf build' } });
      await api(daemon).post(`/sessions/${approving}/messages`, { text: 'clean' });
      await stateOf(daemon, approving, 'waiting_approval');
      const waiting = await api(daemon).post(`/sessions/${approving}/steer`, { text: 'go on' });
      expect(waiting.body.data).toMatchObject({
        steered: false,
        queued: true,
        note: expect.stringContaining('Approval'),
      });
      expect(await queued(daemon, approving)).toEqual(['go on']);
      expect(daemon.sdk.steers).toEqual([]);
    });

    it('puts a steer the agent had not read back at the front of the queue when the run stops', async () => {
      const daemon = await start();
      const id = daemon.createSession();
      await runningWith(daemon, id, gate().promise);
      await api(daemon).post(`/sessions/${id}/queue`, { text: 'later' });
      expect((await api(daemon).post(`/sessions/${id}/steer`, { text: 'unread' })).body.data.steered).toBe(true);

      await api(daemon).post(`/sessions/${id}/stop`, {});
      await stateOf(daemon, id, 'idle');
      expect(await queued(daemon, id)).toEqual(['unread', 'later']);
      expect(daemon.sdk.steers).toEqual([]);
      expect(prompts(daemon)).toEqual(['first']);
    });

    it('keeps the queue through a daemon restart, held', async () => {
      const first = await start();
      const id = first.createSession();
      await runningWith(first, id, gate().promise);
      await api(first).post(`/sessions/${id}/queue`, { text: 'kept' });
      await switchingOff(first);
      await running.pop()?.stop();

      const again = await start({ dataDir: first.dataDir });
      expect(await queued(again, id)).toEqual(['kept']);
      expect(again.sdk.calls).toHaveLength(0);
    });

    it('takes no follow-ups for a Session that takes no messages, and answers 404 for one not there', async () => {
      const daemon = await start();
      const id = daemon.createSession({ kind: SessionKind.PrReview });
      for (const route of ['queue', 'steer']) {
        const sent = await api(daemon).post(`/sessions/${id}/${route}`, { text: 'hello' });
        expect(sent.body.error.code).toBe('invalid_state');
      }
      expect((await api(daemon).delete('/sessions/no-such-session/queue/x')).status).toBe(404);
    });
  });

  it('stops every run going and dismisses every ended run', async () => {
    const daemon = await start();
    const a = daemon.createSession();
    const b = daemon.createSession();
    const limited = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    await api(daemon).post(`/sessions/${limited}/messages`, { text: 'x' });
    await stateOf(daemon, limited, 'failed');
    daemon.sdk.script({ wait: gate().promise });
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${a}/messages`, { text: 'x' });
    await api(daemon).post(`/sessions/${b}/messages`, { text: 'x' });
    await stateOf(daemon, a, 'working');
    await stateOf(daemon, b, 'working');

    expect((await api(daemon).post('/agent-runs/stop-all', {})).body.data).toEqual({ stopped: 2 });
    await stateOf(daemon, a, 'idle');
    await stateOf(daemon, b, 'idle');
    expect((await api(daemon).get('/agent-runs')).body.data).toHaveLength(3);

    expect((await api(daemon).delete('/agent-runs')).body.data).toEqual({ dismissed: 3 });
    expect((await api(daemon).get('/agent-runs')).body.data).toEqual([]);
  });
});

describe('forking from a response', () => {
  /** The fixture's Repo kind makes no Sessions of its own: it makes them the way the real one does, minus the worktree. */
  const makesSessions = (daemon: AgentDaemon) => {
    const handler = daemon.app.get(SessionKinds).get(SessionKind.Repo);
    const sessions = daemon.app.get(SessionsService);
    if (handler) {
      handler.create = (body) => {
        const input = body as { repo_id: string; branch: string };
        return sessions.view(sessions.create({ kind: SessionKind.Repo, repoId: input.repo_id, branch: input.branch }));
      };
    }
  };
  type Said = { id: string; role: string; parts: { kind: string; text?: string }[] };
  const said = async (daemon: AgentDaemon, id: string) =>
    ((await api(daemon).get(`/sessions/${id}/messages`)).body.data as Said[]).map((message) => ({
      id: message.id,
      role: message.role,
      text: message.parts.map((part) => part.text ?? '').join(''),
    }));

  it('opens a new Session holding the conversation up to that response, and leaves the source alone', async () => {
    const daemon = await start();
    makesSessions(daemon);
    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    daemon.sdk.script({ text: 'Second answer.' });
    await converse(daemon, id, 'second');
    const [, firstAnswer] = await said(daemon, id);

    const forked = await api(daemon).post(`/sessions/${id}/messages/${firstAnswer?.id}/fork`);
    expect(forked.status).toBe(201);
    const copy = forked.body.data;
    expect(copy.id).not.toBe(id);
    expect(copy.kind).toBe('repo');
    expect(copy.title).toMatch(/\(fork\)$/);

    expect((await said(daemon, copy.id)).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'first' },
      { role: 'agent', text: 'Done.' },
    ]);
    expect((await said(daemon, id)).map(({ text }) => text)).toEqual(['first', 'Done.', 'second', 'Second answer.']);
  });

  it('keeps plan mode in the fork of a Session that plans', async () => {
    const daemon = await start();
    makesSessions(daemon);
    const id = daemon.createSession();
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, id, 'plan the fix');
    const [, answer] = await said(daemon, id);
    const forked = await api(daemon).post(`/sessions/${id}/messages/${answer?.id}/fork`);
    expect(forked.body.data.interaction_mode).toBe('plan');
  });

  it('gives the fork its own copy of the files attached so far, which outlives the source', async () => {
    const daemon = await start();
    makesSessions(daemon);
    const id = daemon.createSession();
    const saved = await request(daemon.url)
      .post(`/api/sessions/${id}/attachments?name=notes.txt`)
      .set(daemon.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('steps to break it'));
    await converse(daemon, id, withAttachments('see the notes', [saved.body.data]));
    const [, answer] = await said(daemon, id);

    const copy = (await api(daemon).post(`/sessions/${id}/messages/${answer?.id}/fork`)).body.data;
    const own = path.join(daemon.dataDir, 'attachments', copy.id, path.basename(saved.body.data.path));
    expect(await readFile(own, 'utf8')).toBe('steps to break it');
    const [question] = await said(daemon, copy.id);
    expect(splitAttachments(question?.text ?? '').attachments.map((file) => file.path)).toEqual([own]);

    await daemon.app.get(Attachments).remove(id);
    const read = await request(daemon.url)
      .get(`/api/sessions/${copy.id}/attachments/${path.basename(own)}`)
      .set(daemon.auth);
    expect(read.status).toBe(200);
  });

  it('refuses a message that is not an agent response, and a Session with no conversation', async () => {
    const daemon = await start();
    makesSessions(daemon);
    const id = daemon.createSession();
    expect((await api(daemon).post(`/sessions/${id}/messages/nothing/fork`)).status).toBe(409);
    await converse(daemon, id, 'first');
    const [question] = await said(daemon, id);
    expect((await api(daemon).post(`/sessions/${id}/messages/${question?.id}/fork`)).status).toBe(404);
  });
});
