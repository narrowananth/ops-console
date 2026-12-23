import { DesktopAppAction, type DesktopUpdateState, ReleaseChannel, type WsEvent } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WsHub } from '../src/common/ws-hub';
import { DesktopAppReports } from '../src/desktop-app/desktop-app.service';
import { startTestDaemon, type TestDaemon } from './helpers';

const state = (patch: Partial<DesktopUpdateState> = {}): DesktopUpdateState => ({
  version: '3.2.0',
  channel: ReleaseChannel.Stable,
  status: 'available',
  available_version: '3.3.0',
  progress: null,
  blocker: null,
  error: null,
  error_context: null,
  managed: null,
  allow_nightly: true,
  not_applied_version: null,
  release_notes: null,
  ...patch,
});

const running: TestDaemon[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startTestDaemon();
  running.push(daemon);
  return daemon;
}

const local = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });

describe('Desktop app report', () => {
  it('reads null until the app reports, then its state; a request rides the next report once', async () => {
    const daemon = await start();
    expect((await request(daemon.url).get('/api/desktop-app').set(local(daemon))).body).toEqual({ data: null });
    const absent = await request(daemon.url)
      .post('/api/desktop-app/requests')
      .set(local(daemon))
      .send({ action: 'check' });
    expect(absent.status).toBe(409);
    expect(absent.body.error.code).toBe('desktop_app_absent');

    const first = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state: state() });
    expect(first.body).toEqual({ data: { actions: [] } });
    const read = await request(daemon.url).get('/api/desktop-app').set(local(daemon));
    expect(read.body.data.state).toEqual(state());
    expect(typeof read.body.data.seen_at).toBe('string');

    for (const action of ['download', 'download', 'install']) {
      const asked = await request(daemon.url).post('/api/desktop-app/requests').set(local(daemon)).send({ action });
      expect(asked.status).toBe(202);
    }
    const next = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state: state() });
    expect(next.body.data.actions).toEqual(['download', 'install']);
    const after = await request(daemon.url).put('/api/desktop-app').set(local(daemon)).send({ state: state() });
    expect(after.body.data.actions).toEqual([]);

    const bad = await request(daemon.url).post('/api/desktop-app/requests').set(local(daemon)).send({ action: 'rm' });
    expect(bad.status).toBe(400);
  });
});

describe('DesktopAppReports', () => {
  it('fires desktop_app.changed when the state moves and when the app stops reporting', () => {
    vi.useFakeTimers();
    const events: WsEvent[] = [];
    const reports = new DesktopAppReports({ publish: (event: WsEvent) => events.push(event) } as unknown as WsHub);
    reports.report(state());
    reports.report(state());
    reports.report(state({ status: 'downloading', progress: 10 }));
    expect(events.map((event) => event.event === 'desktop_app.changed' && event.data.app?.state.status)).toEqual([
      'available',
      'downloading',
    ]);
    reports.request(DesktopAppAction.Check);
    vi.advanceTimersByTime(15_001);
    expect(events.at(-1)).toMatchObject({ event: 'desktop_app.changed', data: { app: null } });
    expect(reports.current()).toBeNull();
    expect(() => reports.request(DesktopAppAction.Check)).toThrow(/No Desktop app/);
    // A request left when the app went away is not answered to a later app.
    expect(reports.report(state())).toEqual([]);
    reports.onModuleDestroy();
  });
});
