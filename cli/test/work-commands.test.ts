import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { TRIAGE_PROMPT, TRIAGE_TITLE } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { chromeInstallCommand, findChrome } from '../src/browser';
import { issueLink } from '../src/feedback';
import { findRepo } from '../src/work';
import { cli } from './admin-daemon';
import { tempDir } from './helpers';

type Call = { method: string; url: string; body: unknown };

const REPO_PATH = '/work/shop';

const repoRow = (over: Record<string, unknown> = {}) => ({
  id: 'repo_shop',
  name: 'shop',
  path: REPO_PATH,
  branch: 'main',
  default_branch: 'main',
  session_count: 2,
  hidden_at: null,
  ...over,
});

const sessionRow = (over: Record<string, unknown> = {}) => ({
  id: 'ses_one',
  kind: 'repo',
  title: 'Fix the checkout',
  model: 'claude-sonnet-4-5',
  effort: 'medium',
  access_mode: 'supervised',
  repo_id: 'repo_shop',
  branch: 'fix-checkout',
  state: 'idle',
  unread: true,
  archived_at: null,
  settled_at: null,
  last_active_at: '2026-12-22T10:00:00.000Z',
  last_error: null,
  queued_messages: [],
  ...over,
});

const message = (id: string, role: 'user' | 'agent', text: string, status = 'done') => ({
  id,
  role,
  status,
  parts: [{ kind: 'text', text }],
  created_at: '2026-12-22T10:00:00.000Z',
});

/**
 * A daemon with the Session, Repo, usage and Remote access routes as the spec gives them, recording each call. A message
 * sent starts a turn that ends on the second read after it: working, then `finish` (done, failed or waiting).
 */
async function fakeDaemon(options: { finish?: 'idle' | 'failed' | 'waiting_approval'; working?: boolean } = {}) {
  const calls: Call[] = [];
  const sessions = new Map<string, ReturnType<typeof sessionRow>>([
    ['ses_one', sessionRow({ state: options.working ? 'working' : 'idle' })],
    ['ses_two', sessionRow({ id: 'ses_two', title: 'Docs', repo_id: null, branch: null, unread: false })],
  ]);
  const messages = new Map<string, ReturnType<typeof message>[]>([['ses_one', [message('m1', 'user', 'hello')]]]);
  let reads = 0;
  let machineName: string | null = null;
  const remoteView = () => ({
    mode: 'off',
    port: 4546,
    addresses: [],
    error: null,
    active_devices: 0,
    pending_devices: 0,
    require_approval: false,
    machine: machineName ?? 'devbox',
    machine_name: machineName,
    device: null,
    tailnet: null,
  });
  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const body: unknown = raw === '' ? undefined : JSON.parse(raw);
      const url = request.url ?? '';
      calls.push({ method: request.method ?? '', url, body });
      const send = (status: number, value?: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(value === undefined ? undefined : JSON.stringify(value));
      };
      if (request.headers.authorization !== 'Bearer t0ken')
        return send(401, { error: { code: 'unauthorized', message: 'no' } });
      const key = `${request.method} ${url.split('?')[0]}`;
      const query = new URLSearchParams(url.split('?')[1] ?? '');
      if (key === 'GET /api/health') return send(200, { data: { status: 'ok', version: '9.9.9', started_at: '' } });
      if (key === 'GET /api/remote-access') return send(200, { data: remoteView() });
      if (key === 'PATCH /api/remote-access') {
        machineName = (body as { machine_name: string | null }).machine_name;
        return send(200, { data: remoteView() });
      }
      if (key === 'GET /api/repos')
        return send(200, { data: [repoRow(), repoRow({ id: 'repo_api', name: 'api', path: '/work/api' })] });
      if (key === 'POST /api/repos')
        return send(201, { data: repoRow({ id: 'repo_new', name: 'new', path: (body as { path: string }).path }) });
      if (key === 'PATCH /api/repos/repo_shop') return send(200, { data: repoRow(body as Record<string, unknown>) });
      if (key === 'DELETE /api/repos/repo_shop') return send(204);
      if (key === 'GET /api/sessions') {
        const archived = query.get('archived') === 'true';
        return send(200, {
          data: archived
            ? [sessionRow({ id: 'ses_old', archived_at: '2026-12-01T00:00:00.000Z' })]
            : [...sessions.values()],
          meta: { next_cursor: null },
        });
      }
      if (key === 'POST /api/sessions') {
        const input = body as { kind?: string; title?: string; repo_id?: string; branch?: string };
        const made = sessionRow({
          id: 'ses_new',
          kind: input.kind ?? 'repo',
          title: input.title ?? 'New Session',
          repo_id: input.repo_id ?? null,
          branch: input.branch ?? null,
          unread: false,
        });
        sessions.set('ses_new', made);
        messages.set('ses_new', []);
        return send(201, { data: made });
      }
      const one = /^(GET|PATCH|POST) \/api\/sessions\/([^/]+)(?:\/(.+))?$/.exec(key);
      if (one) {
        const [, method, id = '', rest] = one;
        const found = sessions.get(id);
        if (!found) return send(404, { error: { code: 'not_found', message: `no Session ${id}` } });
        if (method === 'GET' && rest === undefined) {
          if (found.state === 'working' && ++reads >= 2) {
            found.state = options.finish ?? 'idle';
            const list = messages.get(id) ?? [];
            const queued = found.queued_messages.shift();
            if (queued) list.push(message('m_q', 'user', 'queued one'));
            list.push(
              message(
                `r${list.length}`,
                'agent',
                'All done: the checkout works.',
                options.finish === 'failed' ? 'failed' : 'done',
              ),
            );
          }
          return send(200, { data: found });
        }
        if (method === 'GET' && rest === 'messages')
          return send(200, { data: messages.get(id) ?? [], meta: { next_cursor: null } });
        if (method === 'PATCH' && rest === undefined) {
          const patch = body as Record<string, unknown>;
          Object.assign(found, patch);
          return send(200, { data: found });
        }
        if (method === 'POST' && rest === 'messages') {
          messages.get(id)?.push(message('m_sent', 'user', (body as { text: string }).text));
          found.state = 'working';
          reads = 0;
          return send(202, { data: { message_id: 'm_sent' } });
        }
        if (method === 'POST' && rest === 'queue') {
          found.queued_messages.push({ id: 'q1' } as never);
          reads = 0;
          return send(200, { data: { steered: false, queued: true, id: 'q1', note: null } });
        }
        if (method === 'POST' && rest === 'unread' && id === 'ses_two')
          return send(409, { error: { code: 'invalid_state', message: 'It has no finished turn to read' } });
        if (method === 'POST' && ['archive', 'unarchive', 'read', 'unread'].includes(rest ?? ''))
          return send(200, { data: { ...found, unread: rest === 'unread' } });
      }
      if (key === 'GET /api/agent-accounts/usage')
        return send(200, {
          data: {
            range: query.get('range'),
            account_id: null,
            from: '',
            to: '',
            totals: { total_tokens: 1_234_567, cost_usd: 12.5, runs: 4, subagents: 0 },
            days: [{ date: '2026-12-21', cost_usd: 12.5, tokens: 1_234_567, runs: 4, by_account: [], by_work: [] }],
            accounts: [{ label: 'Work', cost_usd: 12.5, tokens: 1_234_567, runs: 4, removed: false, subagents: 0 }],
          },
        });
      if (key === 'GET /api/agent-accounts')
        return send(200, {
          data: [
            {
              id: 'acc_one',
              label: 'Work',
              agent: 'claude',
              email: 'me@example.com',
              five_hour_pct: 42,
              five_hour_resets_at: new Date(Date.now() + 90 * 60_000).toISOString(),
              weekly_pct: 10,
              weekly_resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
              usage_error: null,
            },
            {
              id: 'acc_two',
              label: 'Spare',
              agent: 'codex',
              email: null,
              five_hour_pct: null,
              five_hour_resets_at: null,
              weekly_pct: null,
              weekly_resets_at: null,
              usage_error: null,
            },
          ],
        });
      if (key === 'POST /api/processes/proc_1/open-url') return send(204);
      send(404, { error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('work-data-');
  await writeFile(
    path.join(dataDir, 'runtime.json'),
    JSON.stringify({
      pid: process.pid,
      port: (server.address() as AddressInfo).port,
      version: '1.0.0',
      started_at: '',
      token: 't0ken',
    }),
  );
  return { calls, dataDir, sessions, close: () => new Promise((resolve) => server.close(resolve)) };
}

const daemons: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
});
async function started(options?: Parameters<typeof fakeDaemon>[0]) {
  const daemon = await fakeDaemon(options);
  daemons.push(daemon);
  return daemon;
}

/** Not in a Session's terminal, whatever the test runs in. */
const OUTSIDE = { OPS_CONSOLE_PROCESS_ID: '' };

describe('ops-console session (cli-and-keys 1-7)', () => {
  it('lists Sessions newest first with the unread mark and Repo, narrows to a Repo, and lists archived ones', async () => {
    const daemon = await started();
    const list = await cli(daemon.dataDir, ['session', 'list']);
    expect(list.code).toBe(0);
    expect(list.stdout).toMatch(/^● {2}ses_one {2}idle +shop +fix-checkout +Fix the checkout$/m);
    expect(list.stdout).toMatch(/^ {3}ses_two {2}idle +- +- +Docs$/m);

    const narrowed = await cli(daemon.dataDir, ['session', 'list', '--repo', 'SHOP', '--limit', '5']);
    expect(narrowed.stdout).toContain('ses_one');
    expect(narrowed.stdout).not.toContain('ses_two');

    const archived = await cli(daemon.dataDir, ['session', 'list', '--archived', '--json']);
    expect(JSON.parse(archived.stdout)).toMatchObject([{ id: 'ses_old' }]);
    expect(daemon.calls.at(-1)?.url).toContain('archived=true');

    expect((await cli(daemon.dataDir, ['session', 'list', '--limit', 'lots'])).code).toBe(2);
    expect((await cli(daemon.dataDir, ['session', 'list', '--nope'])).code).toBe(2);
  });

  it('starts a Session on the Repo a path names, on its checked-out branch, and prints its id', async () => {
    const daemon = await started();
    const result = await cli(daemon.dataDir, ['session', 'start', `${REPO_PATH}/src`, '--title', 'Tidy']);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('ses_new');
    expect(daemon.calls.find((one) => one.method === 'POST' && one.url === '/api/sessions')?.body).toEqual({
      repo_id: 'repo_shop',
      branch: 'main',
    });
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { title: 'Tidy' } });
  });

  it('starts a Session with no Repo, sends stdin as its first message and waits for the reply', async () => {
    const daemon = await started();
    const result = await cli(
      daemon.dataDir,
      ['session', 'start', 'none', '--branch', 'x', '--new-branch', '-', '--wait'],
      'Summarise the logs\n',
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('All done: the checkout works.');
    expect(daemon.calls.find((one) => one.method === 'POST' && one.url === '/api/sessions')?.body).toEqual({
      kind: 'anonymous',
    });
    expect(
      daemon.calls.find((one) => one.url === '/api/sessions/ses_new/messages' && one.method === 'POST')?.body,
    ).toEqual({
      text: 'Summarise the logs',
    });
  });

  it('exits 1 when the turn failed and 3 when the agent waits on the operator', async () => {
    const failed = await started({ finish: 'failed' });
    const one = await cli(failed.dataDir, ['session', 'send', 'ses_one', 'go', '--wait']);
    expect(one.code).toBe(1);
    expect(one.stderr).toContain('The turn failed');

    const waiting = await started({ finish: 'waiting_approval' });
    const two = await cli(waiting.dataDir, ['session', 'send', 'ses_one', 'go', '--wait', '--json']);
    expect(two.code).toBe(3);
    expect(JSON.parse(two.stdout)).toMatchObject({ outcome: 'waiting', session: { id: 'ses_one' } });
  });

  it('queues a message for a Session that is working, without interrupting it', async () => {
    const daemon = await started({ working: true });
    const sent = await cli(daemon.dataDir, ['session', 'send', 'ses_one', 'next please']);
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain('Queued for ses_one');
    expect(daemon.calls.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/sessions/ses_one/queue',
      body: { text: 'next please' },
    });
    expect(daemon.calls.some((one) => one.url.endsWith('/stop'))).toBe(false);
  });

  it('shows a Session with its last messages, and configures it', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['session', 'show', 'ses_one', '--messages', '1']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('state    idle, unread');
    expect(shown.stdout).toContain('repo     shop');
    expect(shown.stdout).toContain('hello');

    const changed = await cli(daemon.dataDir, [
      'session',
      'configure',
      'ses_one',
      '--effort',
      'high',
      '--access',
      'auto',
    ]);
    expect(changed.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { effort: 'high', access_mode: 'auto' } });
    expect(changed.stdout).toContain('access auto');
    expect((await cli(daemon.dataDir, ['session', 'configure', 'ses_one', '--effort', 'huge'])).code).toBe(2);
    expect((await cli(daemon.dataDir, ['session', 'show', 'ses_nope'])).code).toBe(1);
  });

  it('archives, marks read and unread, and says why an action was refused', async () => {
    const daemon = await started();
    const archived = await cli(daemon.dataDir, ['session', 'archive', 'ses_one']);
    expect(archived.stdout).toContain('Archived “Fix the checkout”');
    expect((await cli(daemon.dataDir, ['session', 'unread', 'ses_one'])).stdout).toContain('Marked unread');
    const refused = await cli(daemon.dataDir, ['session', 'unread', 'ses_two']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('no finished turn');
    expect((await cli(daemon.dataDir, ['session', 'snooze', 'ses_one'])).code).toBe(2);
  });
});

describe('ops-console repo (cli-and-keys 8)', () => {
  it('lists Repos A to Z, imports, renames, hides and removes one', async () => {
    const daemon = await started();
    const list = await cli(daemon.dataDir, ['repo', 'list']);
    expect(list.stdout.split('\n')[0]).toContain('repo_api');
    expect(list.stdout).toMatch(/repo_shop {2}shop +main +\/work\/shop/);

    const added = await cli(daemon.dataDir, ['repo', 'add', '/work/new']);
    expect(added.stdout).toContain('Imported new (repo_new)');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'POST', body: { path: '/work/new' } });

    expect((await cli(daemon.dataDir, ['repo', 'rename', 'shop', 'store'])).stdout).toContain('Renamed to store');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { name: 'store' } });
    await cli(daemon.dataDir, ['repo', 'hide', 'repo_shop']);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { hidden: true } });

    const refused = await cli(daemon.dataDir, ['repo', 'remove', 'shop']);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('--keep-sessions or --delete-sessions');
    expect((await cli(daemon.dataDir, ['repo', 'remove', 'shop', '--keep-sessions'])).code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/repos/repo_shop?sessions=keep' });
  });

  it('finds the deepest Repo that holds a path', () => {
    const outer = repoRow({ id: 'outer', name: 'outer', path: '/work' });
    const inner = repoRow();
    expect(findRepo([outer, inner], '/work/shop/src', '/')?.id).toBe('repo_shop');
    expect(findRepo([outer, inner], '.', '/work/docs')?.id).toBe('outer');
    expect(findRepo([outer, inner], 'nowhere', '/tmp')).toBeNull();
  });
});

describe('ops-console usage (cli-and-keys 9)', () => {
  it('prints cost by default, tokens per day, and each account’s limits', async () => {
    const daemon = await started();
    const cost = await cli(daemon.dataDir, ['usage']);
    expect(cost.stdout).toContain('Cost, 7d: $12.50 over 4 runs');
    expect(cost.stdout).toContain('Work  $12.50');
    expect(daemon.calls.at(-1)?.url).toBe('/api/agent-accounts/usage?range=7d');

    const tokens = await cli(daemon.dataDir, ['usage', 'tokens', '--range', '30d']);
    expect(tokens.stdout).toContain('1,234,567');
    expect(daemon.calls.at(-1)?.url).toBe('/api/agent-accounts/usage?range=30d');

    const limits = await cli(daemon.dataDir, ['usage', 'limits']);
    expect(limits.stdout).toMatch(/me@example\.com {2}42% {2}1h (29|30)m {2}10% {2}(2d 23h|3d 0h)/);
    expect(limits.stdout).not.toContain('Spare');
    expect((await cli(daemon.dataDir, ['usage', '--range', 'year'])).code).toBe(2);
  });
});

describe('ops-console feedback (cli-and-keys 10)', () => {
  it('saves the report locally, prints a filled-in issue link, sends nothing, and lists saved reports', async () => {
    const daemon = await started();
    const saved = await cli(daemon.dataDir, [
      'feedback',
      '--kind',
      'bug',
      '--subject',
      'Diff pane blank',
      '--expected',
      'The diff',
      '--actual',
      'Nothing',
    ]);
    expect(saved.code).toBe(0);
    expect(saved.stdout).toContain('Nothing was sent');
    const link = saved.stdout.split('\n').find((line) => line.startsWith('https://github.com/'));
    expect(link).toContain('/issues/new?');
    expect(new URL(link ?? '').searchParams.get('title')).toBe('Bug: Diff pane blank');
    const files = await readdir(path.join(daemon.dataDir, 'feedback'));
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(path.join(daemon.dataDir, 'feedback', files[0] ?? ''), 'utf8'))).toMatchObject({
      kind: 'bug',
      actual: 'Nothing',
    });
    expect(daemon.calls).toHaveLength(0);

    expect((await cli(daemon.dataDir, ['feedback', 'list'])).stdout).toMatch(/bug +Diff pane blank/);
    expect(
      (await cli(daemon.dataDir, ['feedback', '--kind', 'rant', '--subject', 'a', '--expected', 'b', '--actual', 'c']))
        .code,
    ).toBe(2);
  });

  it('keeps a long report’s link within what browsers take', () => {
    const link = issueLink({
      kind: 'missing',
      subject: 'x',
      expected: 'y'.repeat(20_000),
      actual: 'z',
      workaround: null,
      version: '1.0.0',
      platform: 'linux x64',
      created_at: '',
    });
    expect(link.length).toBeLessThanOrEqual(8000);
    expect(new URL(link).searchParams.get('body')).toContain('cut short');
  });
});

describe('ops-console triage and environment (cli-and-keys 11, 12)', () => {
  it('starts a triage Session with the palette’s prompt and prints its link', async () => {
    const daemon = await started();
    const result = await cli(daemon.dataDir, ['triage', '--no-open']);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/\/sessions\?session=ses_new/);
    expect(daemon.calls.find((one) => one.url === '/api/sessions')?.body).toEqual({
      kind: 'anonymous',
      title: TRIAGE_TITLE,
    });
    expect(daemon.calls.at(-1)?.body).toEqual({ text: TRIAGE_PROMPT });
  });

  it('shows this console and names it on every device', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['environment']);
    expect(shown.stdout).toContain('name       devbox (host name)');
    expect(shown.stdout).toContain('version    9.9.9');
    expect(shown.stdout).toContain(`data       ${daemon.dataDir}`);

    const named = await cli(daemon.dataDir, ['environment', 'name', 'Build box']);
    expect(named.stdout).toContain('Named Build box on every device');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { machine_name: 'Build box' } });
    expect(JSON.parse((await cli(daemon.dataDir, ['environment', '--json'])).stdout)).toMatchObject({
      name: 'Build box',
      named: true,
    });

    await cli(daemon.dataDir, ['environment', 'name', '--reset']);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { machine_name: null } });
    expect((await cli(daemon.dataDir, ['environment', 'name'])).code).toBe(2);
  });

  it('says the daemon is down and exits 1', async () => {
    const dataDir = await tempDir('work-none-');
    const result = await cli(dataDir, ['session', 'list']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('not running');
  });
});

describe('ops-console browser setup and open (cli-and-keys 13, 14)', () => {
  it('names the Chrome it finds, and says where to get one when there is none', async () => {
    const dataDir = await tempDir('work-chrome-');
    const chrome = path.join(dataDir, 'chrome');
    await writeFile(chrome, '');
    const found = await cli(dataDir, ['browser', 'setup'], '', { OPS_CONSOLE_CHROME_PATH: chrome });
    expect(found.code).toBe(0);
    expect(found.stdout).toContain(chrome);
    const missing = await cli(dataDir, ['browser', 'setup'], '', {
      OPS_CONSOLE_CHROME_PATH: path.join(dataDir, 'none'),
    });
    expect(missing.code).toBe(1);
  });

  it('finds Chromium on the Linux PATH and picks the package manager’s install command', () => {
    const on = new Set(['/usr/bin/chromium']);
    expect(findChrome('linux', { PATH: '/usr/local/bin:/usr/bin' }, (file) => on.has(file))).toBe('/usr/bin/chromium');
    expect(findChrome('linux', { PATH: '/usr/bin' }, () => false)).toBeNull();
    expect(chromeInstallCommand((program) => program === 'dnf')).toEqual(['sudo', 'dnf', 'install', '-y', 'chromium']);
    expect(chromeInstallCommand(() => false)).toBeNull();
  });

  it('opens an address in the Session’s Browser panel from its terminal', async () => {
    const daemon = await started();
    const result = await cli(daemon.dataDir, ['browser', 'open', 'http://localhost:5173/'], '', {
      OPS_CONSOLE_PROCESS_ID: 'proc_1',
    });
    expect(result.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/processes/proc_1/open-url',
      body: { url: 'http://localhost:5173/' },
    });
    expect((await cli(daemon.dataDir, ['browser', 'open'], '', OUTSIDE)).code).toBe(2);
  });
});
