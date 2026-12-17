// A stand-in for `codex app-server` (@openai/codex 0.178.0): JSON-RPC over stdio, one message per line, without the
// `jsonrpc` field, in the shapes of the generated protocol bindings. Run as
// `node codex-app-server.mjs <state dir> [-c key=value]... app-server`.
// The state dir holds `script.json` (the turns to play, in order, and the model catalog), `threads.json` (the threads
// so far, kept between processes) and `log.jsonl` (every message the console sent, and each start).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.argv[2];
const args = process.argv.slice(3);
const file = (name) => path.join(dir, name);
const readJson = (name, fallback) => (existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : fallback);
const log = (entry) => appendFileSync(file('log.jsonl'), `${JSON.stringify(entry)}\n`);

log({ start: { args, codexHome: process.env.CODEX_HOME } });

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });

let nextServerId = 0;
const answers = new Map();
/** A request of the app-server's own; resolves with the console's answer. */
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextServerId++;
    answers.set(id, resolve);
    send({ id, method, params });
  });

let interrupt = () => {};

const thread = (id, turns = []) => ({
  id,
  sessionId: id,
  preview: '',
  ephemeral: false,
  modelProvider: 'openai',
  cwd: '/',
  status: { type: 'idle' },
  turns,
});

const DEFAULT_MODELS = [
  {
    model: 'gpt-6.3-astra',
    displayName: 'GPT 6.3 Astra',
    hidden: false,
    isDefault: true,
    efforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    model: 'gpt-6-luna',
    displayName: 'GPT 6.0 Luna',
    hidden: false,
    isDefault: false,
    efforts: ['minimal', 'low', 'medium'],
  },
  { model: 'gpt-internal', displayName: 'Internal', hidden: true, isDefault: false, efforts: ['low'] },
];

async function playTurn(threadId, turnId, steps, input) {
  const items = [{ type: 'userMessage', id: `${turnId}-prompt`, clientId: null, content: input }];
  let status = 'completed';
  let error = null;
  let n = 0;
  const itemId = () => `${turnId}-item-${++n}`;
  const started = (item) => notify('item/started', { item, threadId, turnId, startedAtMs: Date.now() });
  const completed = (item) => {
    items.push(item);
    notify('item/completed', { item, threadId, turnId, completedAtMs: Date.now() });
  };
  for (const step of steps) {
    if (step.text !== undefined) {
      const id = itemId();
      started({ type: 'agentMessage', id, text: '', phase: null });
      const half = Math.ceil(step.text.length / 2);
      for (const delta of [step.text.slice(0, half), step.text.slice(half)]) {
        notify('item/agentMessage/delta', { threadId, turnId, itemId: id, delta });
      }
      completed({ type: 'agentMessage', id, text: step.text, phase: null });
    } else if (step.command !== undefined) {
      const id = itemId();
      const base = {
        type: 'commandExecution',
        id,
        command: step.command,
        cwd: '/work',
        processId: null,
        commandActions: [],
      };
      if (step.approval) {
        const answer = await ask('item/commandExecution/requestApproval', {
          kind: 'command',
          threadId,
          turnId,
          itemId: id,
          startedAtMs: Date.now(),
          environmentId: null,
          command: step.command,
          cwd: '/work',
        });
        if (answer.result?.decision !== 'accept') {
          completed({ ...base, status: 'declined', aggregatedOutput: null, exitCode: null, durationMs: null });
          continue;
        }
      }
      started({ ...base, status: 'inProgress', aggregatedOutput: null, exitCode: null, durationMs: null });
      completed({
        ...base,
        status: (step.exitCode ?? 0) === 0 ? 'completed' : 'failed',
        aggregatedOutput: step.output ?? '',
        exitCode: step.exitCode ?? 0,
        durationMs: 5,
      });
    } else if (step.fileChange !== undefined) {
      const id = itemId();
      const changes = [
        { path: step.fileChange.path, kind: { type: 'update', move_path: null }, diff: step.fileChange.diff },
      ];
      started({ type: 'fileChange', id, changes, status: 'inProgress' });
      let decision = 'accept';
      if (step.approval) {
        const answer = await ask('item/fileChange/requestApproval', {
          threadId,
          turnId,
          itemId: id,
          startedAtMs: Date.now(),
        });
        decision = answer.result?.decision;
      }
      completed({ type: 'fileChange', id, changes, status: decision === 'accept' ? 'completed' : 'declined' });
    } else if (step.rateLimits !== undefined) {
      notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex', limitName: null, ...step.rateLimits } });
    } else if (step.usage !== undefined) {
      const last = { totalTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0, ...step.usage };
      notify('thread/tokenUsage/updated', {
        threadId,
        turnId,
        tokenUsage: { total: last, last, modelContextWindow: null },
      });
    } else if (step.refresh) {
      const answer = await ask('account/chatgptAuthTokens/refresh', {
        reason: 'unauthorized',
        previousAccountId: null,
      });
      log({ refreshed: answer });
    } else if (step.question !== undefined) {
      const answer = await ask('item/tool/requestUserInput', {
        threadId,
        turnId,
        itemId: itemId(),
        questions: [
          { id: 'q1', header: 'Choice', question: step.question, isOther: false, isSecret: false, options: null },
        ],
        isBlocking: true,
        autoResolutionMs: null,
      });
      log({ answered: answer });
    } else if (step.hang) {
      await new Promise((resolve) => {
        interrupt = resolve;
      });
      status = 'interrupted';
      break;
    } else if (step.fail !== undefined) {
      status = 'failed';
      error = { message: step.fail.message, codexErrorInfo: step.fail.codexErrorInfo ?? null, additionalDetails: null };
      notify('error', { error, willRetry: false, threadId, turnId });
      break;
    }
  }
  const turn = { id: turnId, items, status, error, startedAt: Math.floor(Date.now() / 1000), completedAt: null };
  const threads = readJson('threads.json', {});
  threads[threadId] = [...(threads[threadId] ?? []).filter((one) => one.id !== turnId), turn];
  writeFileSync(file('threads.json'), JSON.stringify(threads));
  notify('turn/completed', { threadId, turn });
}

async function handle(message) {
  const { id, method, params } = message;
  const reply = (result) => send({ id, result });
  const fail = (code, text) => send({ id, error: { code, message: text } });
  switch (method) {
    case 'initialize':
      return reply({
        userAgent: 'fake-codex/0.178.0',
        codexHome: process.env.CODEX_HOME,
        platformFamily: 'unix',
        platformOs: 'macos',
      });
    case 'account/login/start':
      return reply({ type: 'chatgptAuthTokens' });
    case 'skills/extraRoots/set':
      return reply({});
    case 'model/list': {
      const script = readJson('script.json', {});
      if (script.modelListHangs) return;
      const models = script.models ?? DEFAULT_MODELS;
      return reply({
        data: models.map((one) => ({
          id: one.model,
          model: one.model,
          displayName: one.displayName,
          description: '',
          hidden: one.hidden,
          isDefault: one.isDefault,
          supportedReasoningEfforts: one.efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' })),
          defaultReasoningEffort: one.efforts[0],
        })),
        nextCursor: null,
      });
    }
    case 'thread/start': {
      const threads = readJson('threads.json', {});
      const threadId = `thread-${Object.keys(threads).length + 1}`;
      threads[threadId] = [];
      writeFileSync(file('threads.json'), JSON.stringify(threads));
      return reply({ thread: thread(threadId), model: params.model, cwd: params.cwd });
    }
    case 'thread/resume':
    case 'thread/read': {
      const threads = readJson('threads.json', {});
      const turns = threads[params.threadId];
      if (!turns) return fail(-32600, `no rollout found for thread id ${params.threadId}`);
      return reply({ thread: thread(params.threadId, turns) });
    }
    case 'turn/start': {
      const script = readJson('script.json', { turns: [] });
      const steps = script.turns.shift() ?? [{ text: 'Done.' }];
      writeFileSync(file('script.json'), JSON.stringify(script));
      const turnId = `turn-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      reply({ turn: { id: turnId, items: [], status: 'inProgress', error: null, startedAt: null, completedAt: null } });
      notify('turn/started', {
        threadId: params.threadId,
        turn: { id: turnId, items: [], status: 'inProgress', error: null },
      });
      void playTurn(params.threadId, turnId, steps, params.input);
      return;
    }
    case 'turn/interrupt':
      reply({});
      interrupt();
      return;
    default:
      if (id !== undefined) fail(-32601, `unknown method ${method}`);
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  log(message);
  if (message.method === undefined && message.id !== undefined) {
    answers.get(message.id)?.(message);
    answers.delete(message.id);
    return;
  }
  void handle(message);
});
