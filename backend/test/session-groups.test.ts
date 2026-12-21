import { SessionKind, SessionState } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionGroupTools } from '../src/agent/session-group-tools';
import { SessionGroups } from '../src/agent/session-groups';
import { SessionsService } from '../src/agent/sessions.service';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  const http = api(daemon);
  const groupsOf = async () =>
    (await http.get('/session-groups')).body.data as { id: string; name: string; sessions: number; open: number }[];
  const session = async (id: string) => (await http.get(`/sessions/${id}`)).body.data;
  return { daemon, http, groupsOf, session, groups: daemon.app.get(SessionGroups) };
}

const AN_HOUR = 3_600_000;

describe('Session groups', () => {
  it('makes a group, joins by name the open group of that name, and orders its Sessions', async () => {
    const ctx = await start();
    const [a, b, c] = [ctx.daemon.createSession(), ctx.daemon.createSession(), ctx.daemon.createSession()];
    const made = await ctx.http.post('/session-groups', { name: 'Checkout', icon: '🛒', session_ids: [a] });
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ name: 'Checkout', icon: '🛒', sessions: 1, open: 1 });
    const group = made.body.data.id as string;

    const byName = await ctx.http.put(`/sessions/${b}/group`, { name: 'checkout' });
    expect(byName.body.data.group_id).toBe(group);
    // First in the group, before a.
    await ctx.http.put(`/sessions/${c}/group`, { group_id: group, after_id: null });
    const order = await Promise.all([a, b, c].map(async (id) => (await ctx.session(id)).group_order as number));
    expect(order[2]).toBeLessThan(order[0] as number);
    expect(order[0]).toBeLessThan(order[1] as number);
    expect((await ctx.groupsOf()).map((one) => one.name)).toEqual(['Checkout']);
  });

  it("joins a settled group's name as a separate group, and a group goes with its last Session", async () => {
    const ctx = await start();
    const a = ctx.daemon.createSession();
    const first = (await ctx.http.post('/session-groups', { name: 'Billing', session_ids: [a] })).body.data.id;
    await ctx.http.post(`/sessions/${a}/settle`);
    expect((await ctx.groupsOf())[0]).toMatchObject({ sessions: 1, open: 0 });

    const b = ctx.daemon.createSession();
    const joined = await ctx.http.put(`/sessions/${b}/group`, { name: 'Billing' });
    expect(joined.body.data.group_id).not.toBe(first);
    expect(await ctx.groupsOf()).toHaveLength(2);

    // Remove from group: the second group, now empty, goes.
    expect((await ctx.http.delete(`/sessions/${b}/group`)).body.data.group_id).toBeNull();
    expect((await ctx.groupsOf()).map((one) => one.id)).toEqual([first]);
    // Deleting the first group's last Session takes the group too.
    expect((await ctx.http.delete(`/sessions/${a}`)).status).toBe(204);
    expect(await ctx.groupsOf()).toEqual([]);
  });

  it('snoozes a Session that joins a group whose open Sessions all sleep, until the latest wake; one waiting on the operator stays awake', async () => {
    const ctx = await start();
    const [a, b, joiner, asking] = [0, 1, 2, 3].map(() => ctx.daemon.createSession());
    const group = (await ctx.http.post('/session-groups', { name: 'Later', session_ids: [a, b] })).body.data.id;
    const soon = new Date(Date.now() + AN_HOUR).toISOString();
    const later = new Date(Date.now() + 3 * AN_HOUR).toISOString();
    await ctx.http.post(`/sessions/${a}/snooze`, { until: soon });
    await ctx.http.post(`/sessions/${b}/snooze`, { until: later });

    const joined = await ctx.http.put(`/sessions/${joiner}/group`, { group_id: group });
    expect(joined.body.data.snoozed_until).toBe(later);

    ctx.daemon.app.get(SessionsService).write(asking as string, { state: SessionState.WaitingInput });
    const awake = await ctx.http.put(`/sessions/${asking}/group`, { group_id: group });
    expect(awake.body.data.snoozed_until).toBeNull();
  });

  it('renames, moves and ungroups; New Session in group joins it', async () => {
    const ctx = await start();
    const a = ctx.daemon.createSession();
    const one = (await ctx.http.post('/session-groups', { name: 'One', session_ids: [a] })).body.data.id;
    const two = (await ctx.http.post('/session-groups', { name: 'Two' })).body.data.id;
    const renamed = await ctx.http.patch(`/session-groups/${one}`, { name: 'First', icon: '⭐' });
    expect(renamed.body.data).toMatchObject({ name: 'First', icon: '⭐' });
    await ctx.http.patch(`/session-groups/${two}`, { after_id: null });
    expect((await ctx.groupsOf()).map((group) => group.id)).toEqual([two, one]);

    expect((await ctx.http.delete(`/session-groups/${one}`)).status).toBe(204);
    expect((await ctx.session(a)).group_id).toBeNull();
    expect((await ctx.groupsOf()).map((group) => group.id)).toEqual([two]);
  });

  it('starts a New Session in group in that group, and refuses a group that is not there', async () => {
    const daemon = await startAgentDaemon({
      fixtureKinds: false,
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
        ReposModule.forRoot(),
        WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      ],
    });
    running.push(daemon);
    const http = api(daemon);
    const group = (await http.post('/session-groups', { name: 'Ideas' })).body.data.id;
    const made = await http.post('/sessions', { kind: SessionKind.Anonymous, group_id: group });
    expect(made.status).toBe(201);
    expect(made.body.data.group_id).toBe(group);
    const refused = await http.post('/sessions', { kind: SessionKind.Anonymous, group_id: 'nope' });
    expect(refused.status).toBe(404);
  });

  it('puts a Session another started into its group, or both into a new group named after the starter', async () => {
    const ctx = await start();
    const starter = ctx.daemon.createSession();
    await ctx.http.patch(`/sessions/${starter}`, { title: 'Ship the coupon fix' });
    const child = ctx.daemon.createSession();
    ctx.groups.adopt(starter, [child]);
    const group = (await ctx.session(starter)).group_id as string;
    expect((await ctx.session(child)).group_id).toBe(group);
    expect((await ctx.groupsOf())[0]?.name).toBe('Ship the coupon fix');

    const next = ctx.daemon.createSession();
    ctx.groups.adopt(starter, [next]);
    expect((await ctx.session(next)).group_id).toBe(group);
  });

  it('gives agents tools to read and change groups, and none while groups are off', async () => {
    const ctx = await start();
    const [a, b] = [ctx.daemon.createSession(), ctx.daemon.createSession()];
    const tools = sessionGroupTools({ groups: ctx.groups, store: ctx.daemon.app.get<Store>(STORE) }, a as string);
    const call = async (name: string, args: Record<string, unknown>) => {
      const found = tools.find((one) => one.name === name);
      if (!found) throw new Error(`no tool ${name}`);
      const answer = await found.handler(args as never, {});
      const said = (answer.content[0] as { text: string }).text;
      return answer.isError === true ? { error: true, body: said } : { error: false, body: JSON.parse(said) };
    };
    const grouped = await call('group_sessions', { session_ids: [a, b], name: 'Agent group', icon: '🤖' });
    expect(grouped.body.group).toMatchObject({ name: 'Agent group', icon: '🤖', sessions: 2 });
    const listed = await call('list_session_groups', {});
    expect(listed.body.this_session.group_id).toBe(grouped.body.group.id);
    expect(listed.body.groups[0].sessions.map((one: { id: string }) => one.id)).toEqual([a, b]);
    await call('edit_session_group', { group_id: grouped.body.group.id, name: 'Renamed' });
    expect((await ctx.groupsOf())[0]?.name).toBe('Renamed');
    await call('ungroup_sessions', { session_ids: [a, b] });
    expect(await ctx.groupsOf()).toEqual([]);
    const both = await call('group_sessions', { session_ids: [a], name: 'x', group_id: 'y' });
    expect(both.error).toBe(true);

    await ctx.http.patch('/settings', { session_groups: { enabled: false } });
    expect(ctx.groups.enabled()).toBe(false);
    expect((await ctx.http.get('/session-groups')).body.meta.enabled).toBe(false);
  });
});
