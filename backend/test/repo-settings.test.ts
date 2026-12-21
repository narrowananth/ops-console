import { AccessMode, Effort, GitHost, SessionKind } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { ReposModule } from '../src/repos/repos.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon({ modules: [ReposModule.forRoot()] });
  running.push(daemon);
  const store = daemon.app.get<Store>(STORE);
  const repo = (name: string) => {
    const id = crypto.randomUUID();
    store.write((tx) => {
      tx.insert(repos)
        .values({ id, name, path: `/tmp/${name}-${id}`, host: GitHost.Local, remoteSlug: null, defaultBranch: 'main' })
        .run();
    });
    return id;
  };
  return { daemon, http: api(daemon), shop: repo('shop'), billing: repo('billing') };
}

const overrides = async (http: ReturnType<typeof api>) =>
  (await http.get('/settings/repo-overrides')).body.data as { repo_id: string; setting_id: string; value: unknown }[];

describe('Repo overrides', () => {
  it("starts a Session in a Repo with the Repo's own effort and access mode, and others with the daemon's", async () => {
    const { daemon, http, shop, billing } = await start();
    await http.put(`/repos/${shop}/settings/session_defaults.effort`, { value: Effort.Low });
    await http.put(`/repos/${shop}/settings/session_defaults.access_mode`, { value: AccessMode.Supervised });

    const inShop = daemon.createSession({ kind: SessionKind.Repo, repoId: shop, branch: 'main' });
    const inBilling = daemon.createSession({ kind: SessionKind.Repo, repoId: billing, branch: 'main' });
    const shopSession = (await http.get(`/sessions/${inShop}`)).body.data;
    const billingSession = (await http.get(`/sessions/${inBilling}`)).body.data;
    expect(shopSession).toMatchObject({ effort: Effort.Low, access_mode: AccessMode.Supervised });
    expect(billingSession).toMatchObject({ effort: Effort.High, access_mode: AccessMode.Full });
  });

  it('lists every override, refuses a bad value, an unknown setting and an unknown Repo', async () => {
    const { http, shop } = await start();
    const set = await http.put(`/repos/${shop}/settings/continue_after_restart`, { value: false });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ repo_id: shop, setting_id: 'continue_after_restart', value: false });
    expect(await overrides(http)).toEqual([expect.objectContaining({ repo_id: shop, value: false })]);

    const bad = await http.put(`/repos/${shop}/settings/session_defaults.effort`, { value: 'loud' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('validation_failed');
    expect((await http.put(`/repos/${shop}/settings/agent_accounts`, { value: 1 })).status).toBe(404);
    expect((await http.put('/repos/nope/settings/continue_after_restart', { value: true })).status).toBe(404);
    expect((await http.put(`/repos/${shop}/settings/text_generation.generator_id`, { value: 'gone' })).status).toBe(
      400,
    );
  });

  it('resets one override, every override of a Repo, and one setting across Repos', async () => {
    const { http, shop, billing } = await start();
    for (const repo of [shop, billing]) {
      await http.put(`/repos/${repo}/settings/session_lifecycle.auto_settle_on_merge`, { value: false });
      await http.put(`/repos/${repo}/settings/continue_after_restart`, { value: false });
    }
    expect((await http.delete(`/repos/${shop}/settings/continue_after_restart`)).status).toBe(204);
    expect((await overrides(http)).filter((one) => one.repo_id === shop).map((one) => one.setting_id)).toEqual([
      'session_lifecycle.auto_settle_on_merge',
    ]);

    expect((await http.delete('/settings/repo-overrides/session_lifecycle.auto_settle_on_merge')).status).toBe(204);
    expect((await overrides(http)).map((one) => [one.repo_id, one.setting_id])).toEqual([
      [billing, 'continue_after_restart'],
    ]);

    expect((await http.delete(`/repos/${billing}/settings`)).status).toBe(204);
    expect(await overrides(http)).toEqual([]);
  });

  it("keeps a Repo's Worktree cleanup and text generation choices in the same store", async () => {
    const { http, shop } = await start();
    await http.patch(`/repos/${shop}`, { worktree_cleanup: { mode: 'off' } });
    await http.put(`/text-generation/repos/${shop}`, { style: 'conventional_commits' });
    expect((await overrides(http)).map((one) => [one.setting_id, one.value])).toEqual(
      expect.arrayContaining([
        ['worktree_cleanup', { mode: 'off' }],
        ['text_generation.style', 'conventional_commits'],
      ]),
    );
    await http.delete(`/repos/${shop}/settings/worktree_cleanup`);
    const listed = (await http.get('/repos')).body.data as { id: string; worktree_cleanup: unknown }[];
    expect(listed.find((one) => one.id === shop)?.worktree_cleanup).toBeNull();
    expect((await http.get(`/text-generation/repos/${shop}`)).body.data.style).toBe('conventional_commits');
  });

  it('answers the defaults the inheritance chain ends in', async () => {
    const { http } = await start();
    await http.patch('/settings', { continue_after_restart: false });
    const defaults = (await http.get('/settings/defaults')).body.data;
    expect(defaults).toMatchObject({ continue_after_restart: true, session_defaults: { effort: Effort.High } });
  });
});
