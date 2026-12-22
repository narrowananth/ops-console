import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ErrorCode,
  IssueState,
  IssueTrackerKind,
  issueReferences,
  issueTrackerPlace,
  parseIssueRef,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { IssuesModule } from '../src/issues/issues.module';
import { issueBranch, issuePrompt } from '../src/issues/issues.service';
import { trackerTokenKey } from '../src/issues/tracker-sign-ins';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { withIssueLines } from '../src/workspace/pull-request-opening.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeIssueTrackers } from './fakes/issue-trackers';
import { FakeKeychain } from './fakes/keychain';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

const GITHUB = {
  kind: IssueTrackerKind.Github,
  account: 'github.com',
  scope: 'acme/orders-api',
  site: 'https://github.com',
};

/** A daemon whose trackers are fakes, and one Repo on GitHub (`acme/orders-api`) whose issues live there. */
async function start() {
  const trackers = new FakeIssueTrackers();
  const keychain = new FakeKeychain();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    keychain,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      IssuesModule.forRoot({ trackers }),
    ],
  });
  running.push(daemon);
  const dir = path.join(await tempDir('ops-console-issues-'), 'orders-api');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  const http = api(daemon);
  const repoId = (await http.post('/repos', { path: dir })).body.data.id as string;
  return { daemon, http, repoId, dir, trackers, keychain, github: trackers.of(GITHUB) };
}

describe('Issues', () => {
  it('lists a Repo’s issues with the page’s filters, a reference reading one issue', async () => {
    const ctx = await start();
    ctx.github.seed({ title: 'Totals are off', labels: ['bug'] });
    ctx.github.seed({ title: 'Write the docs', labels: ['docs'], assignees: ['operator'] });
    ctx.github.seed({ title: 'Old one', state: IssueState.Closed });

    const open = await ctx.http.get(`/repos/${ctx.repoId}/issues`);
    expect(open.status).toBe(200);
    expect(open.body.meta).toEqual({ next_cursor: null, tracker: 'github' });
    expect(open.body.data.map((one: { ref: string }) => one.ref)).toEqual(['#2', '#1']);

    const closed = await ctx.http.get(`/repos/${ctx.repoId}/issues?state=closed`);
    expect(closed.body.data.map((one: { title: string }) => one.title)).toEqual(['Old one']);
    const bugs = await ctx.http.get(`/repos/${ctx.repoId}/issues?label=bug`);
    expect(bugs.body.data.map((one: { key: string }) => one.key)).toEqual(['1']);
    const mine = await ctx.http.get(`/repos/${ctx.repoId}/issues?mine=true&q=docs`);
    expect(mine.body.data.map((one: { key: string }) => one.key)).toEqual(['2']);
    expect(ctx.github.searches.at(-1)).toMatchObject({ mine: true, text: 'docs', state: 'open' });

    const one = await ctx.http.get(`/repos/${ctx.repoId}/issues?q=%233`);
    expect(one.body.data.map((issue: { key: string }) => issue.key)).toEqual(['3']);
    const none = await ctx.http.get(`/repos/${ctx.repoId}/issues?q=%2399`);
    expect(none.body.data).toEqual([]);
  });

  it('pages through a long list with the tracker’s cursor', async () => {
    const ctx = await start();
    ctx.github.pageSize = 2;
    for (const n of [1, 2, 3]) ctx.github.seed({ title: `Issue ${n}` });
    const first = await ctx.http.get(`/repos/${ctx.repoId}/issues`);
    expect(first.body.data).toHaveLength(2);
    const next = first.body.meta.next_cursor as string;
    const second = await ctx.http.get(`/repos/${ctx.repoId}/issues?cursor=${next}`);
    expect(second.body.data.map((one: { key: string }) => one.key)).toEqual(['1']);
    expect(second.body.meta.next_cursor).toBeNull();
  });

  it('creates, edits, closes, reopens and comments, each write in the Action Log', async () => {
    const ctx = await start();
    const created = await ctx.http.post(`/repos/${ctx.repoId}/issues`, {
      title: 'Refunds double count',
      body: 'Seen on the March report.',
      labels: ['bug'],
      assignees: ['operator'],
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ key: '1', ref: '#1', labels: ['bug'], assignees: ['operator'] });

    const edited = await ctx.http.patch(`/repos/${ctx.repoId}/issues/1`, { title: 'Refunds count twice', labels: [] });
    expect(edited.body.data).toMatchObject({ title: 'Refunds count twice', labels: [] });
    const closed = await ctx.http.patch(`/repos/${ctx.repoId}/issues/1`, { state: 'closed' });
    expect(closed.body.data.state).toBe('closed');
    const reopened = await ctx.http.patch(`/repos/${ctx.repoId}/issues/1`, { state: 'open' });
    expect(reopened.body.data.state).toBe('open');
    expect((await ctx.http.patch(`/repos/${ctx.repoId}/issues/1`, {})).status).toBe(400);

    const comment = await ctx.http.post(`/repos/${ctx.repoId}/issues/1/comments`, { body: 'Fixed on main.' });
    expect(comment.status).toBe(201);
    const detail = await ctx.http.get(`/repos/${ctx.repoId}/issues/1`);
    expect(detail.body.data).toMatchObject({
      body: 'Seen on the March report.',
      comments: [{ author: 'operator', body: 'Fixed on main.' }],
      sessions: [],
    });

    const log = (await ctx.http.get('/action-log')).body.data as { command: string; target: string; outcome: string }[];
    const ours = log.filter((row) => row.target.startsWith('github:acme/orders-api'));
    expect(ours.map((row) => row.command).sort()).toEqual(
      ['comment', 'create issue "Refunds double count"', 'edit state', 'edit state', 'edit title, labels'].sort(),
    );
    expect(ours.every((row) => row.outcome === 'ok')).toBe(true);
  });

  it('logs a refused write as failed and answers with the tracker’s error', async () => {
    const ctx = await start();
    const missing = await ctx.http.post(`/repos/${ctx.repoId}/issues/9/comments`, { body: 'hello' });
    expect(missing.status).toBe(404);
    const log = (await ctx.http.get('/action-log')).body.data as { command: string; outcome: string }[];
    expect(log.find((row) => row.command === 'comment')?.outcome).toBe('failed');

    ctx.trackers.refuse.add('github.com');
    const refused = await ctx.http.get(`/repos/${ctx.repoId}/issues`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe(ErrorCode.TrackerNotSignedIn);
  });

  it('refuses a Repo with no tracker the page reads', async () => {
    const ctx = await start();
    await ctx.http.patch(`/repos/${ctx.repoId}`, { issue_tracker_url: 'https://tracker.example.com/board' });
    const res = await ctx.http.get(`/repos/${ctx.repoId}/issues`);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/Issue tracker/);
  });

  it('reads a Jira project from the Repo’s Issue tracker setting, and finds a key across Repos', async () => {
    const ctx = await start();
    await ctx.http.patch(`/repos/${ctx.repoId}`, {
      issue_tracker_url: 'https://acme.atlassian.net/jira/software/projects/OPS/boards/1',
    });
    const jira = ctx.trackers.of({
      kind: IssueTrackerKind.Jira,
      account: 'acme.atlassian.net',
      scope: 'OPS',
      site: 'https://acme.atlassian.net',
    });
    jira.seed({ title: 'Checkout times out' });
    const list = await ctx.http.get(`/repos/${ctx.repoId}/issues`);
    expect(list.body.meta.tracker).toBe('jira');
    expect(list.body.data.map((one: { ref: string }) => one.ref)).toEqual(['OPS-1']);

    const found = await ctx.http.get('/issues/lookup?ref=ops-1');
    expect(found.body.data).toMatchObject({ repo_id: ctx.repoId, issue: { key: 'OPS-1' } });
    expect((await ctx.http.get('/issues/lookup?ref=OPS-9')).status).toBe(404);
    expect((await ctx.http.get('/issues/lookup?ref=12')).status).toBe(400);
  });

  it('starts a Session on a new branch for an issue, linked both ways', async () => {
    const ctx = await start();
    ctx.github.seed({ title: 'Fix the total on refunds' }, 'It counts them twice.');
    const started = await ctx.http.post(`/repos/${ctx.repoId}/issues/1/sessions`, { prompt: '' });
    expect(started.status).toBe(201);
    const session = started.body.data as { id: string; title: string; branch: string };
    expect(session.title).toBe('#1 Fix the total on refunds');
    expect(session.branch).toBe('issue-1-fix-the-total-on-refunds');
    expect(git(ctx.dir, 'branch', '--list', session.branch)).toContain(session.branch);

    const links = await ctx.http.get(`/sessions/${session.id}/issues`);
    expect(links.body.data).toEqual([
      expect.objectContaining({ repo_id: ctx.repoId, key: '1', ref: '#1', tracker: 'github' }),
    ]);
    const detail = await ctx.http.get(`/repos/${ctx.repoId}/issues/1`);
    expect(detail.body.data.sessions).toEqual([expect.objectContaining({ id: session.id, branch: session.branch })]);

    // A title edited on the page follows into the link.
    await ctx.http.patch(`/repos/${ctx.repoId}/issues/1`, { title: 'Refunds total' });
    expect((await ctx.http.get(`/sessions/${session.id}/issues`)).body.data[0].title).toBe('Refunds total');
  });

  it('links and unlinks an issue on a Session, refusing a key the tracker lacks', async () => {
    const ctx = await start();
    ctx.github.seed({ title: 'First' });
    const sessionId = ctx.daemon.createSession({ repoId: ctx.repoId, branch: 'main' });
    expect((await ctx.http.post(`/sessions/${sessionId}/issues`, { repo_id: ctx.repoId, key: '#7' })).status).toBe(404);
    const linked = await ctx.http.post(`/sessions/${sessionId}/issues`, { repo_id: ctx.repoId, key: '#1' });
    expect(linked.status).toBe(201);
    expect(linked.body.data.map((one: { key: string }) => one.key)).toEqual(['1']);
    expect((await ctx.http.delete(`/sessions/${sessionId}/issues/${ctx.repoId}/1`)).status).toBe(204);
    expect((await ctx.http.get(`/sessions/${sessionId}/issues`)).body.data).toEqual([]);
  });

  it('keeps a tracker token in the Keychain and never sends it back', async () => {
    const ctx = await start();
    const saved = await ctx.http.put('/issue-tracker-accounts', {
      kind: 'jira',
      account: 'Acme.atlassian.net',
      token: 'jira-token-123456',
      email: 'operator@example.com',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      kind: 'jira',
      account: 'acme.atlassian.net',
      email: 'operator@example.com',
    });
    expect(JSON.stringify(saved.body)).not.toContain('jira-token-123456');
    expect(ctx.keychain.values.get(trackerTokenKey(IssueTrackerKind.Jira, 'acme.atlassian.net'))).toBe(
      'jira-token-123456',
    );
    const listed = await ctx.http.get('/issue-tracker-accounts');
    expect(JSON.stringify(listed.body)).not.toContain('jira-token-123456');
    expect(listed.body.data).toHaveLength(1);
    // GitHub signs in through gh: the console keeps no token for it.
    expect(
      (await ctx.http.put('/issue-tracker-accounts', { kind: 'github', account: 'x', token: '12345678' })).status,
    ).toBe(400);

    expect((await ctx.http.delete('/issue-tracker-accounts/jira/acme.atlassian.net')).status).toBe(204);
    expect(ctx.keychain.values.size).toBe(0);
    expect((await ctx.http.delete('/issue-tracker-accounts/jira/acme.atlassian.net')).status).toBe(404);
  });

  it('reads the Repo’s issue templates: Markdown, a GitHub form and GitLab’s plain text', async () => {
    const ctx = await start();
    await mkdir(path.join(ctx.dir, '.github/ISSUE_TEMPLATE'), { recursive: true });
    await mkdir(path.join(ctx.dir, '.gitlab/issue_templates'), { recursive: true });
    await writeFile(
      path.join(ctx.dir, '.github/ISSUE_TEMPLATE/bug.md'),
      '---\nname: Bug report\nabout: Something broke\ntitle: "[bug] "\nlabels: bug, triage\n---\n\n## What happened\n',
    );
    await writeFile(
      path.join(ctx.dir, '.github/ISSUE_TEMPLATE/feature.yml'),
      'name: Feature\ndescription: Ask for something\nlabels: [enhancement]\nbody:\n  - type: markdown\n    attributes:\n      value: Thanks\n  - type: textarea\n    attributes:\n      label: What do you want\n      placeholder: Tell us\n',
    );
    await writeFile(path.join(ctx.dir, '.github/ISSUE_TEMPLATE/config.yml'), 'blank_issues_enabled: false\n');
    await writeFile(path.join(ctx.dir, '.gitlab/issue_templates/Incident.md'), 'Started at:\n');
    const res = await ctx.http.get(`/repos/${ctx.repoId}/issue-templates`);
    expect(res.body.data).toEqual([
      {
        file: '.github/ISSUE_TEMPLATE/bug.md',
        name: 'Bug report',
        about: 'Something broke',
        title: '[bug] ',
        body: '## What happened',
        labels: ['bug', 'triage'],
        assignees: [],
      },
      {
        file: '.github/ISSUE_TEMPLATE/feature.yml',
        name: 'Feature',
        about: 'Ask for something',
        title: '',
        body: '### What do you want\n\nTell us',
        labels: ['enhancement'],
        assignees: [],
      },
      {
        file: '.gitlab/issue_templates/Incident.md',
        name: 'Incident',
        about: null,
        title: '',
        body: 'Started at:',
        labels: [],
        assignees: [],
      },
    ]);
  });

  it('lists the tracker’s labels sorted', async () => {
    const ctx = await start();
    expect((await ctx.http.get(`/repos/${ctx.repoId}/issue-labels`)).body.data).toEqual(['bug', 'docs']);
  });
});

describe('Issue references', () => {
  it('reads a typed reference', () => {
    expect(parseIssueRef('#12')).toEqual({ key: '12', prefix: null, shortcut: false });
    expect(parseIssueRef('eng-7')).toEqual({ key: 'ENG-7', prefix: 'ENG', shortcut: false });
    expect(parseIssueRef('[sc-30]')).toEqual({ key: '30', prefix: null, shortcut: true });
    expect(parseIssueRef('totals off')).toBeNull();
  });

  it('finds the issues a pull request names on each tracker', () => {
    expect(issueReferences(IssueTrackerKind.Github, 'acme/a', 'Fix totals (#12)', 'fixes #3, acme/b#4')).toEqual([
      '12',
      '3',
    ]);
    expect(issueReferences(IssueTrackerKind.Jira, 'OPS', 'OPS-7 and ENG-2', 'ops-7-fix')).toEqual(['OPS-7']);
    expect(issueReferences(IssueTrackerKind.Linear, '', 'ENG-2 then OPS-7')).toEqual(['ENG-2', 'OPS-7']);
    expect(
      issueReferences(IssueTrackerKind.Shortcut, '', 'sc-30-fix', 'https://app.shortcut.com/acme/story/31'),
    ).toEqual(['30', '31']);
    expect(issueReferences(IssueTrackerKind.AzureBoards, 'p', 'Fixes AB#9')).toEqual(['9']);
  });

  it('reads where a tracker address keeps a Repo’s issues', () => {
    const place = (kind: IssueTrackerKind, url: string) => issueTrackerPlace({ kind, url, from: 'setting' });
    expect(place(IssueTrackerKind.Github, 'https://github.com/acme/orders/issues')).toMatchObject({
      account: 'github.com',
      scope: 'acme/orders',
    });
    expect(place(IssueTrackerKind.Gitlab, 'https://gitlab.com/acme/team/orders/-/issues')).toMatchObject({
      scope: 'acme/team/orders',
    });
    expect(place(IssueTrackerKind.AzureBoards, 'https://dev.azure.com/acme/Orders/_workitems')).toMatchObject({
      account: 'acme',
      scope: 'Orders',
      site: 'https://dev.azure.com/acme',
    });
    expect(place(IssueTrackerKind.Jira, 'https://acme.atlassian.net/browse/OPS-12')).toMatchObject({ scope: 'OPS' });
    expect(place(IssueTrackerKind.Linear, 'https://linear.app/acme/team/eng/active')).toMatchObject({
      account: 'acme',
      scope: 'ENG',
    });
    expect(place(IssueTrackerKind.Shortcut, 'https://app.shortcut.com/acme/stories')).toMatchObject({
      account: 'acme',
      scope: '',
    });
    expect(place(IssueTrackerKind.Github, 'https://github.com/acme')).toBeNull();
  });

  it('names a branch and a first message after the issue', () => {
    expect(issueBranch({ key: '12', title: 'Fix the total: refunds!' })).toBe('issue-12-fix-the-total-refunds');
    expect(issueBranch({ key: 'OPS-7', title: 'Crème brûlée' })).toBe('ops-7-creme-brulee');
    const issue = { ref: '#12', title: 'Fix it', url: 'https://github.com/acme/a/issues/12' };
    expect(issuePrompt(issue as never, '  Steps\n')).toBe(
      'Work on #12: Fix it\nhttps://github.com/acme/a/issues/12\n\nSteps',
    );
  });

  it('adds each closing line a draft lacks to its foot', () => {
    const draft = { title: 'Fix', description: 'Did it.\n\nCloses #1', base_branch: 'main' } as never;
    expect(withIssueLines(draft, ['Closes #1', 'Closes #2'])).toMatchObject({
      description: 'Did it.\n\nCloses #1\n\nCloses #2',
    });
    expect(withIssueLines(draft, ['Closes #1'])).toBe(draft);
  });
});
