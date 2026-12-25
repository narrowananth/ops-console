import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AccessMode,
  FEEDBACK_TEXT_MAX,
  LIST_LOG_LINE_MAX,
  type Message,
  RunOutcome,
  TOOL_OUTPUT_LIMIT,
} from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usageFailure } from '../src/accounts/usage-source';
import { withBackgroundOutput } from '../src/agent/claude-tasks';
import { threadMessages } from '../src/agent/drivers/codex-items';
import { StdioRpc } from '../src/agent/drivers/stdio-rpc';
import { runCli } from '../src/agent/integration-cli';
import { toMessages } from '../src/agent/parts';
import { failureOf } from '../src/agent/run-failure';
import { classifyFailure } from '../src/agent/run-insight';
import { MAX_TITLE, sessionTitle, shortTitle } from '../src/agent/session-title';
import { BROWSER_EVALUATE_TOOL } from '../src/agent/session-tools';
import { callSummary } from '../src/agent/tool-classes';
import { BrowserModule } from '../src/browser/browser.module';
import { LocalServerInstaller } from '../src/connections/server-installer';
import { actionLog, runAgents, runSteps } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { scrubFeedbackText } from '../src/feedback/scrub';
import type { Keychain } from '../src/keychain/keychain';
import { NpmPackages } from '../src/mcp/npm-packages';
import { toAlertListItem } from '../src/monitor/mappers';
import { maskKeychainValues, rememberKeychainValue } from '../src/secrets/keychain-secrets';
import {
  forgetSecrets,
  maskJsonText,
  maskJsonValue,
  maskSecrets,
  rememberSecret,
  SecretStream,
  scrubValues,
} from '../src/secrets/secret-values';
import { titleOf } from '../src/welcome/past-work';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { cpuTime, tempDir, writeProgram } from './helpers';

const SECRET = 'pa"ss/word+example-1';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  forgetSecrets();
  vi.unstubAllEnvs();
});

describe('masking stored secrets', () => {
  it('masks a value as it is, JSON-escaped, URL-encoded and in base64', () => {
    rememberSecret(SECRET);
    expect(maskSecrets(`password ${SECRET} here`)).toBe('password [redacted] here');
    expect(maskSecrets(JSON.stringify({ dsn: `postgres://app:${SECRET}@db.example.com` }))).not.toContain('pa\\"ss');
    expect(maskSecrets(`?p=${encodeURIComponent(SECRET)}`)).toBe('?p=[redacted]');
    expect(maskSecrets(Buffer.from(SECRET).toString('base64'))).toContain('[redacted]');
  });

  it('masks a value as other programs encode it for a URL, a form, base64url and a longer text in base64', () => {
    const value = 'p a"ss/~wörd?>example';
    rememberSecret(value);
    const lower = (text: string) => text.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase());
    const form = new URLSearchParams({ p: value }).toString();
    expect(maskSecrets(`?p=${lower(encodeURIComponent(value))}`)).toBe('?p=[redacted]');
    expect(maskSecrets(form)).toBe('p=[redacted]');
    expect(maskSecrets(lower(form))).toBe('p=[redacted]');
    const url = Buffer.from(value).toString('base64url');
    expect(url).toMatch(/[-_]/);
    expect(maskSecrets(`v=${url}`)).toBe('v=[redacted]');
    // The place in the text decides which characters its base64 has: each of the three is masked.
    for (const user of ['ab', 'abc', 'abcd']) {
      const header = Buffer.from(`${user}:${value}@db`).toString('base64');
      const [before = '', after = '', ...more] = maskSecrets(header).split('[redacted]');
      expect(more).toEqual([]);
      const left = (text: string) => Buffer.from(text, 'base64').toString('latin1');
      expect([user, left(before).startsWith(user.slice(0, 2)), before.length + after.length < 14]).toEqual([
        user,
        true,
        true,
      ]);
    }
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

  it('masks a secret with a quote, a backslash or several lines in JSON text held in the strings of JSON', () => {
    const lines = '-----BEGIN KEY-----\nZXhhbXBsZS1rZXk\n-----END KEY-----';
    const windows = 'first\\example-line\r\nsecond"example"line';
    for (const secret of [SECRET, lines, windows]) rememberSecret(secret);
    const parts = ['ss/word', 'BEGIN KEY', 'ZXhhbXBsZS1rZXk', 'example-line', 'example'];
    let text = JSON.stringify({ a: SECRET, b: lines, c: windows });
    for (let depth = 1; depth <= 3; depth++) {
      const event = { type: 'tool_result', output: text };
      for (const masked of [maskJsonText(JSON.stringify(event)), JSON.stringify(maskJsonValue(event))]) {
        for (const part of parts) expect(masked, `depth ${depth}`).not.toContain(part);
        // The text inside is still JSON all the way down.
        let inner: unknown = JSON.parse(masked).output;
        for (let level = 1; level < depth; level++) inner = JSON.parse(inner as string).inner;
        expect(JSON.parse(inner as string)).toEqual({ a: '[redacted]', b: '[redacted]', c: '[redacted]' });
      }
      text = JSON.stringify({ inner: text });
    }
  });

  it.each([
    ['Go', 'uri\\u0026w=majority\\u003cexample\\u003e'],
    ['Gson', 'uri\\u0026w\\u003dmajority\\u003cexample\\u003e'],
    ['.NET', 'uri\\u0026w=majority\\u003Cexample\\u003E'],
  ])('masks a secret with the characters %s escapes in JSON, in the strings of JSON too', (_, written) => {
    rememberSecret('uri&w=majority<example>');
    let text = written;
    for (let depth = 1; depth <= 4; depth++) {
      expect(maskSecrets(`"${text}"`), `depth ${depth}`).toBe('"[redacted]"');
      text = JSON.stringify(text).slice(1, -1);
    }
  });

  it.each([
    ['Python', 'd\\u00fcmmy/p\\u00e4ss+\\ud83d\\udd11\\"word'],
    ['PHP', 'd\\u00fcmmy\\/p\\u00e4ss+\\ud83d\\udd11\\"word'],
    ['PHP with its letters kept', 'dümmy\\/päss+🔑\\"word'],
    ['.NET', 'd\\u00FCmmy/p\\u00E4ss\\u002B\\uD83D\\uDD11\\u0022word'],
  ])('masks a secret with a slash and letters outside ASCII as %s writes them in JSON', (_, written) => {
    rememberSecret('dümmy/päss+🔑"word');
    expect(JSON.parse(`"${written}"`)).toBe('dümmy/päss+🔑"word');
    expect(maskSecrets(`{"k":"${written}"}`)).toBe('{"k":"[redacted]"}');
    expect(maskSecrets(JSON.stringify({ t: written }))).toBe('{"t":"[redacted]"}');
  });

  it('masks each line of a key a tool prints with line numbers, and no `BEGIN` line of another key', () => {
    const lines = ['ZXhhbXBsZS1rZXktbGluZS1vbmU', 'ZXhhbXBsZS1rZXktbGluZS10d28='];
    rememberSecret(['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----'].join('\n'));
    expect(maskSecrets(`     1\t-----BEGIN PRIVATE KEY-----\n     2\t${lines[0]}\n     3\t${lines[1]}`)).toBe(
      '     1\t-----BEGIN PRIVATE KEY-----\n     2\t[redacted]\n     3\t[redacted]',
    );
  });

  it('masks a secret of several lines with the line ends a terminal prints, whole and in pieces', () => {
    const key = '-----BEGIN KEY-----\nZXhhbXBsZS1rZXk\nbW9yZS1leGFtcGxl\n-----END KEY-----';
    rememberSecret(key);
    const printed = `$ cat key\r\n${key.replaceAll('\n', '\r\n')}\r\n$ `;
    expect(maskSecrets(printed)).toBe('$ cat key\r\n[redacted]\r\n$ ');
    for (let cut = 0; cut <= printed.length; cut++) {
      const stream = new SecretStream();
      const out = stream.push(printed.slice(0, cut)) + stream.push(printed.slice(cut)) + stream.end();
      expect(out, `cut at ${cut}`).toBe('$ cat key\r\n[redacted]\r\n$ ');
    }
  });

  it.each([1_000, 24_000, 100_000])('masks a secret of %i characters and the ones beside it', (length) => {
    const long = `"${Array.from({ length: Math.ceil(length / 9) }, (_, n) => `${n}`.padStart(8, 'k')).join('\n')}`;
    rememberSecret('short-example-secret');
    rememberSecret(long);
    const forms = [
      long,
      long.replaceAll('\n', '\r\n'),
      JSON.stringify(long).slice(1, -1),
      JSON.stringify(JSON.stringify(long)).slice(3, -3),
      encodeURIComponent(long),
      Buffer.from(long).toString('base64').replace(/=+$/, ''),
    ];
    for (const form of forms) {
      expect(maskSecrets(`a ${form} b short-example-secret c`)).toBe('a [redacted] b [redacted] c');
      const stream = new SecretStream();
      const out = [stream.push(`a ${form.slice(0, 700)}`), stream.push(`${form.slice(700)} b`), stream.end()].join('');
      expect(out).toBe('a [redacted] b');
    }
    expect(maskJsonValue({ note: `a ${long} b`, other: 'short-example-secret' })).toEqual({
      note: 'a [redacted] b',
      other: '[redacted]',
    });
    expect(scrubValues(`a ${long} b pw12 c`, [long, 'pw12'])).toBe('a *** b *** c');
  });

  it('takes several thousand secrets, each the start of the next, in little time', async () => {
    const spent = await cpuTime(() => {
      for (let n = 1; n <= 5_000; n++) rememberSecret(`list-example-${'x'.repeat(n)}`);
      for (let n = 1; n <= 20_000; n++) rememberSecret(`${n}-numbered-example`);
      expect(maskSecrets(`a list-example-${'x'.repeat(4_000)} b 777-numbered-example c`)).toBe(
        'a [redacted] b [redacted] c',
      );
    });
    expect(spent).toBeLessThan(2_000);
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

describe('a text cut to a length', () => {
  const TOKEN = 'dummyA1-dummyB2-dummyC3-dummyD4';
  /** Whether any eight characters of the token are left. */
  const leaks = (text: string) =>
    [...TOKEN].some((_, at) => at + 8 <= TOKEN.length && text.includes(TOKEN.slice(at, at + 8)));
  /** The token's last character falls outside a cut that keeps the start; its first, outside one that keeps the end. */
  const startKept = `${'a'.repeat(TOOL_OUTPUT_LIMIT - TOKEN.length + 1)}${TOKEN}${'b'.repeat(200)}`;
  const endKept = `${'a'.repeat(200)}${TOKEN}${'b'.repeat(TOOL_OUTPUT_LIMIT - TOKEN.length + 1)}`;
  const toolOutput = (messages: Message[]) =>
    messages.flatMap((message) => message.parts.flatMap((part) => (part.kind === 'step' ? [part.tool?.output] : [])));

  it("masks a stored secret at the cut of a tool's output and of a Codex command's", () => {
    rememberSecret(TOKEN);
    const claude = (name: string, input: object, content: string) =>
      toolOutput(
        toMessages(
          [
            { type: 'user', uuid: 'u1', message: { content: 'go' } },
            { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 't1', name, input }] } },
            { type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content }] } },
          ].map((entry) => ({ ...entry, parent_tool_use_id: null, timestamp: '2026-12-01T10:00:00.000Z' })),
        ),
      );
    const codex = toolOutput(
      threadMessages(
        [
          {
            id: 'turn-1',
            status: 'completed',
            startedAt: 1,
            completedAt: 2,
            items: [
              {
                type: 'commandExecution',
                id: 'c1',
                command: 'cat log',
                cwd: '/work',
                status: 'completed',
                aggregatedOutput: endKept,
                exitCode: 0,
              },
            ],
          },
        ],
        false,
      ),
    );
    const read = claude('Read', { file_path: 'log' }, startKept);
    const command = claude('Bash', { command: 'cat log' }, endKept);
    for (const outputs of [read, command, codex]) {
      expect(outputs).toEqual([expect.stringMatching(/a|b/)]);
      expect(leaks(String(outputs[0]))).toBe(false);
    }
  });

  /** What a background shell shows of what it `printed`. */
  async function shellOutput(printed: string, status: 'running' | 'done'): Promise<string> {
    const root = await tempDir();
    const tasks = path.join(root, '-work', 'sdk-1', 'tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'b1.output'), printed);
    const [message] = await withBackgroundOutput(
      [
        {
          id: 'a1',
          role: 'agent',
          status: 'done',
          created_at: '2026-12-01T10:00:00.000Z',
          parts: [{ kind: 'background', task_id: 'b1', command: 'cat log', output: '', status }],
        },
      ],
      'sdk-1',
      root,
    );
    const [part] = message?.parts ?? [];
    return part?.kind === 'background' ? part.output : '';
  }

  it("masks a stored secret at the cut of a background shell's output", async () => {
    rememberSecret(TOKEN);
    const output = await shellOutput(endKept, 'done');
    expect(output.length).toBeGreaterThan(1000);
    expect(leaks(output)).toBe(false);
  });

  it('holds back the first half of a stored secret while the background shell still runs', async () => {
    rememberSecret(TOKEN);
    const half = `key: ${TOKEN.slice(0, 15)}`;
    expect(await shellOutput(half, 'running')).toBe('key: ');
    expect(await shellOutput(half, 'done')).toBe(half);
  });

  /** The token's last character falls outside a cut that keeps the first `length` characters. */
  const cutAt = (length: number) => `${'a'.repeat(length - TOKEN.length + 1)}${TOKEN}`;

  it("masks a stored secret at the cut of a Result's cell and of the line for a finished task", () => {
    rememberSecret(TOKEN);
    const table = JSON.stringify({ connection: 'orders', columns: ['note'], rows: [[cutAt(200)]] });
    const notice = `<task-notification> <task-id>b1</task-id> <summary>${cutAt(139)}</summary> </task-notification>`;
    const parts = toMessages(
      [
        {
          type: 'assistant',
          uuid: 'a1',
          message: { content: [{ type: 'text', text: `\`\`\`ops-result\n${table}\n\`\`\`` }] },
        },
        { type: 'user', uuid: 'u1', message: { content: notice } },
      ].map((entry) => ({ ...entry, parent_tool_use_id: null, timestamp: '2026-12-01T10:00:00.000Z' })),
    ).flatMap((message) => message.parts);
    expect(parts.map((part) => part.kind)).toEqual(['result', 'step']);
    for (const text of parts.map((part) => JSON.stringify(part))) {
      expect(text).toContain('aaaa');
      expect(leaks(text)).toBe(false);
    }
  });

  it("masks a stored secret at the cut of a run's error, a call's input, an install's error and a CLI's output", async () => {
    rememberSecret(TOKEN);
    const error = { message: cutAt(500), code: null };
    const failure = failureOf({ outcome: RunOutcome.Failed, error, step: null });
    const card = classifyFailure({ outcome: RunOutcome.Failed, lastError: cutAt(500), steps: [] });
    const packages = new NpmPackages(await tempDir(), { npm: () => Promise.reject(new Error(cutAt(300))) });
    const install = await new LocalServerInstaller(packages)
      .install({ runner: 'npx', package: 'example-server' }, () => {})
      .catch((reason: Error) => reason.message);
    const folder = await tempDir();
    await writeProgram(
      path.join(folder, 'pup'),
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(cutAt(100_000))})`,
    );
    vi.stubEnv('PATH', `${folder}${path.delimiter}${process.env.PATH}`);
    const cli = await runCli('pup', ['logs'], folder);
    for (const text of [
      failure?.message,
      card?.raw,
      callSummary('github', 'create_issue', { title: cutAt(120) }),
      install,
      cli.text,
    ]) {
      expect(text).toContain('aaaa');
      expect(leaks(String(text))).toBe(false);
    }
  });

  it('keeps no half of a stored secret in a run step, a subagent or the Action Log', async () => {
    rememberSecret(TOKEN);
    const daemon = await startAgentDaemon({ modules: [BrowserModule.forRoot({ chromePath: process.execPath })] });
    running.push(daemon);
    const command = cutAt(298);
    daemon.sdk.script(
      { task: { id: 'g1', description: cutAt(200) } },
      { tool: 'Bash', input: { command }, fails: cutAt(500) },
      { taskEnds: { id: 'g1', status: 'completed' } },
      { tool: BROWSER_EVALUATE_TOOL, input: { script: cutAt(500) } },
    );
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, id, 'go');
    const { db } = daemon.app.get<Store>(STORE);
    const [step] = await until(
      () => db.select().from(runSteps).all(),
      (rows) => typeof rows[0]?.error === 'string',
      'the step to be kept',
    );
    const [agent] = db.select().from(runAgents).all();
    const logged = db.select().from(actionLog).all();
    for (const text of [
      step?.summary,
      step?.error,
      agent?.description,
      logged.find((row) => row.errorMessage !== null)?.errorMessage,
      logged.find((row) => row.command.startsWith('browser_evaluate'))?.command,
    ]) {
      expect(text).toContain('aaaa');
      expect(leaks(String(text))).toBe(false);
    }
  });

  it('masks a stored secret at the cut of a title, a failed read, an Alert in a list and a report', () => {
    rememberSecret(TOKEN);
    const row = { samples: '[]', logLine: cutAt(LIST_LOG_LINE_MAX) } as unknown as Parameters<
      typeof toAlertListItem
    >[0];
    const route = { method: 'GET', path: '/orders' } as Parameters<typeof toAlertListItem>[1];
    const service = {} as Parameters<typeof toAlertListItem>[2];
    const extra = {} as Parameters<typeof toAlertListItem>[3];
    for (const text of [
      sessionTitle(cutAt(MAX_TITLE)),
      shortTitle(cutAt(MAX_TITLE)),
      titleOf(cutAt(79)),
      usageFailure(new Error(cutAt(200))).message,
      toAlertListItem(row, route, service, extra).log_line,
      scrubFeedbackText(`${'a '.repeat(FEEDBACK_TEXT_MAX / 2 - 8)}${TOKEN}`),
    ]) {
      expect(text).toMatch(/a|A/);
      expect(leaks(String(text))).toBe(false);
    }
  });

  it('masks a stored secret at the cut of a message search, and finds no message by one', async () => {
    rememberSecret(TOKEN);
    const daemon = await startAgentDaemon();
    running.push(daemon);
    // The snippet keeps 160 characters, from the start of the message here.
    daemon.sdk.script({ text: `Rotate it. ${cutAt(149)} done` });
    const id = daemon.createSession();
    await converse(daemon, id, 'go');
    const search = async (q: string) =>
      (await api(daemon).get(`/message-search?q=${encodeURIComponent(q)}`)).body.data.matches as { snippet: string }[];
    const [match] = await search('rotate it');
    expect(match?.snippet).toContain('Rotate it. aaaa');
    expect(leaks(String(match?.snippet))).toBe(false);
    expect(await search(TOKEN.slice(0, 12))).toEqual([]);
  });

  it("masks a stored secret at the cut of what an agent's server printed before it ended", async () => {
    rememberSecret(TOKEN);
    const line = `${TOKEN}${'b'.repeat(4000 - TOKEN.length + 1)}`;
    const program = `process.stderr.write(${JSON.stringify(line)})`;
    const ended = await StdioRpc.spawn(process.execPath, ['-e', program], {}, 'the server', false).exited;
    expect(ended.length).toBeGreaterThan(1000);
    expect(leaks(ended)).toBe(false);
  });
});
