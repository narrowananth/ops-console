import { ErrorCode, IssueTrackerKind } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/common/errors';
import type { Store } from '../src/db/store';
import { TrackerSignIns, trackerTokenKey } from '../src/issues/tracker-sign-ins';
import { FakeKeychain } from './fakes/keychain';

const FORGEJO = {
  kind: IssueTrackerKind.Forgejo,
  account: 'codeberg.org',
  scope: 'acme/orders',
  site: 'https://codeberg.org',
};

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

/** A tracker's HTTP API answering from `routes`, keyed `METHOD path` without the query; each call kept. */
function fakeFetch(routes: Record<string, (call: Call) => { status?: number; json: unknown }>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const call = {
      method: init.method ?? 'GET',
      url,
      headers: init.headers as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    calls.push(call);
    const route = routes[`${call.method} ${new URL(url).pathname}`];
    const answer = route ? route(call) : { status: 404, json: { message: 'no route' } };
    return new Response(JSON.stringify(answer.json), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { fetcher, calls };
}

const row = (number: number, title: string, extra: object = {}) => ({
  number,
  title,
  body: 'text',
  state: 'open',
  html_url: `https://codeberg.org/acme/orders/issues/${number}`,
  user: { login: 'someone' },
  assignees: [],
  labels: [{ name: 'bug' }],
  comments: 0,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});

async function forgejo(routes: Parameters<typeof fakeFetch>[0], token: string | null = 'forgejo-token-1') {
  const keychain = new FakeKeychain();
  if (token) await keychain.set(trackerTokenKey(IssueTrackerKind.Forgejo, 'codeberg.org'), token);
  const { fetcher, calls } = fakeFetch(routes);
  const signIns = new TrackerSignIns(keychain, {} as Store, null, {}, fetcher);
  return { open: () => signIns.open(FORGEJO), calls };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) =>
      error instanceof ApiError ? { status: error.status, code: error.code, message: error.message } : error,
  );

describe('Tracker sign-ins', () => {
  it('asks for a token when none is kept for a token tracker', async () => {
    const { open } = await forgejo({}, null);
    expect(await failure(open())).toMatchObject({ status: 409, code: ErrorCode.TrackerNotSignedIn });
  });

  it('reads and writes Forgejo issues with the kept token, labels by id', async () => {
    const { open, calls } = await forgejo({
      'GET /api/v1/repos/acme/orders/issues': () => ({ json: [row(2, 'Second'), row(1, 'First')] }),
      'GET /api/v1/repos/acme/orders/labels': () => ({ json: [{ id: 7, name: 'bug' }] }),
      'POST /api/v1/repos/acme/orders/issues': (call) => ({
        status: 201,
        json: row(3, (call.body as { title: string }).title),
      }),
    });
    const tracker = await open();
    const page = await tracker.list({ state: 'open', text: 'tot', label: 'bug', mine: false, cursor: null });
    expect(page.issues.map((one) => one.ref)).toEqual(['#2', '#1']);
    expect(page.next).toBeNull();
    const listed = new URL(calls[0]?.url ?? '');
    expect(Object.fromEntries(listed.searchParams)).toMatchObject({
      state: 'open',
      q: 'tot',
      labels: 'bug',
      type: 'issues',
    });
    expect(calls[0]?.headers.authorization).toBe('token forgejo-token-1');

    const made = await tracker.create({ title: 'Third', body: '', labels: ['bug', 'missing'], assignees: [] });
    expect(made).toMatchObject({ key: '3', title: 'Third', labels: ['bug'] });
    expect(calls.at(-1)?.body).toEqual({ title: 'Third', body: '', labels: [7], assignees: [] });
  });

  it('turns the tracker’s refusals into the page’s errors', async () => {
    const { open } = await forgejo({
      'GET /api/v1/repos/acme/orders/issues/1': () => ({ status: 401, json: { message: 'bad token' } }),
      'GET /api/v1/repos/acme/orders/issues/2': () => ({ status: 404, json: { message: 'gone' } }),
      'GET /api/v1/repos/acme/orders/issues/3': () => ({ status: 429, json: {} }),
      'GET /api/v1/repos/acme/orders/issues/4': () => ({ status: 500, json: { message: 'database is down' } }),
    });
    const tracker = await open();
    expect(await failure(tracker.get('1'))).toMatchObject({ status: 409, code: ErrorCode.TrackerNotSignedIn });
    expect(await failure(tracker.get('2'))).toMatchObject({ status: 404, code: ErrorCode.NotFound });
    expect(await failure(tracker.get('3'))).toMatchObject({ status: 429, code: ErrorCode.RateLimited });
    expect(await failure(tracker.get('4'))).toMatchObject({
      status: 502,
      code: ErrorCode.UpstreamFailed,
      message: 'Forgejo Issues answered 500: database is down',
    });
  });
});
