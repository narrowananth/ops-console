// A stand-in for `codex app-server` (@openai/codex 0.178.0): JSON-RPC over stdio, one message per line, without the
// `jsonrpc` field, in the shapes of the generated protocol bindings. Run as
// `node codex-app-server.mjs <state dir> [-c key=value]... app-server`.
// The state dir holds `script.json` (the turns to play, in order, and the model catalog), `threads.json` (the threads
// so far, kept between processes) and `log.jsonl` (every message the console sent, and each start).
// An `mcp` step starts the stdio MCP server the thread's `config.mcp_servers` names, as Codex does: with its own `env` and
// only the variables its `env_vars` lists forwarded, and calls one of its tools.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = process.argv[2];
const args = process.argv.slice(3);
const file = (name) => path.join(dir, name);
const readJson = (name, fallback) => (existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : fallback);
const log = (entry) => appendFileSync(file('log.jsonl'), `${JSON.stringify(entry)}\n`);

log({
  start: {
    args,
    codexHome: process.env.CODEX_HOME,
    toolsKey: process.env.OPS_CONSOLE_TOOLS_KEY ?? null,
    cliproxyKey: process.env.OPS_CONSOLE_CLIPROXY_KEY ?? null,
    relayKey: process.env.OPS_CONSOLE_RELAY_KEY ?? null,
    noProxy: [process.env.NO_PROXY ?? null, process.env.no_proxy ?? null],
  },
});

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
/** The turn playing: its id, and what takes a `turn/steer` into it. Null between turns. */
let active = null;

/** Reads the TOML the console writes for an override: strings, numbers, lists and inline tables. */
function parseToml(text) {
  let at = 0;
  const space = () => {
    while (/\s/.test(text[at] ?? '')) at++;
  };
  const string = () => {
    let end = at + 1;
    while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
    const value = JSON.parse(text.slice(at, end + 1));
    at = end + 1;
    return value;
  };
  const value = () => {
    space();
    if (text[at] === '"') return string();
    if (text[at] === '[' || text[at] === '{') {
      const table = text[at] === '{';
      const close = table ? '}' : ']';
      const out = table ? {} : [];
      at++;
      for (;;) {
        space();
        if (text[at] === close) {
          at++;
          return out;
        }
        if (table) {
          space();
          const key = string();
          space();
          at++; // =
          out[key] = value();
        } else out.push(value());
        space();
        if (text[at] === ',') at++;
      }
    }
    const number = /^-?\d+(\.\d+)?/.exec(text.slice(at))[0];
    at += number.length;
    return Number(number);
  };
  return value();
}

/** The MCP servers the console opened the thread with, by name. */
let mcpServers = {};

/** The `-c` override of `key`, parsed; undefined when the console set none. */
function override(key) {
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] !== '-c') continue;
    const entry = args[index + 1];
    const eq = entry.indexOf('=');
    if (entry.slice(0, eq) === key) return parseToml(entry.slice(eq + 1));
  }
  return undefined;
}

/**
 * One model request as Codex sends it to its model provider: `POST {base_url}/responses` with the key from the variable
 * `env_key` names, streamed. Returns what came back: the status, the events' types, the text, the calls and the usage.
 */
async function callProvider({ body, model, threadId, text }) {
  const name = override('model_provider');
  const provider = name === undefined ? undefined : override(`model_providers.${name}`);
  if (!provider) throw new Error('no model provider is configured');
  const response = await fetch(`${provider.base_url}/responses`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env[provider.env_key] ?? ''}`,
      'content-type': 'application/json',
      session_id: threadId,
    },
    body: JSON.stringify(
      body ?? {
        model,
        instructions: 'You are Codex.',
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
        tools: [],
        tool_choice: 'auto',
        parallel_tool_calls: true,
        reasoning: { effort: 'medium' },
        store: false,
        stream: true,
        include: [],
        max_output_tokens: 1000,
      },
    ),
  });
  const raw = await response.text();
  if (response.status !== 200) return { status: response.status, body: raw };
  const events = raw
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
  const said = events
    .filter((event) => event.type === 'response.output_text.delta')
    .map((event) => event.delta)
    .join('');
  const done = events.find((event) => event.type === 'response.completed');
  const failed = events.find((event) => event.type === 'response.failed');
  return {
    status: 200,
    types: events.map((event) => event.type),
    text: said,
    calls: events.filter((event) => event.type === 'response.output_item.done').map((event) => event.item),
    usage: done?.response.usage ?? null,
    failed: failed?.response.error ?? null,
  };
}

/** Starts the MCP server as Codex does, and closes it once `work` is done. */
async function withMcp(server, work) {
  const config = mcpServers[server];
  if (!config) throw new Error(`no MCP server ${server}`);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...config.env };
  for (const name of config.env_vars ?? []) if (process.env[name] !== undefined) env[name] = process.env[name];
  const client = new Client({ name: 'fake-codex', version: '0.178.0' });
  await client.connect(new StdioClientTransport({ command: config.command, args: config.args ?? [], env }));
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}

/** Calls one tool; `list` logs its server's tools first. */
const callMcp = ({ server, tool, arguments: input, list }) =>
  withMcp(server, async (client) => {
    if (list) log({ mcpTools: (await client.listTools()).tools });
    return client.callTool({ name: tool, arguments: input });
  });

/** The approval policy the console opened the thread with. */
let approvalPolicy = null;
/** The folder it opened the thread in. */
let threadCwd = '/work';
/** Whether Codex asks before this MCP tool call: its policy asks, and the tool is not annotated read only. */
const asksFirst = async ({ server, tool }) =>
  approvalPolicy !== 'never' &&
  (await withMcp(server, async (client) =>
    (await client.listTools()).tools.every((one) => one.name !== tool || one.annotations?.readOnlyHint !== true),
  ));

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

async function playTurn(threadId, turnId, steps, input, model) {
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
  // A steer is a user message in the turn, from the moment Codex takes it.
  let steered = () => {};
  active = {
    turnId,
    steer: (input) => {
      const item = { type: 'userMessage', id: itemId(), clientId: null, content: input };
      started(item);
      completed(item);
      steered();
    },
  };
  for (const step of steps) {
    if (step.goalComplete) {
      // The agent finds the goal met, as Codex's `update_goal` does.
      setGoal(threadId, { status: 'complete' });
    } else if (step.compacted) {
      notify('thread/compacted', { threadId, turnId });
    } else if (step.text !== undefined) {
      const id = itemId();
      started({ type: 'agentMessage', id, text: '', phase: null });
      const half = Math.ceil(step.text.length / 2);
      for (const delta of [step.text.slice(0, half), step.text.slice(half)]) {
        notify('item/agentMessage/delta', { threadId, turnId, itemId: id, delta });
      }
      completed({ type: 'agentMessage', id, text: step.text, phase: null });
    } else if (step.plan !== undefined) {
      // Plan mode's proposed plan: streamed as `item/plan/delta`, whole in its completed item.
      const id = itemId();
      started({ type: 'plan', id, text: '' });
      notify('item/plan/delta', { threadId, turnId, itemId: id, delta: step.plan });
      completed({ type: 'plan', id, text: step.plan });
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
        // `parts` are the commands of a script Codex asks about one by one, all for the same item.
        let decision = 'accept';
        for (const command of step.parts ?? [step.command]) {
          if (decision !== 'accept') break;
          const answer = await ask('item/commandExecution/requestApproval', {
            kind: step.input ? 'writeStdin' : 'command',
            threadId,
            turnId,
            itemId: id,
            startedAtMs: Date.now(),
            environmentId: null,
            // Codex names the host alone when it asks about one.
            command: step.host ? null : command,
            cwd: step.cwd ?? threadCwd,
            reason: step.reason ?? null,
            networkApprovalContext: step.host ?? null,
            additionalPermissions: step.access ?? null,
          });
          decision = answer.result?.decision;
        }
        if (decision !== 'accept') {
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
          reason: step.reason ?? null,
          grantRoot: step.grantRoot ?? null,
        });
        decision = answer.result?.decision;
      }
      completed({ type: 'fileChange', id, changes, status: decision === 'accept' ? 'completed' : 'declined' });
    } else if (step.permissions !== undefined) {
      const answer = await ask('item/permissions/requestApproval', {
        threadId,
        turnId,
        itemId: itemId(),
        startedAtMs: Date.now(),
        cwd: '/work',
        reason: step.reason ?? null,
        permissions: step.permissions,
      });
      log({ granted: answer });
    } else if (step.mcp !== undefined || step.together !== undefined) {
      // `together` holds the MCP calls of one message: each has started before Codex asks about the first.
      const calls = (step.together ?? [step.mcp]).map((mcp) => ({
        mcp,
        base: { type: 'mcpToolCall', id: itemId(), server: mcp.server, tool: mcp.tool, arguments: mcp.arguments },
      }));
      for (const { base } of calls) started({ ...base, status: 'inProgress', error: null, result: null });
      for (const { mcp, base } of calls) {
        let result = null;
        let failure = null;
        let action = 'accept';
        // `approval: 'policy'` asks when Codex itself would.
        if (step.approval === 'policy' ? await asksFirst(mcp) : step.approval) {
          const answer = await ask('mcpServer/elicitation/request', {
            threadId,
            turnId,
            serverName: mcp.server,
            mode: 'form',
            message: `Allow the ${mcp.server} MCP server to run tool "${mcp.tool}"?`,
            requestedSchema: { type: 'object', properties: {} },
            _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: mcp.tool, tool_params: mcp.arguments },
          });
          action = answer.result?.action;
        }
        try {
          if (action !== 'accept') throw new Error('user rejected MCP tool call');
          result = await callMcp(mcp);
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
        }
        log({ mcpResult: result, mcpError: failure });
        const failed = failure !== null || result?.isError === true;
        completed({
          ...base,
          status: failed ? 'failed' : 'completed',
          error: failed ? { message: failure ?? result.content?.[0]?.text ?? 'failed' } : null,
          result,
        });
      }
    } else if (step.exit !== undefined) {
      // The app-server dies mid-turn.
      process.exit(step.exit);
    } else if (step.relay !== undefined) {
      // A model request to the provider the console configured, as Codex makes one for the turn.
      const text = input.map((part) => part.text ?? '').join('\n');
      let result;
      try {
        result = await callProvider({ ...step.relay, model, threadId, text });
      } catch (failure) {
        result = { status: 0, body: String(failure) };
      }
      log({ relay: result });
      if (result.status === 200 && result.failed === null) {
        const id = itemId();
        started({ type: 'agentMessage', id, text: '', phase: null });
        completed({ type: 'agentMessage', id, text: result.text, phase: null });
        if (result.usage) {
          const last = {
            totalTokens: result.usage.total_tokens,
            inputTokens: result.usage.input_tokens,
            cachedInputTokens: result.usage.input_tokens_details?.cached_tokens ?? 0,
            outputTokens: result.usage.output_tokens,
            reasoningOutputTokens: 0,
            cacheWriteInputTokens: 0,
          };
          notify('thread/tokenUsage/updated', {
            threadId,
            turnId,
            tokenUsage: { total: last, last, modelContextWindow: step.relay.window ?? null },
          });
        }
      } else {
        status = 'failed';
        const info =
          result.status === 429
            ? 'usageLimitExceeded'
            : result.status === 401 || result.status === 403
              ? 'unauthorized'
              : 'responseStreamDisconnected';
        error = {
          message: result.body ?? result.failed?.message ?? 'failed',
          codexErrorInfo: info,
          additionalDetails: null,
        };
        notify('error', { error, willRetry: false, threadId, turnId });
        break;
      }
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
    } else if (step.question !== undefined || step.questions !== undefined) {
      const answer = await ask('item/tool/requestUserInput', {
        threadId,
        turnId,
        itemId: itemId(),
        questions: step.questions ?? [
          { id: 'q1', header: 'Choice', question: step.question, isOther: false, isSecret: false, options: null },
        ],
        isBlocking: true,
        autoResolutionMs: null,
      });
      log({ answered: answer });
    } else if (step.unsteerable) {
      // From here the turn refuses steers, as a `/review` turn does.
      active.refuses = true;
    } else if (step.waitSteer) {
      // Holds the turn until a steer comes.
      await new Promise((resolve) => {
        steered = resolve;
      });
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
  active = null;
  const turn = { id: turnId, items, status, error, startedAt: Math.floor(Date.now() / 1000), completedAt: null };
  const threads = readJson('threads.json', {});
  threads[threadId] = [...(threads[threadId] ?? []).filter((one) => one.id !== turnId), turn];
  writeFileSync(file('threads.json'), JSON.stringify(threads));
  notify('turn/completed', { threadId, turn });
  // Codex starts the next turn toward an active goal on its own, while the script has turns for it.
  const goal = readJson('goals.json', {})[threadId];
  const script = readJson('script.json', { turns: [] });
  if (goal?.status === 'active' && (script.continueGoal ?? 0) > 0 && script.turns.length > 0) {
    script.continueGoal -= 1;
    writeFileSync(file('script.json'), JSON.stringify(script));
    setTimeout(
      () => startTurn(threadId, [{ type: 'text', text: 'Continue toward the goal.', text_elements: [] }], model),
      10,
    );
  }
}

/** Starts a turn of the script's next steps, as `turn/start` does and as Codex does for a goal. */
function startTurn(threadId, input, model, steps) {
  const script = readJson('script.json', { turns: [] });
  const played = steps ?? script.turns.shift() ?? [{ text: 'Done.' }];
  writeFileSync(file('script.json'), JSON.stringify(script));
  const turnId = `turn-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  notify('turn/started', { threadId, turn: { id: turnId, items: [], status: 'inProgress', error: null } });
  void playTurn(threadId, turnId, played, input, model);
  return turnId;
}

/** Changes the thread's goal and says so, as `thread/goal/updated` does. */
function setGoal(threadId, change) {
  const goals = readJson('goals.json', {});
  const now = Math.floor(Date.now() / 1000);
  const goal = {
    threadId,
    objective: '',
    status: 'active',
    tokensUsed: 0,
    timeUsedSeconds: 0,
    tokenBudget: null,
    createdAt: now,
    ...goals[threadId],
    ...change,
    updatedAt: now,
  };
  goals[threadId] = goal;
  writeFileSync(file('goals.json'), JSON.stringify(goals));
  notify('thread/goal/updated', { threadId, goal });
  return goal;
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
    // The script's `skills`, as Codex lists the skills it finds for each folder.
    case 'skills/list': {
      const script = readJson('script.json', {});
      return reply({
        data: (params.cwds ?? []).map((cwd) => ({ cwd, errors: [], skills: script.skills ?? [] })),
      });
    }
    // The script's `rateLimits` (the two windows), or none read yet.
    case 'account/rateLimits/read': {
      const script = readJson('script.json', {});
      if (!script.rateLimits) return fail(-32600, 'no rate limits for this account');
      return reply({ rateLimits: script.rateLimits, rateLimitResetCredits: script.resetCredits ?? null });
    }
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
      approvalPolicy = params.approvalPolicy;
      threadCwd = params.cwd ?? threadCwd;
      mcpServers = params.config?.mcp_servers ?? {};
      const threads = readJson('threads.json', {});
      const threadId = `thread-${Object.keys(threads).length + 1}`;
      threads[threadId] = [];
      writeFileSync(file('threads.json'), JSON.stringify(threads));
      return reply({ thread: thread(threadId), model: params.model, cwd: params.cwd });
    }
    case 'thread/resume':
    case 'thread/read': {
      approvalPolicy = params.approvalPolicy ?? approvalPolicy;
      threadCwd = params.cwd ?? threadCwd;
      mcpServers = params.config?.mcp_servers ?? mcpServers;
      const threads = readJson('threads.json', {});
      const turns = threads[params.threadId];
      if (!turns) return fail(-32600, `no rollout found for thread id ${params.threadId}`);
      return reply({ thread: thread(params.threadId, params.excludeTurns ? [] : turns) });
    }
    case 'thread/revert': {
      // Replaces the thread's history with the turns before `beforeTurnId`; the files stay as they are.
      const threads = readJson('threads.json', {});
      const turns = threads[params.threadId];
      if (!turns) return fail(-32600, `no rollout found for thread id ${params.threadId}`);
      const at = turns.findIndex((one) => one.id === params.beforeTurnId);
      if (at < 0) return fail(-32600, `turn ${params.beforeTurnId} is not in thread ${params.threadId}`);
      threads[params.threadId] = turns.slice(0, at);
      writeFileSync(file('threads.json'), JSON.stringify(threads));
      return reply({ thread: thread(params.threadId, threads[params.threadId]) });
    }
    case 'thread/delete': {
      // Codex finds a thread by its file, and takes it off its list with it.
      const sessions = path.join(process.env.CODEX_HOME, 'sessions');
      const files = existsSync(sessions) ? readdirSync(sessions, { recursive: true }) : [];
      if (!files.some((name) => name.includes(params.threadId)))
        return fail(-32600, `no rollout found for thread id ${params.threadId}`);
      const threads = readJson('threads.json', {});
      delete threads[params.threadId];
      writeFileSync(file('threads.json'), JSON.stringify(threads));
      return reply({});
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
      void playTurn(params.threadId, turnId, steps, params.input, params.model);
      return;
    }
    case 'thread/goal/set': {
      if (readJson('script.json', {}).goalsDisabled) return fail(-32600, 'goals feature is disabled');
      const before = readJson('goals.json', {})[params.threadId];
      const goal = setGoal(params.threadId, {
        ...(params.objective ? { objective: params.objective } : {}),
        ...(params.status ? { status: params.status } : {}),
      });
      reply({ goal });
      // An active goal that was not already being worked on starts a turn toward it.
      if (goal.status === 'active' && (before?.status !== 'active' || params.objective)) {
        startTurn(params.threadId, [{ type: 'text', text: goal.objective, text_elements: [] }], null);
      }
      return;
    }
    case 'thread/goal/get':
      if (readJson('script.json', {}).goalsDisabled) return fail(-32600, 'goals feature is disabled');
      return reply({ goal: readJson('goals.json', {})[params.threadId] ?? null });
    case 'thread/goal/clear': {
      const goals = readJson('goals.json', {});
      delete goals[params.threadId];
      writeFileSync(file('goals.json'), JSON.stringify(goals));
      notify('thread/goal/cleared', { threadId: params.threadId });
      return reply({});
    }
    case 'thread/compact/start':
      reply({});
      startTurn(params.threadId, [], null, [{ compacted: true }]);
      return;
    case 'turn/steer':
      if (active?.refuses) return fail(-32600, 'activeTurnNotSteerable');
      if (active === null || active.turnId !== params.expectedTurnId) {
        return fail(-32600, `no active turn to steer: expected ${params.expectedTurnId}`);
      }
      reply({ turnId: active.turnId });
      active.steer(params.input);
      return;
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
