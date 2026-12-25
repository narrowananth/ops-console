#!/usr/bin/env node
// A stand-in for Cursor's CLI, `cursor-agent`, for the Cursor tests. Its state lives in the account's folder (its
// HOME), under `.fake-cursor`: `auth.json` once signed in, `script.json` for what `acp` plays, `log.jsonl` for what it
// was sent. `login` prints a page and signs in when `.fake-cursor/approve` appears; `acp` speaks ACP over stdio and keeps
// each session in the config folder it is given, as Cursor's does. With none it keeps nothing: Cursor would use the
// operator's own, which no test writes to.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const state = path.join(process.env.HOME ?? '.', '.fake-cursor');
mkdirSync(state, { recursive: true });
const log = (entry) => appendFileSync(path.join(state, 'log.jsonl'), `${JSON.stringify(entry)}\n`);
const command = process.argv[2];
log({
  command,
  cwd: process.cwd(),
  store: process.env.AGENT_CLI_CREDENTIAL_STORE ?? null,
  gitConfig: process.env.GIT_CONFIG_GLOBAL ?? null,
  probe: process.env.ACCOUNT_PROBE ?? null,
  via: process.env.VIA_PROGRAM ?? null,
});

if (command === 'login') {
  process.stdout.write('\u001b[1mOpen this page to sign in:\u001b[0m https://cursor.example.com/login?code=fake\n');
  const timer = setInterval(() => {
    if (!existsSync(path.join(state, 'approve'))) return;
    clearInterval(timer);
    writeFileSync(path.join(state, 'auth.json'), JSON.stringify({ email: 'dev@cursor.example' }));
    process.exit(0);
  }, 20);
} else if (command === 'status') {
  // `.fake-cursor/slow` holds the answer, for a Check timeout.
  if (existsSync(path.join(state, 'slow'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
  const auth = path.join(state, 'auth.json');
  if (!existsSync(auth)) {
    process.stdout.write('Not logged in\n');
    process.exit(1);
  }
  process.stdout.write(`Logged in as ${JSON.parse(readFileSync(auth, 'utf8')).email}\n`);
} else if (command === 'logout') {
  rmSync(path.join(state, 'auth.json'), { force: true });
  process.stdout.write('Logged out\n');
} else if (command === 'acp') {
  acp();
} else {
  process.stderr.write(`unknown command ${command}\n`);
  process.exit(2);
}

function acp() {
  const script = existsSync(path.join(state, 'script.json'))
    ? JSON.parse(readFileSync(path.join(state, 'script.json'), 'utf8'))
    : { turns: [] };
  // Each run is a new process: the turn it is on is kept in the state folder.
  const turnFile = path.join(state, 'turn');
  let turn = existsSync(turnFile) ? Number(readFileSync(turnFile, 'utf8')) : 0;
  let nextId = 1000;
  const waiting = new Map();
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } });
  const historyFile = path.join(state, 'history.json');
  const history = () => (existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, 'utf8')) : []);
  const remember = (text) => writeFileSync(historyFile, JSON.stringify([...history(), text]));
  const opened = () => {
    const sessionId = randomUUID();
    if (process.env.CURSOR_CONFIG_DIR) {
      const folder = path.join(process.env.CURSOR_CONFIG_DIR, 'acp-sessions', sessionId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'store.db'), 'the conversation');
    }
    return { sessionId };
  };
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      send({ id, method, params });
    });

  async function play(id, params) {
    const steps = script.turns[turn++] ?? [{ text: 'Done.' }];
    writeFileSync(turnFile, String(turn));
    for (const step of steps) {
      if (step.fail) return send({ id, error: { code: -32000, message: step.fail } });
      if (step.text) remember(step.text);
      if (step.text)
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.text } });
      if (step.tool) {
        const call = {
          toolCallId: step.tool.id,
          title: step.tool.title,
          kind: step.tool.kind,
          rawInput: step.tool.rawInput ?? {},
        };
        // `late` holds the input back from the first message, and `parts` are the inputs before the last one, as
        // Cursor sends them while it still writes the call.
        const [first, ...later] = [...(step.tool.late ? [{}] : (step.tool.parts ?? [])), call.rawInput];
        update(params.sessionId, { sessionUpdate: 'tool_call', status: 'pending', ...call, rawInput: first });
        for (const rawInput of later) {
          update(params.sessionId, { sessionUpdate: 'tool_call_update', ...call, rawInput });
        }
        let allowed = true;
        if (step.tool.ask) {
          // As Cursor's CLI asks: the call's title, kind and content. Its input came in the updates before.
          const { rawInput: _, ...named } = call;
          const answer = await ask('session/request_permission', {
            sessionId: params.sessionId,
            toolCall: { ...named, status: 'pending', content: step.tool.content },
            options: [
              { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
              { optionId: 'no', name: 'Reject', kind: 'reject_once' },
            ],
          });
          log({ permission: answer });
          allowed = answer?.outcome?.optionId === 'yes';
        }
        update(params.sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: step.tool.id,
          status: allowed ? 'completed' : 'failed',
        });
      }
    }
    send({ id, result: { stopReason: 'end_turn' } });
  }

  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    log({ received: message });
    if (message.method === undefined && waiting.has(message.id)) {
      waiting.get(message.id)(message.result);
      waiting.delete(message.id);
      return;
    }
    const { id, method, params } = message;
    if (method === 'initialize')
      return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if (!existsSync(path.join(state, 'auth.json')) && id !== undefined) {
      return send({ id, error: { code: -32000, message: 'Authentication required: not logged in' } });
    }
    if (method === 'session/new') return send({ id, result: opened() });
    if (method === 'session/load') {
      if (script.unloadable) return send({ id, error: { code: -32002, message: 'session not found' } });
      // As ACP asks: the whole conversation replays as updates before the answer.
      for (const text of history()) {
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
      }
      return send({ id, result: null });
    }
    if (method === 'session/set_model' && String(params?.modelId).startsWith('refused'))
      return send({ id, error: { code: -32602, message: `unknown model ${params.modelId}` } });
    if (method === 'session/set_model') return send({ id, result: {} });
    if (method === 'session/prompt') return void play(id, params);
    if (method === 'session/cancel') return;
    if (id !== undefined) send({ id, error: { code: -32601, message: `no ${method}` } });
  });
}
