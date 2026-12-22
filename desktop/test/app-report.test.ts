import { DesktopAppAction, type DesktopUpdateState, ReleaseChannel } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { AppReport } from '../src/app-report';

const state: DesktopUpdateState = {
  version: '3.2.0',
  channel: ReleaseChannel.Stable,
  status: 'downloaded',
  available_version: '3.3.0',
  progress: 100,
  blocker: null,
  error: null,
  error_context: null,
  managed: null,
  allow_nightly: true,
  not_applied_version: null,
  release_notes: null,
};

function harness(answer: () => Promise<Response>) {
  const sent: { url: string; init: RequestInit }[] = [];
  const acted: DesktopAppAction[] = [];
  let tick: (() => void) | null = null;
  const report = new AppReport({
    console: () => ({ origin: 'http://127.0.0.1:4545', token: 'tok' }),
    fetch: (url, init) => {
      sent.push({ url, init });
      return answer();
    },
    state: () => state,
    act: (action) => acted.push(action),
    setInterval: (run) => {
      tick = run;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
    log: () => undefined,
  });
  return { report, sent, acted, tick: () => tick?.() };
}

const json = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));

describe('the Desktop app report', () => {
  it('PUTs its state with the session token and runs what was asked, an install last', async () => {
    const h = harness(() => json({ actions: ['install', 'check'] }));
    await h.report.send();
    expect(h.sent[0]?.url).toBe('http://127.0.0.1:4545/api/desktop-app');
    expect(h.sent[0]?.init.method).toBe('PUT');
    expect((h.sent[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer tok');
    expect(JSON.parse(String(h.sent[0]?.init.body))).toEqual({ state });
    expect(h.acted).toEqual([DesktopAppAction.Check, DesktopAppAction.Install]);
  });

  it('reports on its cadence until stopped, and a refused or failed report runs nothing', async () => {
    const h = harness(() => Promise.resolve(new Response('{}', { status: 404 })));
    h.report.start();
    h.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.sent.length).toBeGreaterThanOrEqual(2);
    expect(h.acted).toEqual([]);
    h.report.stop();
    const failing = harness(() => Promise.reject(new Error('down')));
    await failing.report.send();
    expect(failing.acted).toEqual([]);
  });
});
