import { DESKTOP_APP_REPORT_MS, DesktopAppAction, type DesktopUpdateState, ReleaseChannel } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { UpdateReporter } from '../src/update-report';

const state: DesktopUpdateState = {
  version: '3.2.0',
  channel: ReleaseChannel.Stable,
  status: 'available',
  available_version: '3.3.0',
  progress: null,
  blocker: null,
  error: null,
  error_context: null,
  managed: null,
  allow_nightly: false,
  not_applied_version: null,
  release_notes: null,
};

function harness(answers: DesktopAppAction[][] = []) {
  const sent: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
  const acted: DesktopAppAction[] = [];
  const log: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  let failWith: number | null = null;
  const reporter = new UpdateReporter({
    target: () => ({ url: 'http://127.0.0.1:4545', token: 'session-token' }),
    state: () => state,
    fetch: async (url, init) => {
      sent.push({ url, init });
      if (failWith !== null) return new Response('{}', { status: failWith });
      return Response.json({ data: { actions: answers.shift() ?? [] } });
    },
    act: (action) => acted.push(action),
    setTimer: (run, ms) => timers.push({ run, ms }),
    clearTimer: () => {},
    log: (line) => log.push(line),
  });
  return { reporter, sent, acted, log, timers, fail: (status: number | null) => (failWith = status) };
}

describe('reporting the update state to the daemon', () => {
  it('PUTs the state with the session token and runs each action asked once', async () => {
    const { reporter, sent, acted } = harness([[DesktopAppAction.Download, DesktopAppAction.Download]]);
    await reporter.send();
    expect(sent[0]?.url).toBe('http://127.0.0.1:4545/api/desktop-app');
    expect(sent[0]?.init.method).toBe('PUT');
    expect(sent[0]?.init.headers.Authorization).toBe('Bearer session-token');
    expect(JSON.parse(sent[0]?.init.body ?? '{}')).toEqual({ state });
    expect(acted).toEqual([DesktopAppAction.Download]);
  });

  it('reports every 5 seconds once started', async () => {
    const { reporter, timers, sent } = harness();
    reporter.start();
    expect(timers.at(-1)?.ms).toBe(DESKTOP_APP_REPORT_MS);
    await reporter.send();
    timers.at(-1)?.run();
    await reporter.send();
    expect(sent.length).toBeGreaterThanOrEqual(2);
  });

  it('sends a change made during a report right after it', async () => {
    const { reporter, sent } = harness();
    const first = reporter.send();
    reporter.changed();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(2);
  });

  it('logs a failing daemon once until a report gets through', async () => {
    const { reporter, log, fail } = harness();
    fail(404);
    await reporter.send();
    await reporter.send();
    expect(log).toEqual(['desktop update report failed: HTTP 404']);
    fail(null);
    await reporter.send();
    fail(500);
    await reporter.send();
    expect(log).toHaveLength(2);
  });
});
