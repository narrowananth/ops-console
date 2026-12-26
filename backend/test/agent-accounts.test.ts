import { existsSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Agent, Model, type WsEvent } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import {
  type AgentDaemon,
  api,
  converse,
  gate,
  listen,
  signIn,
  startAgentDaemon,
  startWithGeminiAccount,
  until,
} from './agent-fixtures';
import type { Step } from './fakes/agent-sdk';

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

type Account = { id: string; is_active: boolean; [key: string]: unknown };

async function accounts(daemon: AgentDaemon): Promise<{ data: Account[]; meta: Record<string, unknown> }> {
  return (await api(daemon).get('/agent-accounts')).body;
}

/** Adds an account and signs it in, as the operator would with the sign-in command. */
async function addSignedIn(daemon: AgentDaemon, label: string): Promise<{ id: string; configDir: string }> {
  const added = await api(daemon).post('/agent-accounts');
  const configDir = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
  await signIn(configDir, `${label}@example.com`, 'pro');
  await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
  return { id: added.body.data.account.id, configDir };
}

/** One run under the active account that reports this usage. */
async function reportUsage(daemon: AgentDaemon, fiveHour: number, weekly: number, weeklyResetsInHours = 48) {
  daemon.sdk.script({
    rateLimit: {
      status: 'allowed',
      five_hour: { pct: fiveHour, resetsInHours: 2 },
      seven_day: { pct: weekly, resetsInHours: weeklyResetsInHours },
    },
  });
  await converse(daemon, daemon.createSession(), 'usage');
}

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

/** Sets what Anthropic reports for each config dir, then reads it, as the 5-minute poll does. */
async function pollUsage(daemon: AgentDaemon, usage: [string, number, number][]) {
  for (const [configDir, fiveHour, weekly] of usage) {
    daemon.usage.set(configDir, {
      fiveHour: { pct: fiveHour, resetsAt: hoursFromNow(2) },
      weekly: { pct: weekly, resetsAt: hoursFromNow(48) },
    });
  }
  await daemon.app.get(AccountsService).pollUsage();
}

const switched = (events: WsEvent[]) =>
  events.flatMap((event) => (event.event === 'account.switched' ? [event.data] : []));

describe('agents', () => {
  it("names each account's agent, and lists models only of agents with a signed-in account", async () => {
    const fresh = await start({ signedIn: false });
    expect((await api(fresh).get('/agent-accounts/models')).body.data).toEqual([]);

    const daemon = await start();
    const list = await accounts(daemon);
    expect(list.data.map((one) => one.agent)).toEqual(['claude']);
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as { id: string; agent: string }[];
    expect(models.map((one) => one.id)).toEqual([
      Model.Opus,
      Model.Sonnet,
      Model.Opus55,
      Model.Sonnet55,
      Model.Haiku,
      Model.Fable,
    ]);
    expect(new Set(models.map((one) => one.agent))).toEqual(new Set(['claude']));
  });

  it('shows a Session with no agent before its first run, and what its agent supports', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const session = (await api(daemon).get(`/sessions/${id}`)).body.data;
    expect(session).toMatchObject({ agent: null, supports: { edit: true, warm: true } });
  });
});

describe('a fresh install', () => {
  it('has no Claude account and no active account', async () => {
    const daemon = await start({ signedIn: false });
    expect(await accounts(daemon)).toEqual({
      data: [],
      meta: {
        next_cursor: null,
        active_account_id: null,
        smart_pick: null,
        active_by_agent: {
          claude: null,
          codex: null,
          gemini: null,
          grok: null,
          deepseek: null,
          antigravity: null,
          cursor: null,
        },
        smart_pick_by_agent: {
          claude: null,
          codex: null,
          gemini: null,
          grok: null,
          deepseek: null,
          antigravity: null,
          cursor: null,
        },
        removed: [],
      },
    });
  });

  it('refuses a message until an account is signed in', async () => {
    const daemon = await start({ signedIn: false });
    const sent = await api(daemon).post(`/sessions/${daemon.createSession()}/messages`, { text: 'hello' });
    expect(sent.status).toBe(409);
    expect(sent.body.error).toEqual({
      code: 'no_account',
      message: 'No Claude Code account is signed in. Add one in Settings › Accounts to send messages in this Session.',
    });
  });

  it('makes the first account to sign in the active one, without a switch event', async () => {
    const daemon = await start({ signedIn: false });
    const { events, close } = await listen(daemon);
    const { id } = await addSignedIn(daemon, 'personal');
    expect((await accounts(daemon)).meta.active_account_id).toBe(id);
    expect(switched(events)).toEqual([]);
    close();
  });
});

describe('the first account', () => {
  it('is active, signed in and checked', async () => {
    const daemon = await start();
    const list = await accounts(daemon);
    expect(list.data).toEqual([
      expect.objectContaining({
        label: 'operator@example.com',
        position: 1,
        is_active: true,
        signed_in: true,
        email: 'operator@example.com',
        plan: 'max',
        five_hour_pct: null,
        weekly_pct: null,
        usage_seen_at: null,
      }),
    ]);
    expect(list.data[0]).not.toHaveProperty('config_dir');
    expect(list.meta).toEqual({
      next_cursor: null,
      active_account_id: list.data[0]?.id,
      smart_pick: null,
      active_by_agent: {
        claude: list.data[0]?.id,
        codex: null,
        gemini: null,
        grok: null,
        deepseek: null,
        antigravity: null,
        cursor: null,
      },
      smart_pick_by_agent: {
        claude: null,
        codex: null,
        gemini: null,
        grok: null,
        deepseek: null,
        antigravity: null,
        cursor: null,
      },
      removed: [],
    });
  });
});

describe('signing in an account', () => {
  const login = (mode: string) => {
    process.env.FAKE_LOGIN = mode;
    return () => {
      delete process.env.FAKE_LOGIN;
    };
  };

  it('runs the CLI sign-in, then checks the account', async () => {
    const restore = login('personal@example.com');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      const started = await api(daemon).post(`/agent-accounts/${id}/logins`);
      expect(started.status).toBe(200);
      const signedIn = await until(
        async () => (await accounts(daemon)).data.find((account) => account.id === id),
        (account) => account?.signed_in === true && account.signing_in === false,
        'the sign-in',
      );
      expect(signedIn).toMatchObject({ email: 'personal@example.com', plan: 'pro' });
    } finally {
      restore();
    }
  });

  it('reads signing_in while the browser sign-in waits, and cancel stops it and deletes the new account', async () => {
    const restore = login('hang');
    try {
      const daemon = await start();
      const { events, close } = await listen(daemon);
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      const started = await api(daemon).post(`/agent-accounts/${id}/logins`);
      expect(started.body.data).toMatchObject({ signing_in: true, signed_in: false });

      const cancelled = await api(daemon).delete(`/agent-accounts/${id}/logins`);
      expect(cancelled.status).toBe(204);
      expect((await accounts(daemon)).data.map((row) => row.id)).not.toContain(id);
      expect(existsSync(path.join(daemon.dataDir, 'accounts', id))).toBe(false);
      await until(() => events.some((event) => event.event === 'account.removed'), Boolean, 'account.removed');
      close();
    } finally {
      restore();
    }
  });

  it('starts the sign-in again on a re-login while one waits, and the trash icon deletes it', async () => {
    const restore = login('hang');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      await api(daemon).post(`/agent-accounts/${id}/logins`);
      const again = await api(daemon).post(`/agent-accounts/${id}/logins`);
      expect(again.body.data).toMatchObject({ signing_in: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await accounts(daemon)).data.find((row) => row.id === id)).toMatchObject({ signing_in: true });

      expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);
      expect((await accounts(daemon)).data.map((row) => row.id)).not.toContain(id);
    } finally {
      restore();
    }
  });

  it('deletes the new account when the sign-in fails, as when the operator declines it', async () => {
    const restore = login('fail');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      await api(daemon).post(`/agent-accounts/${id}/logins`);
      await until(
        async () => (await accounts(daemon)).data.some((row) => row.id === id),
        (present) => !present,
        'the failed sign-in',
      );
    } finally {
      restore();
    }
  });

  it('signs in by link: no browser tab, the link on the account, the pasted code signs it in', async () => {
    const restore = login('code:friend@example.com');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      const started = await api(daemon).post(`/agent-accounts/${id}/logins`).send({ via: 'link' });
      expect(started.status).toBe(200);
      expect(started.body.data).toMatchObject({ signing_in: true, sign_in_link: { expires_at: expect.any(String) } });
      const waiting = await until(
        async () => (await accounts(daemon)).data.find((row) => row.id === id),
        (row) => (row?.sign_in_link as { url: string | null } | null)?.url != null,
        'the sign-in link',
      );
      expect(waiting?.sign_in_link).toMatchObject({
        url: 'https://claude.example.com/oauth/authorize?code=true&state=fake-state',
      });
      const link = waiting?.sign_in_link as { expires_at: string };
      const minutes = (Date.parse(link.expires_at) - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(14);
      // `true` stands in for the browser, so no tab opens on this Mac.
      const browser = readFileSync(path.join(daemon.dataDir, 'accounts', id, 'fake-login-browser.txt'), 'utf8');
      expect(browser).toBe('true');

      const signedIn = await api(daemon)
        .post(`/agent-accounts/${id}/logins/code`)
        .send({ code: ' https://platform.example.com/oauth/code/callback?code=good&state=fake-state ' });
      expect(signedIn.status).toBe(200);
      expect(signedIn.body.data).toMatchObject({
        email: 'friend@example.com',
        signed_in: true,
        signing_in: false,
        sign_in_link: null,
      });
    } finally {
      restore();
    }
  });

  it('gives a new link when the CLI turns the code down, and keeps the new account', async () => {
    const restore = login('code:friend@example.com');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      await api(daemon).post(`/agent-accounts/${id}/logins`).send({ via: 'link' });
      const turnedDown = await api(daemon).post(`/agent-accounts/${id}/logins/code`).send({ code: 'typo#fake-state' });
      expect(turnedDown.status).toBe(422);
      expect(turnedDown.body.error.message).toBe(
        "That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. The old link no longer works: send the new one.",
      );
      expect((await accounts(daemon)).data.find((row) => row.id === id)).toMatchObject({
        signing_in: true,
        sign_in_link: { expires_at: expect.any(String) },
      });

      const signedIn = await api(daemon).post(`/agent-accounts/${id}/logins/code`).send({ code: 'good#fake-state' });
      expect(signedIn.body.data).toMatchObject({ email: 'friend@example.com', signed_in: true });
    } finally {
      restore();
    }
  });

  it('refuses a code when no sign-in by link waits, and a browser sign-in has no link', async () => {
    const restore = login('hang');
    try {
      const daemon = await start();
      const added = await api(daemon).post('/agent-accounts');
      const id = added.body.data.account.id;
      const code = () => api(daemon).post(`/agent-accounts/${id}/logins/code`).send({ code: 'good#fake-state' });
      expect((await code()).body.error.code).toBe('invalid_state');
      const started = await api(daemon).post(`/agent-accounts/${id}/logins`);
      expect(started.body.data).toMatchObject({ signing_in: true, sign_in_link: null });
      expect((await code()).status).toBe(409);
      expect((await api(daemon).post(`/agent-accounts/${id}/logins/code`).send({ code: ' ' })).status).toBe(400);
    } finally {
      restore();
    }
  });

  it('keeps an account that signed in before when its re-login fails or is cancelled', async () => {
    const restore = login('fail');
    try {
      const daemon = await start();
      const { id } = await addSignedIn(daemon, 'personal');
      await api(daemon).post(`/agent-accounts/${id}/logout`);
      await api(daemon).post(`/agent-accounts/${id}/logins`);
      const account = await until(
        async () => (await accounts(daemon)).data.find((row) => row.id === id),
        (row) => row?.signing_in === false,
        'the failed re-login',
      );
      expect(account).toMatchObject({ label: 'personal@example.com', signed_in: false });
    } finally {
      restore();
    }
  });
});

describe('signing out an account', () => {
  it('signs an added account out of its config dir and keeps the row', async () => {
    const daemon = await start();
    const { id, configDir } = await addSignedIn(daemon, 'personal');
    const out = await api(daemon).post(`/agent-accounts/${id}/logout`);
    expect(out.status).toBe(200);
    expect(out.body.data).toMatchObject({ signed_in: false, email: null });
    expect(existsSync(path.join(configDir, 'fake-auth.json'))).toBe(false);
  });

  it('moves the active account to another signed-in one', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const { id } = await addSignedIn(daemon, 'personal');
    await api(daemon).post(`/agent-accounts/${id}/activate`);
    await api(daemon).post(`/agent-accounts/${id}/logout`);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);
  });

  it('leaves no account active when the only signed-in one signs out', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/logout`);
    const after = await accounts(daemon);
    expect(after.meta.active_account_id).toBeNull();
    expect(after.data[0]).toMatchObject({ signed_in: false, is_active: false });
  });

  it('takes the next account that signs in as active once none is', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/logout`);
    const { id } = await addSignedIn(daemon, 'personal');
    expect((await accounts(daemon)).meta.active_account_id).toBe(id);
  });
});

describe('adding the same Claude account twice', () => {
  it('signs the second one out and deletes it, and leaves the first untouched', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const added = await api(daemon).post('/agent-accounts');
    const id = added.body.data.account.id;
    const configDir = path.join(daemon.dataDir, 'accounts', id);
    await signIn(configDir, 'Operator@Example.com');

    const checked = await api(daemon).post(`/agent-accounts/${id}/checks`);
    expect([checked.status, checked.body.error?.code]).toEqual([409, 'invalid_state']);
    const after = await accounts(daemon);
    expect(after.data.map((account) => account.id)).toEqual([primary?.id]);
    expect(after.data[0]).toMatchObject({ is_active: true, signed_in: true });
    expect(existsSync(configDir)).toBe(false);
  });

  it('signs an existing account out when its re-login lands on another account’s email', async () => {
    const daemon = await start();
    const second = await addSignedIn(daemon, 'second');
    await signIn(second.configDir, 'operator@example.com');
    const checked = await api(daemon).post(`/agent-accounts/${second.id}/checks`);
    expect(checked.status).toBe(409);
    expect((await accounts(daemon)).data.find((account) => account.id === second.id)).toMatchObject({
      signed_in: false,
      label: 'second@example.com',
    });
  });

  it('lets an account check again as itself', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    expect((await api(daemon).post(`/agent-accounts/${primary?.id}/checks`)).status).toBe(200);
  });
});

describe('adding and checking an account', () => {
  it('creates a config dir under the data directory, returns the sign-in command for it and labels the account with its email once signed in', async () => {
    const daemon = await start();
    const added = await api(daemon).post('/agent-accounts');
    expect(added.status).toBe(201);
    const configDir = path.join(daemon.dataDir, 'accounts', added.body.data.account.id);
    expect(added.body.data).toEqual({
      account: expect.objectContaining({ label: 'New account', position: 2, signed_in: false, is_active: false }),
      sign_in_command: `CLAUDE_CONFIG_DIR='${configDir}' claude auth login`,
    });
    expect(existsSync(configDir)).toBe(true);

    await signIn(configDir, 'personal@example.com', 'pro');
    const checked = await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
    expect(checked.body.data).toMatchObject({
      label: 'personal@example.com',
      signed_in: true,
      email: 'personal@example.com',
      plan: 'pro',
    });
  });

  it('reports a check of a signed-out account as not signed in', async () => {
    const daemon = await start();
    const added = await api(daemon).post('/agent-accounts');
    const checked = await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
    expect(checked.status).toBe(200);
    expect(checked.body.data).toMatchObject({ signed_in: false, email: null });
  });
});

describe('usage read from Anthropic', () => {
  it('shows an idle account its 5-hour and weekly usage, then updates it on the next poll', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = path.join(daemon.dataDir, 'accounts', String(primary?.id));
    daemon.usage.set(configDir, {
      fiveHour: { pct: 12, resetsAt: hoursFromNow(2) },
      weekly: { pct: 35, resetsAt: hoursFromNow(72) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data[0]).toMatchObject({
      five_hour_pct: 12,
      weekly_pct: 35,
      usage_seen_at: expect.any(String),
    });

    daemon.usage.set(configDir, {
      fiveHour: { pct: 40, resetsAt: hoursFromNow(2) },
      weekly: { pct: 36, resetsAt: hoursFromNow(72) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 40, weekly_pct: 36 });
  });

  it('clears a stored 100% when a read finds the window not started, as after a reset on claude.ai', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = path.join(daemon.dataDir, 'accounts', String(primary?.id));
    daemon.usage.set(configDir, {
      fiveHour: { pct: 100, resetsAt: hoursFromNow(2) },
      weekly: { pct: 60, resetsAt: hoursFromNow(72) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 100 });

    daemon.usage.set(configDir, {
      fiveHour: { pct: 0, resetsAt: null },
      weekly: { pct: 60, resetsAt: hoursFromNow(72) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 0, five_hour_resets_at: null });
  });

  it('keeps the last usage when Anthropic does not answer, and skips accounts that are signed out', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = path.join(daemon.dataDir, 'accounts', String(primary?.id));
    daemon.usage.set(configDir, { fiveHour: { pct: 12, resetsAt: hoursFromNow(2) }, weekly: null });
    await daemon.app.get(AccountsService).pollUsage();
    daemon.usage.set(configDir, new Error('usage request failed (429)'));
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 12, weekly_pct: null });

    const out = await addSignedIn(daemon, 'other');
    await api(daemon).post(`/agent-accounts/${out.id}/logout`);
    daemon.usage.set(out.configDir, { fiveHour: { pct: 90, resetsAt: hoursFromNow(1) }, weekly: null });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).data.find((row) => row.id === out.id)).toMatchObject({ five_hour_pct: null });
  });

  it('leaves an account alone while its run goes, and an account that failed until its wait is over', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = path.join(daemon.dataDir, 'accounts', String(primary?.id));
    const hold = gate();
    const id = daemon.createSession();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long job' });
    const asked = () => daemon.usage.asked.filter((dir) => dir === configDir).length;
    const before = asked();
    await daemon.app.get(AccountsService).pollUsage();
    expect(asked()).toBe(before);
    hold.open();
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
    );

    daemon.usage.set(configDir, new Error('usage request failed (429)'));
    // The boot read is past; the timer's read is held for 30 seconds after any read of the account.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    await daemon.app.get(AccountsService).pollUsage(true);
    await daemon.app.get(AccountsService).pollUsage(true);
    expect(asked()).toBe(before + 1);
    // A poll made on a sign-in, not by the timer, does not wait.
    await daemon.app.get(AccountsService).pollUsage();
    expect(asked()).toBe(before + 2);
    vi.useRealTimers();
  });

  it('auto-switches when the polled usage of the active account reaches the threshold', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const other = await addSignedIn(daemon, 'other');
    daemon.usage.set(path.join(daemon.dataDir, 'accounts', String(primary?.id)), {
      fiveHour: { pct: 97, resetsAt: hoursFromNow(2) },
      weekly: { pct: 10, resetsAt: hoursFromNow(72) },
    });
    daemon.usage.set(other.configDir, {
      fiveHour: { pct: 5, resetsAt: hoursFromNow(2) },
      weekly: { pct: 10, resetsAt: hoursFromNow(72) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    expect((await accounts(daemon)).meta.active_account_id).toBe(other.id);
  });

  it('drops a reading taken as another added account: that folder is signed out and the active account moves', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const other = await addSignedIn(daemon, 'other');
    const primaryDir = path.join(daemon.dataDir, 'accounts', String(primary?.id));
    await reportUsage(daemon, 100, 61);
    // A sign-in run under the primary's folder, such as `/login`, replaced its login with the other account's.
    await signIn(primaryDir, 'other@example.com', 'pro');
    daemon.usage.set(primaryDir, {
      email: 'other@example.com',
      fiveHour: { pct: 100, resetsAt: hoursFromNow(1) },
      weekly: { pct: 61, resetsAt: hoursFromNow(48) },
    });
    await daemon.app.get(AccountsService).pollUsage();

    const after = await accounts(daemon);
    expect(after.data.find((row) => row.id === primary?.id)).toMatchObject({ signed_in: false, five_hour_pct: null });
    expect(after.meta.active_account_id).toBe(other.id);
    expect(existsSync(path.join(primaryDir, 'fake-auth.json'))).toBe(false);
  });
});

describe('usage', () => {
  it('updates from each rate-limit event of a run, and reads 0% once a window is past its reset', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    await reportUsage(daemon, 42, 61);

    const [primary] = (await accounts(daemon)).data;
    expect(primary).toMatchObject({ five_hour_pct: 42, weekly_pct: 61, usage_seen_at: expect.any(String) });
    expect(Date.parse(String(primary?.weekly_resets_at)) - Date.now()).toBeGreaterThan(47 * 3_600_000);
    expect(events.find((event) => event.event === 'account.updated')?.data).toMatchObject({
      five_hour_pct: 42,
      weekly_pct: 61,
    });

    await reportUsage(daemon, 30, 70, -1);
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 30, weekly_pct: 0 });
    close();
  });

  it('keeps the last values when an event arrives in a shape it does not know', async () => {
    const daemon = await start();
    await reportUsage(daemon, 42, 61);
    daemon.sdk.script({ rateLimitInfo: { status: 'throttled', unifiedWindows: { five_hour: { used: '99%' } } } });
    expect((await converse(daemon, daemon.createSession(), 'go')).state).toBe('idle');
    expect((await accounts(daemon)).data[0]).toMatchObject({ five_hour_pct: 42, weekly_pct: 61 });
  });
});

describe('switching accounts', () => {
  it('Use makes an account active; the next run carries the conversation over to it', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const personal = await addSignedIn(daemon, 'personal');
    const id = daemon.createSession();
    await converse(daemon, id, 'Remember the number 7');
    const [primary] = (await accounts(daemon)).data;

    const used = await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    expect(used.body.data).toMatchObject({ id: personal.id, is_active: true });
    expect(switched(events)).toEqual([{ from: primary?.id, to: personal.id, reason: 'manual', five_hour_pct: null }]);

    await converse(daemon, id, 'What was the number?');
    expect(daemon.sdk.calls[1]).toMatchObject({
      configDir: personal.configDir,
      sessionId: daemon.sdk.calls[0]?.sessionId,
    });
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.account_id).toBe(personal.id);
    const messages = await api(daemon).get(`/sessions/${id}/messages`);
    expect(messages.body.data.map((message: { role: string }) => message.role)).toEqual([
      'user',
      'agent',
      'user',
      'agent',
    ]);
    close();
  });

  it('lets a run in progress finish on its own account', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const hold = gate();
    const id = daemon.createSession();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long job' });
    // The run starts after the answer: switch only once it has reached the agent on the first account.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the long job to reach the agent',
    );
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    hold.open();
    await converse(daemon, daemon.createSession(), 'next');

    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([daemon.home, personal.configDir]);
  });

  it('refuses Use of an account that is not signed in', async () => {
    const daemon = await start();
    const added = await api(daemon).post('/agent-accounts');
    const used = await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/activate`);
    expect(used.status).toBe(409);
    expect(used.body.error.code).toBe('invalid_state');
  });
});

describe('Auto-switch', () => {
  it('holds a manual Use against the Smart pick until it reaches the threshold, then moves to the Smart pick', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const personal = await addSignedIn(daemon, 'personal');
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 20);
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    await pollUsage(daemon, [
      [daemon.home, 50, 50],
      [personal.configDir, 10, 20],
    ]);
    expect((await accounts(daemon)).meta).toMatchObject({
      active_account_id: primary?.id,
      smart_pick: { account_id: personal.id },
    });

    await reportUsage(daemon, 96, 50);
    expect((await accounts(daemon)).meta.active_account_id).toBe(personal.id);
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: personal.id, reason: 'smart' });
    close();
  });

  it('with Smart usage off, moves to the signed-in account with the lowest known 5-hour usage', async () => {
    const daemon = await start();
    const busy = await addSignedIn(daemon, 'busy');
    const quiet = await addSignedIn(daemon, 'quiet');
    const [primary] = (await accounts(daemon)).data;
    for (const [account, fiveHour] of [
      [busy, 60],
      [quiet, 20],
    ] as const) {
      await api(daemon).post(`/agent-accounts/${account.id}/activate`);
      await reportUsage(daemon, fiveHour, 99);
    }
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);
    const setting = { active_account_id: primary?.id, auto_switch: true, threshold: 90, smart_usage: false };
    await api(daemon).patch('/settings', { agent_accounts: setting });

    await reportUsage(daemon, 91, 10);
    expect((await accounts(daemon)).meta.active_account_id).toBe(quiet.id);
  });

  it('keeps the active account past the threshold until it is spent, then moves to the one with most room', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const more = await addSignedIn(daemon, 'more');
    const less = await addSignedIn(daemon, 'less');
    await pollUsage(daemon, [
      [more.configDir, 97, 10],
      [less.configDir, 99, 10],
    ]);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    await reportUsage(daemon, 96, 10);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);

    // Rate-limit events move the account at most every 10 seconds.
    vi.setSystemTime(Date.now() + 11_000);
    await reportUsage(daemon, 100, 10);
    expect((await accounts(daemon)).meta.active_account_id).toBe(more.id);
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: more.id, reason: 'auto' });
    close();
  });

  it('keeps the active account when no other has headroom, or when Auto-switch is off', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    await addSignedIn(daemon, 'unused');
    await reportUsage(daemon, 97, 50);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);

    const other = await addSignedIn(daemon, 'other');
    await api(daemon).post(`/agent-accounts/${other.id}/activate`);
    await reportUsage(daemon, 5, 5);
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);
    const setting = { active_account_id: primary?.id, auto_switch: false, threshold: 95, smart_usage: false };
    await api(daemon).patch('/settings', { agent_accounts: setting });
    await reportUsage(daemon, 99, 50);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);
  });
});

describe('Smart usage', () => {
  it('marks the top pick in the list when it is not the active account, with a note per account', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await reportUsage(daemon, 50, 90, 72);
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 35, 48);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const list = await accounts(daemon);
    expect(list.meta.smart_pick).toEqual({
      account_id: personal.id,
      reason: '65% of its weekly quota is left and it resets in 2 days, use it first',
    });
    expect(list.data.map((account) => account.smart_note)).toEqual([
      '10% weekly left ÷ 3d = 3.3% / day',
      '65% weekly left ÷ 2d = 32.5% / day',
    ]);

    const smartOff = { active_account_id: primary?.id, auto_switch: true, threshold: 95, smart_usage: false };
    await api(daemon).patch('/settings', { agent_accounts: smartOff });
    const off = await accounts(daemon);
    expect(off.meta.smart_pick).toBeNull();
    expect(off.data[0]).not.toHaveProperty('smart_note');
  });

  it('moves to the Smart pick on its own, and stops when Smart usage is turned off', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const [primary] = (await accounts(daemon)).data;
    const personal = await addSignedIn(daemon, 'personal');
    const off = { active_account_id: primary?.id, auto_switch: true, threshold: 95, smart_usage: false };
    await api(daemon).patch('/settings', { agent_accounts: off });
    await reportUsage(daemon, 50, 90);
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 10);
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);

    await api(daemon).patch('/settings', { agent_accounts: { ...off, smart_usage: true } });
    const list = await accounts(daemon);
    expect(list.meta.active_account_id).toBe(personal.id);
    expect(list.meta.smart_pick).toMatchObject({ account_id: personal.id });
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: personal.id, reason: 'smart' });
    close();
  });

  it('reports Use of the Smart pick as a smart switch', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const personal = await addSignedIn(daemon, 'personal');
    await reportUsage(daemon, 50, 90);
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 10);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    expect(switched(events).map((event) => event.reason)).toEqual(['manual', 'manual', 'smart']);
    close();
  });
});

describe('a run rejected for its limit', () => {
  it('resumes once on the account Auto-switch picks', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const personal = await addSignedIn(daemon, 'personal');
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 10);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    await converse(daemon, id, 'first');
    daemon.sdk.script({ task: { id: 't1', description: 'Run the tests' } }, { rejected: true });
    const session = await converse(daemon, id, 'second');

    expect(session).toMatchObject({ state: 'idle', account_id: personal.id });
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: personal.id, reason: 'rate_limited' });
    // The resumed turn ended with `t1` neither resumed nor done: one follow-up names it.
    const [rejected, resumed, nudge] = daemon.sdk.calls.slice(-3);
    expect(nudge?.prompt).toMatch(/^These subagents are still unfinished:\n- `t1` \(general-purpose\): Run the tests/);
    expect(rejected?.prompt).toBe('second');
    expect(resumed).toMatchObject({ configDir: personal.configDir, sessionId: rejected?.sessionId });
    expect(resumed?.prompt).toMatch(/^Your last turn was cut short and now goes on under another Claude account\./);
    expect(resumed?.prompt).toContain('- `t1` (general-purpose): Run the tests');
    expect(resumed?.options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBeUndefined();
    expect(session.subagents).toEqual([expect.objectContaining({ id: 't1', status: 'interrupted' })]);
    close();
  });

  it('moves on to a fifth account after four are used up: known ones skipped, unread ones tried last', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const used = await addSignedIn(daemon, 'used');
    const fresh = await addSignedIn(daemon, 'fresh');
    const busier = await addSignedIn(daemon, 'busier');
    const unread = await addSignedIn(daemon, 'unread');
    // `fresh` and `busier` read as having room, but Anthropic refuses them: their usage was read before it ran out.
    await pollUsage(daemon, [
      [used.configDir, 97, 40],
      [fresh.configDir, 10, 20],
      [busier.configDir, 30, 40],
    ]);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    daemon.sdk.script({ rejected: true });
    daemon.sdk.script({ rejected: true });
    const session = await converse(daemon, id, 'go');

    expect(session).toMatchObject({ state: 'idle', account_id: unread.id });
    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([
      daemon.home,
      fresh.configDir,
      busier.configDir,
      unread.configDir,
    ]);
    expect(switched(events).slice(-3)).toEqual([
      expect.objectContaining({ from: primary?.id, to: fresh.id, reason: 'rate_limited' }),
      expect.objectContaining({ from: fresh.id, to: busier.id, reason: 'rate_limited' }),
      expect.objectContaining({ from: busier.id, to: unread.id, reason: 'rate_limited' }),
    ]);
    close();
  });

  it('stops after 3 automatic resumes in 5 minutes, saying so', async () => {
    const daemon = await start();
    const others = [];
    for (const label of ['one', 'two', 'three', 'four']) others.push(await addSignedIn(daemon, label));
    await pollUsage(
      daemon,
      others.map((account, at): [string, number, number] => [account.configDir, 10 + at, 20]),
    );
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    for (let at = 0; at < 4; at++) daemon.sdk.script({ rejected: true });
    const session = await converse(daemon, id, 'go');

    expect(daemon.sdk.calls).toHaveLength(4);
    expect(session).toMatchObject({ state: 'failed', last_error: expect.stringContaining('3 times in 5 minutes') });
    const [run] = (await api(daemon).get('/agent-runs')).body.data;
    expect(run.outcome).toBe('rate_limited');
  });

  it('skips an account with no weekly quota left when Smart usage is off', async () => {
    const daemon = await start();
    const weekly = await addSignedIn(daemon, 'weekly');
    const busy = await addSignedIn(daemon, 'busy');
    await pollUsage(daemon, [
      [weekly.configDir, 5, 100],
      [busy.configDir, 60, 10],
    ]);
    const [primary] = (await accounts(daemon)).data;
    const setting = { active_account_id: primary?.id, auto_switch: true, threshold: 95, smart_usage: false };
    await api(daemon).patch('/settings', { agent_accounts: setting });

    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    expect(await converse(daemon, id, 'go')).toMatchObject({ state: 'idle', account_id: busy.id });
  });

  it('moves to an account a live read shows has room, though its stored usage said spent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await pollUsage(daemon, [[personal.configDir, 100, 40]]);
    // The operator reset its usage on claude.ai: a read now finds the 5-hour window not started.
    daemon.usage.set(personal.configDir, {
      fiveHour: { pct: 0, resetsAt: null },
      weekly: { pct: 40, resetsAt: hoursFromNow(48) },
    });
    vi.setSystemTime(Date.now() + 31_000);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    expect(await converse(daemon, id, 'go')).toMatchObject({ state: 'idle', account_id: personal.id });
    expect((await accounts(daemon)).data.find((account) => account.id === personal.id)).toMatchObject({
      five_hour_pct: 0,
    });
  });

  it('spends every account past the threshold, most room first, before the run stops', async () => {
    const daemon = await start();
    const roomy = await addSignedIn(daemon, 'roomy');
    const most = await addSignedIn(daemon, 'most');
    const least = await addSignedIn(daemon, 'least');
    await pollUsage(daemon, [
      [roomy.configDir, 50, 10],
      [most.configDir, 96, 10],
      [least.configDir, 98, 10],
    ]);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    for (let at = 0; at < 4; at++) daemon.sdk.script({ rejected: true });
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([
      daemon.home,
      roomy.configDir,
      most.configDir,
      least.configDir,
    ]);
  });

  it('skips accounts that are signed out or whose usage read says the sign-in failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const daemon = await start();
    const out = await addSignedIn(daemon, 'out');
    const broken = await addSignedIn(daemon, 'broken');
    await pollUsage(daemon, [
      [out.configDir, 10, 10],
      [broken.configDir, 5, 5],
    ]);
    await api(daemon).post(`/agent-accounts/${out.id}/logout`);
    daemon.usage.set(broken.configDir, new Error('OAuth token has expired'));
    vi.setSystemTime(Date.now() + 31_000);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('ends rate_limited when every account is used up, waiting on the one that resets first', async () => {
    const daemon = await start();
    const soon = await addSignedIn(daemon, 'soon');
    const later = await addSignedIn(daemon, 'later');
    daemon.usage.set(soon.configDir, {
      fiveHour: { pct: 100, resetsAt: hoursFromNow(1) },
      weekly: { pct: 50, resetsAt: hoursFromNow(48) },
    });
    daemon.usage.set(later.configDir, {
      fiveHour: { pct: 10, resetsAt: hoursFromNow(2) },
      weekly: { pct: 100, resetsAt: hoursFromNow(30) },
    });
    await daemon.app.get(AccountsService).pollUsage();
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    expect(daemon.sdk.calls).toHaveLength(1);
    const soonResets = (await accounts(daemon)).data.find((account) => account.id === soon.id)?.five_hour_resets_at;
    const [run] = (await api(daemon).get('/agent-runs')).body.data;
    expect(run).toMatchObject({ outcome: 'rate_limited', limit: { resets_at: soonResets } });
  });

  it('fails with rate_limited when Auto-switch has no account to move to', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const id = daemon.createSession();
    daemon.sdk.script({ rejected: true });
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    expect(events.find((event) => event.event === 'session.finished')?.data).toMatchObject({
      status: 'failed',
      error_code: 'rate_limited',
      outcome: 'rate_limited',
    });
    expect(daemon.sdk.calls).toHaveLength(1);
    close();
  });
});

describe('a run whose account cannot sign in', () => {
  it('marks the account signed out and resumes once on the next signed-in one', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const personal = await addSignedIn(daemon, 'personal');
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    const id = daemon.createSession();
    daemon.sdk.script({ signInExpired: true });
    const session = await converse(daemon, id, 'go');

    expect(session).toMatchObject({ state: 'idle', account_id: personal.id });
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: personal.id, reason: 'sign_in_failed' });
    const list = await accounts(daemon);
    expect(list.data.find((account: { id: string }) => account.id === primary?.id)).toMatchObject({ signed_in: false });
    expect(daemon.sdk.calls.at(-1)).toMatchObject({
      prompt: expect.stringContaining('now goes on under another Claude account'),
      configDir: personal.configDir,
    });
    close();
  });

  it('fails with unauthorized when no other account is signed in', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const id = daemon.createSession();
    daemon.sdk.script({ signInExpired: true });
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    await until(() => events.some((event) => event.event === 'session.finished'), Boolean);
    expect(events.find((event) => event.event === 'session.finished')?.data).toMatchObject({
      status: 'failed',
      error_code: 'unauthorized',
      outcome: 'signed_out',
    });
    expect(daemon.sdk.calls).toHaveLength(1);
    close();
  });
});

describe('an account on a Custom endpoint', () => {
  /** A Claude account that sends to the operator's own API. */
  async function addOnEndpoint(daemon: AgentDaemon): Promise<{ id: string; configDir: string }> {
    const gateway = await addSignedIn(daemon, 'gateway');
    const put = await api(daemon).put(`/agent-accounts/${gateway.id}/endpoint`, {
      base_url: 'https://llm.example.com',
      auth: 'bearer',
      api_key: 'sk-dummy',
    });
    expect(put.status).toBe(200);
    return gateway;
  }
  const activeId = async (daemon: AgentDaemon) => (await accounts(daemon)).meta.active_account_id;
  const primaryId = (daemon: AgentDaemon) => path.basename(daemon.home);
  const LIMIT: Step[] = [
    { rateLimit: { status: 'rejected', five_hour: { pct: 100, resetsInHours: 1 } } },
    { rejected: true },
  ];

  it.each<{ stopped: string; steps: Step[]; activeAfter: boolean }>([
    { stopped: 'a limit', steps: LIMIT, activeAfter: true },
    { stopped: 'a refused sign-in', steps: [{ signInExpired: true }], activeAfter: false },
  ])('takes no run that $stopped stopped on another account', async ({ steps, activeAfter }) => {
    const daemon = await start();
    await addOnEndpoint(daemon);
    await api(daemon).post(`/agent-accounts/${primaryId(daemon)}/activate`);

    daemon.sdk.script(...steps);
    const session = await converse(daemon, daemon.createSession(), 'go');

    expect(session.state).toBe('failed');
    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([daemon.home]);
    expect(await activeId(daemon)).toBe(activeAfter ? primaryId(daemon) : null);
  });

  it('is no Smart pick, whatever usage it had before', async () => {
    const daemon = await start();
    const gateway = await addSignedIn(daemon, 'gateway');
    await pollUsage(daemon, [
      [daemon.home, 60, 60],
      [gateway.configDir, 5, 5],
    ]);
    expect((await accounts(daemon)).meta.smart_pick).toMatchObject({ account_id: gateway.id });
    await api(daemon).post(`/agent-accounts/${primaryId(daemon)}/activate`);
    await api(daemon).put(`/agent-accounts/${gateway.id}/endpoint`, { base_url: 'https://llm.example.com' });

    const list = await accounts(daemon);
    expect(list.meta.smart_pick).toMatchObject({ account_id: primaryId(daemon) });
    expect(list.data.find((one) => one.id === gateway.id)?.smart_note).toBe('Custom endpoint, skipped');
    daemon.sdk.script(...LIMIT);
    expect((await converse(daemon, daemon.createSession(), 'go')).state).toBe('failed');
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it.each<{ ended: string; steps: Step[] }>([
    { ended: 'its endpoint answers with a limit', steps: LIMIT },
    { ended: 'its endpoint refuses the key', steps: [{ signInExpired: true }] },
  ])('keeps its run and stays active when $ended', async ({ steps }) => {
    const { daemon, stop } = await startWithGeminiAccount();
    running.push({ stop });
    const gateway = await addOnEndpoint(daemon);
    await api(daemon).post(`/agent-accounts/${gateway.id}/activate`);

    const id = daemon.createSession();
    for (let i = 0; i < 2; i++) {
      daemon.sdk.script(...steps);
      const session = await converse(daemon, id, 'go');
      expect(session).toMatchObject({ state: 'failed', agent: Agent.Claude, account_id: gateway.id });
      expect(session.resume ?? null).toBeNull();
    }
    expect(daemon.sdk.calls).toHaveLength(2);
    expect(await activeId(daemon)).toBe(gateway.id);
  });

  it('stays active when the limit of a run on another account moves that run', async () => {
    const daemon = await start();
    const spare = await addSignedIn(daemon, 'spare');
    const gateway = await addOnEndpoint(daemon);
    await api(daemon).post(`/agent-accounts/${primaryId(daemon)}/activate`);
    const used = gate();
    daemon.sdk.script({ wait: used.promise }, ...LIMIT);
    const id = daemon.createSession();
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
    );
    await api(daemon).post(`/agent-accounts/${gateway.id}/activate`);
    used.open();

    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data,
      (session) => session.state === 'idle',
      'the run to end',
    );
    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([daemon.home, spare.configDir]);
    expect(await activeId(daemon)).toBe(gateway.id);
  });

  it('runs a Session of an agent with no other account, which stays on that agent', async () => {
    const { daemon, gemini, stop } = await startWithGeminiAccount();
    running.push({ stop });
    const gateway = await addOnEndpoint(daemon);
    await api(daemon).post(`/agent-accounts/${primaryId(daemon)}/logout`);
    await api(daemon).post(`/agent-accounts/${gemini}/activate`);

    const session = await converse(daemon, daemon.createSession({ model: Model.Sonnet }), 'go');
    expect(session).toMatchObject({ state: 'idle', agent: Agent.Claude, account_id: gateway.id });
    expect(await activeId(daemon)).toBe(gemini);
  });
});

describe('removing an account', () => {
  it('moves its Sessions to the active account, signs it out and deletes the row', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    const id = daemon.createSession();
    await converse(daemon, id, 'Remember the number 7');
    // The turn's checkpoint lands after the run ends and sends its own session.updated, with the old account.
    await until(
      async () => (await api(daemon).get(`/sessions/${id}/checkpoints`)).body.data ?? [],
      (checkpoints: { ordinal: number }[]) => checkpoints.some((checkpoint) => checkpoint.ordinal === 1),
      'the turn checkpoint',
    );
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);
    const { events, close } = await listen(daemon);

    expect((await api(daemon).delete(`/agent-accounts/${personal.id}`)).status).toBe(204);
    await until(() => events.some((event) => event.event === 'session.updated'), Boolean, 'session.updated');
    expect(events.find((event) => event.event === 'session.updated')?.data).toMatchObject({
      session_id: id,
      account_id: primary?.id,
    });
    close();
    expect((await accounts(daemon)).data.map((account) => account.id)).toEqual([primary?.id]);
    expect(existsSync(path.join(personal.configDir, 'fake-auth.json'))).toBe(false);
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.account_id).toBe(primary?.id);
    const copied = await readdir(path.join(daemon.home, 'projects'), { recursive: true });
    expect(copied).toContainEqual(expect.stringContaining(`${daemon.sdk.calls[0]?.sessionId}.jsonl`));
    expect((await api(daemon).get(`/sessions/${id}/messages`)).body.data).toHaveLength(2);
  });

  it('keeps a removed account’s email, so its usage reads by it with Removed, after it is added back too', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await converse(daemon, daemon.createSession(), 'go');
    const [primary] = (await accounts(daemon)).data.filter((account) => account.id !== personal.id);
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);

    expect((await api(daemon).delete(`/agent-accounts/${personal.id}`)).status).toBe(204);
    expect((await accounts(daemon)).meta.removed).toEqual([
      { id: personal.id, email: 'personal@example.com', label: 'personal@example.com', removed_at: expect.any(String) },
    ]);
    const usage = (await api(daemon).get('/agent-accounts/usage?range=7d')).body.data;
    expect(usage.accounts.find((one: { account_id: string }) => one.account_id === personal.id)).toMatchObject({
      label: 'personal@example.com',
      removed: true,
      runs: 1,
    });

    // Added back, in another case: a new id, and the old id still names what it spent.
    const back = await addSignedIn(daemon, 'Personal');
    expect((await accounts(daemon)).meta.removed).toMatchObject([{ id: personal.id, email: 'personal@example.com' }]);
    const after = (await api(daemon).get('/agent-accounts/usage?range=7d')).body.data;
    expect(
      after.accounts
        .filter((one: { account_id: string }) => [personal.id, back.id].includes(one.account_id))
        .map((one: { label: string; removed: boolean; runs: number }) => [one.label, one.removed, one.runs]),
    ).toEqual([
      ['Personal@example.com', false, 0],
      ['personal@example.com', true, 1],
    ]);
  });

  it('hands the active account to another signed-in one when it is removed', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    const [primary] = (await accounts(daemon)).data;
    expect((await api(daemon).delete(`/agent-accounts/${primary?.id}`)).status).toBe(204);
    const after = await accounts(daemon);
    expect(after.meta.active_account_id).toBe(personal.id);
    expect(after.data.map((account) => account.id)).toEqual([personal.id]);
  });

  it('removes the only account and leaves none active', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    expect((await api(daemon).delete(`/agent-accounts/${primary?.id}`)).status).toBe(204);
    const after = await accounts(daemon);
    expect(after.data).toEqual([]);
    expect(after.meta.active_account_id).toBeNull();
  });

  it('removes an active account that is signed out', async () => {
    const daemon = await start();
    const added = await api(daemon).post('/agent-accounts');
    await api(daemon).post(`/agent-accounts/${added.body.data.account.id}/checks`);
    expect((await api(daemon).delete(`/agent-accounts/${added.body.data.account.id}`)).status).toBe(204);
    // It never signed in, so it spent nothing to name.
    expect((await accounts(daemon)).meta.removed).toEqual([]);
  });

  it('refuses an account with a run going', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    const sessionId = daemon.createSession();
    await api(daemon).post(`/sessions/${sessionId}/messages`, { text: 'long job' });
    const response = await api(daemon).delete(`/agent-accounts/${primary?.id}`);
    expect([response.status, response.body.error?.code]).toEqual([409, 'invalid_state']);
    hold.open();
    // The run writes its end to the store; the daemon must not stop first.
    await until(
      async () => (await api(daemon).get(`/sessions/${sessionId}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
  });
});

describe('the agent_accounts setting', () => {
  it('refuses a threshold that is not a whole number from 1 to 100, and names the threshold', async () => {
    const daemon = await start();
    const { meta } = await accounts(daemon);
    const patch = (threshold: unknown) =>
      api(daemon).patch('/settings', {
        agent_accounts: { active_account_id: meta.active_account_id, auto_switch: true, threshold, smart_usage: true },
      });
    for (const threshold of [0, -5, 101, 95.5, 0.5, '90', null]) {
      const response = await patch(threshold);
      expect(response.status, String(threshold)).toBe(400);
      expect(response.body.error).toEqual({
        code: 'validation_failed',
        message: expect.stringMatching(/agent_accounts.*threshold/),
      });
    }
    expect((await accounts(daemon)).meta).toEqual(meta);
  });

  it('keeps a threshold from 1 to 100', async () => {
    const daemon = await start();
    const { meta } = await accounts(daemon);
    for (const threshold of [1, 40, 100]) {
      const response = await api(daemon).patch('/settings', {
        agent_accounts: { active_account_id: meta.active_account_id, auto_switch: true, threshold, smart_usage: true },
      });
      expect(response.status, String(threshold)).toBe(200);
      expect(response.body.data.agent_accounts.threshold).toBe(threshold);
    }
  });
});

describe('disabling an account', () => {
  const setEnabled = (daemon: AgentDaemon, id: string, enabled: boolean) =>
    api(daemon).patch(`/agent-accounts/${id}`, { enabled });

  it('enables every account at first, and keeps the switch', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    expect(primary).toMatchObject({ enabled: true });

    const off = await setEnabled(daemon, primary?.id ?? '', false);
    expect(off.status).toBe(200);
    expect(off.body.data).toMatchObject({ enabled: false, signed_in: true });
    expect((await accounts(daemon)).data[0]).toMatchObject({ enabled: false });
    expect((await setEnabled(daemon, primary?.id ?? '', true)).body.data).toMatchObject({ enabled: true });
  });

  it('refuses a body that is not an enabled flag, and an account that does not exist', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    expect((await api(daemon).patch(`/agent-accounts/${primary?.id}`, { enabled: 'no' })).status).toBe(400);
    expect((await setEnabled(daemon, 'missing', false)).status).toBe(404);
  });

  it('refuses Use of a disabled account', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await setEnabled(daemon, personal.id, false);
    const used = await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    expect(used.status).toBe(409);
    expect(used.body.error.code).toBe('invalid_state');
  });

  it('hands the active role over, with reason disabled, when the active account is disabled', async () => {
    const daemon = await start();
    const { events, close } = await listen(daemon);
    const [primary] = (await accounts(daemon)).data;
    const personal = await addSignedIn(daemon, 'personal');

    await setEnabled(daemon, primary?.id ?? '', false);
    expect((await accounts(daemon)).meta.active_account_id).toBe(personal.id);
    expect(switched(events).at(-1)).toMatchObject({ from: primary?.id, to: personal.id, reason: 'disabled' });
    close();
  });

  it('runs on the account that stays enabled, never on the disabled one', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const personal = await addSignedIn(daemon, 'personal');
    await setEnabled(daemon, primary?.id ?? '', false);
    await converse(daemon, daemon.createSession(), 'go');
    expect(daemon.sdk.calls.map((call) => call.configDir)).toEqual([personal.configDir]);
  });

  it('skips a disabled account in Smart pick and says so in its note', async () => {
    const daemon = await start();
    const personal = await addSignedIn(daemon, 'personal');
    await reportUsage(daemon, 50, 90, 72);
    await api(daemon).post(`/agent-accounts/${personal.id}/activate`);
    await reportUsage(daemon, 10, 35, 48);
    const [primary] = (await accounts(daemon)).data;
    await api(daemon).post(`/agent-accounts/${primary?.id}/activate`);
    expect((await accounts(daemon)).meta.smart_pick).toMatchObject({ account_id: personal.id });

    await setEnabled(daemon, personal.id, false);
    const list = await accounts(daemon);
    expect(list.meta.smart_pick).toMatchObject({ account_id: primary?.id });
    expect(list.data.find((account) => account.id === personal.id)?.smart_note).toBe('disabled, skipped');
    expect(list.meta.active_account_id).toBe(primary?.id);
  });

  it('leaves no account active when the last enabled one is disabled, and refuses runs with a reason', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    await setEnabled(daemon, primary?.id ?? '', false);
    expect((await accounts(daemon)).meta.active_account_id).toBeNull();

    const sent = await api(daemon).post(`/sessions/${daemon.createSession()}/messages`, { text: 'hello' });
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe('no_account');
    expect(sent.body.error.message).toContain('Every Claude Code account is turned off');
  });

  it('makes an account active when it is enabled while none is, and not otherwise', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    await setEnabled(daemon, primary?.id ?? '', false);
    await setEnabled(daemon, primary?.id ?? '', true);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);

    const personal = await addSignedIn(daemon, 'personal');
    await setEnabled(daemon, personal.id, false);
    await setEnabled(daemon, personal.id, true);
    expect((await accounts(daemon)).meta.active_account_id).toBe(primary?.id);
  });

  it('does not take a disabled account as active when it signs in', async () => {
    const daemon = await start({ signedIn: false });
    const added = await api(daemon).post('/agent-accounts');
    const id = added.body.data.account.id;
    await setEnabled(daemon, id, false);
    await signIn(path.join(daemon.dataDir, 'accounts', id), 'later@example.com', 'pro');
    await api(daemon).post(`/agent-accounts/${id}/checks`);
    expect((await accounts(daemon)).meta.active_account_id).toBeNull();
  });
});

describe('Refresh: reading usage on demand', () => {
  const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const reading = (pct: number) => ({
    fiveHour: { pct, resetsAt: hoursFromNow(2) },
    weekly: { pct: 30, resetsAt: hoursFromNow(72) },
  });
  const dirOf = (daemon: AgentDaemon, id: unknown) => path.join(daemon.dataDir, 'accounts', String(id));

  afterEach(() => vi.useRealTimers());

  /** A sign-in and the boot read each count as a read of the account; move the clock past that window. */
  const passWindow = () => {
    if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
  };

  it('reads one account, or every signed-in account, and answers with the accounts and when they were read', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const other = await addSignedIn(daemon, 'other');
    daemon.usage.set(dirOf(daemon, primary?.id), reading(10));
    daemon.usage.set(other.configDir, reading(20));
    daemon.usage.asked.length = 0;
    passWindow();

    const one = await api(daemon).post(`/agent-accounts/${other.id}/usage-reads`);
    expect(one.status).toBe(200);
    expect(daemon.usage.asked).toEqual([other.configDir]);
    expect(one.body.data).toEqual({
      accounts: [expect.objectContaining({ id: other.id, five_hour_pct: 20 })],
      read_at: expect.any(String),
      throttled: false,
    });

    const all = await api(daemon).post('/agent-accounts/usage-reads');
    expect(all.status).toBe(200);
    // The other account was read a moment ago, so only the first is asked.
    expect(daemon.usage.asked).toEqual([other.configDir, dirOf(daemon, primary?.id)]);
    expect(all.body.data.accounts.map((row: Account) => row.id)).toEqual([primary?.id, other.id]);
    expect(all.body.data.accounts[0]).toMatchObject({ five_hour_pct: 10 });
    expect(all.body.data.throttled).toBe(false);
  });

  it('answers 404 for an account that does not exist', async () => {
    const daemon = await start();
    const missing = await api(daemon).post('/agent-accounts/nope/usage-reads');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('not_found');
  });

  it('holds a second read inside 30 seconds and returns the numbers and the time already kept', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = dirOf(daemon, primary?.id);
    daemon.usage.set(configDir, reading(10));
    daemon.usage.asked.length = 0;
    passWindow();
    const first = await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    daemon.usage.set(configDir, reading(55));
    const second = await api(daemon).post('/agent-accounts/usage-reads');

    expect(daemon.usage.asked.filter((dir) => dir === configDir)).toHaveLength(1);
    expect(second.body.data).toMatchObject({ throttled: true, read_at: first.body.data.read_at });
    expect(second.body.data.accounts[0]).toMatchObject({ five_hour_pct: 10 });
  });

  it('reads again once the window passed, though the timer is waiting out earlier failures', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = dirOf(daemon, primary?.id);
    daemon.usage.asked.length = 0;
    passWindow();
    daemon.usage.set(configDir, new Error('usage request failed (429)'));
    await daemon.app.get(AccountsService).pollUsage(true);
    daemon.usage.set(configDir, reading(42));
    passWindow();

    await daemon.app.get(AccountsService).pollUsage(true);
    expect(daemon.usage.asked).toHaveLength(1);
    const read = await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    expect(daemon.usage.asked).toHaveLength(2);
    expect(read.body.data.accounts[0]).toMatchObject({ five_hour_pct: 42, usage_error: null });
  });

  it('queues a read behind the one going instead of dropping it', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const other = await addSignedIn(daemon, 'other');
    daemon.usage.set(dirOf(daemon, primary?.id), reading(10));
    daemon.usage.set(other.configDir, reading(20));
    daemon.usage.asked.length = 0;
    passWindow();
    const release = daemon.usage.hold();

    const first = api(daemon)
      .post(`/agent-accounts/${primary?.id}/usage-reads`)
      .then((res) => res);
    await until(
      async () => daemon.usage.asked.length,
      (count) => count === 1,
    );
    const second = api(daemon)
      .post(`/agent-accounts/${other.id}/usage-reads`)
      .then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(daemon.usage.asked).toHaveLength(1);

    release();
    expect((await first).body.data.accounts[0]).toMatchObject({ five_hour_pct: 10 });
    expect((await second).body.data.accounts[0]).toMatchObject({ five_hour_pct: 20 });
    expect(daemon.usage.asked).toEqual([dirOf(daemon, primary?.id), other.configDir]);
  });

  it('keeps why the last read failed on the account, tells an expired sign-in apart, and clears it on a good read', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = dirOf(daemon, primary?.id);
    daemon.usage.set(configDir, reading(12));
    passWindow();
    await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);

    passWindow();
    daemon.usage.set(configDir, new Error('Request failed with status 401: OAuth token has expired'));
    const expired = await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    expect(expired.body.data.accounts[0]).toMatchObject({
      five_hour_pct: 12,
      usage_error: {
        message: 'Request failed with status 401: OAuth token has expired',
        reason: 'auth',
        at: expect.any(String),
      },
    });
    expect((await accounts(daemon)).data[0]).toMatchObject({ usage_error: { reason: 'auth' } });

    passWindow();
    daemon.usage.set(configDir, new Error('usage request failed (429)'));
    const limited = await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    expect(limited.body.data.accounts[0]).toMatchObject({
      usage_error: { message: 'usage request failed (429)', reason: 'other' },
    });

    passWindow();
    daemon.usage.set(configDir, reading(13));
    const good = await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    expect(good.body.data.accounts[0]).toMatchObject({ five_hour_pct: 13, usage_error: null });
  });
  it('keeps the timer to one read per account every 30 seconds too', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const configDir = dirOf(daemon, primary?.id);
    daemon.usage.set(configDir, reading(10));
    daemon.usage.asked.length = 0;
    passWindow();

    await daemon.app.get(AccountsService).pollUsage(true);
    await daemon.app.get(AccountsService).pollUsage(true);
    expect(daemon.usage.asked).toHaveLength(1);
    passWindow();
    await daemon.app.get(AccountsService).pollUsage(true);
    expect(daemon.usage.asked).toHaveLength(2);
  });

  it('forgets an old failure when the account signs in again, and reads it after the read going', async () => {
    const daemon = await start();
    const [primary] = (await accounts(daemon)).data;
    const other = await addSignedIn(daemon, 'other');
    const configDir = dirOf(daemon, primary?.id);
    passWindow();
    daemon.usage.set(configDir, new Error('Request failed with status 401: OAuth token has expired'));
    await api(daemon).post(`/agent-accounts/${primary?.id}/usage-reads`);
    expect((await accounts(daemon)).data.find((row) => row.id === primary?.id)).toMatchObject({
      usage_error: { reason: 'auth' },
    });

    daemon.usage.set(configDir, reading(33));
    daemon.usage.set(other.configDir, reading(20));
    daemon.usage.asked.length = 0;
    passWindow();
    const release = daemon.usage.hold();
    const going = daemon.app.get(AccountsService).pollUsage(true);
    await until(
      async () => daemon.usage.asked.length,
      (count) => count === 1,
    );

    await api(daemon).post(`/agent-accounts/${primary?.id}/checks`);
    expect((await accounts(daemon)).data.find((row) => row.id === primary?.id)).toMatchObject({ usage_error: null });

    release();
    await going;
    // The timer left the account out while its failure held it back; the sign-in's read is not dropped.
    await until(
      async () => (await accounts(daemon)).data.find((row) => row.id === primary?.id)?.five_hour_pct,
      (pct) => pct === 33,
    );
    expect(daemon.usage.asked.filter((dir) => dir === configDir)).toHaveLength(1);
    expect((await accounts(daemon)).data.find((row) => row.id === primary?.id)).toMatchObject({ usage_error: null });
  });
});
