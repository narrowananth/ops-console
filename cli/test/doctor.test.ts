import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Runtime } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type DoctorHost, runDoctor } from '../src/doctor';
import type { ServiceDiagnosis, ServiceManager } from '../src/service';
import { freePort } from './helpers';

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A data folder with a `state.db` in WAL mode, as the daemon keeps it; `freed` pages of rows written and deleted. */
async function dataFolder(freed = 0): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ops-console-doctor-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path.join(dir, 'state.db'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  db.exec("INSERT INTO settings VALUES ('kept', 'yes')");
  const insert = db.prepare('INSERT INTO settings VALUES (?, ?)');
  for (let at = 0; at < freed; at++) insert.run(`filler_${at}`, 'x'.repeat(4000));
  db.exec("DELETE FROM settings WHERE key LIKE 'filler_%'");
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return dir;
}

/** launchd, systemd or Task Scheduler as the doctor sees it; records what it was asked to do. */
class FakeService implements ServiceManager {
  readonly loadFailure = 'the fake could not load';
  calls: string[] = [];
  constructor(public diagnosis: ServiceDiagnosis = { manager: 'launchd', state: 'ok', detail: 'loaded' }) {}
  async load() {
    this.calls.push('load');
    return { ok: true, output: '' };
  }
  async restart() {
    this.calls.push('restart');
    return { ok: true, output: '' };
  }
  async unload() {
    this.calls.push('unload');
  }
  async remove() {
    this.calls.push('remove');
  }
  async diagnose() {
    return this.diagnosis;
  }
}

async function doctor(
  dataDir: string,
  flags: { dryRun?: boolean; fix?: boolean } = {},
  host: Partial<DoctorHost> = {},
): Promise<{ code: number; out: string; service: FakeService }> {
  const lines: string[] = [];
  const service = (host.service as FakeService | undefined) ?? new FakeService();
  const code = await runDoctor(
    {
      dataDir,
      port: await freePort(),
      service,
      runningDaemon: async () => null,
      out: (line) => lines.push(line),
      ask: null,
      lockWaitMs: 300,
      ...host,
    },
    { dryRun: flags.dryRun ?? false, fix: flags.fix ?? false },
  );
  return { code, out: lines.join('\n'), service };
}

const size = async (dir: string) => (await stat(path.join(dir, 'state.db'))).size;

describe('ops-console doctor', () => {
  it('prints a line per check and nothing to repair on a healthy machine', async () => {
    const dir = await dataFolder();
    const { code, out } = await doctor(dir);
    expect(code).toBe(0);
    expect(out).toMatch(/^Service +ok +loaded$/m);
    expect(out).toMatch(/^Data +ok +.*\(writable\)$/m);
    expect(out).toMatch(/^Database +ok +.*0 KiB reclaimable, integrity ok$/m);
    expect(out).toMatch(/^Disk +(ok|warn|fail) +.* free on the data folder's volume/m);
    expect(out).toMatch(/^Port +ok +\d+ is free$/m);
    expect(out).toContain('Nothing to repair.');
  });

  it('offers a reclaim, changes nothing on a dry run, and asks without a terminal for nothing', async () => {
    const dir = await dataFolder(200);
    const before = await size(dir);
    const dry = await doctor(dir, { dryRun: true, fix: true });
    expect(dry.out).toMatch(/Reclaim database space\n {2}Returns .* of unused space to disk/);
    expect(dry.out).not.toContain('(recommended)');
    expect(dry.out).toContain('Dry run: nothing changed.');
    const silent = await doctor(dir);
    expect(silent.out).toContain('Run in a terminal to choose repairs, or pass --fix for the recommended ones.');
    // Under 1 GiB reclaimable the reclaim is not recommended, so --fix leaves it.
    const fixed = await doctor(dir, { fix: true });
    expect(fixed.out).toContain('No recommended repairs; nothing changed.');
    expect(await size(dir)).toBe(before);
  });

  it('reclaims when chosen, stopping the daemon the service manager runs and starting it again', async () => {
    const dir = await dataFolder(200);
    const before = await size(dir);
    const running = { pid: 1, port: 1, version: '2.2.0', token: 't' } as Runtime;
    const { code, out, service } = await doctor(dir, {}, { ask: async () => true, runningDaemon: async () => running });
    expect(code).toBe(0);
    expect(out).toMatch(/\[0:0\d\] Rewriting the database file/);
    expect(out).toMatch(/Done in 0:0\d: .* -> .*\./);
    expect(service.calls).toEqual(['unload', 'load']);
    expect(await size(dir)).toBeLessThan(before);
    const db = new DatabaseSync(path.join(dir, 'state.db'), { readOnly: true });
    expect(db.prepare('SELECT value FROM settings').all()).toEqual([{ value: 'yes' }]);
    db.close();
  });

  it('leaves a daemon the service manager did not start alone, and stops', async () => {
    const dir = await dataFolder(200);
    await writeFile(path.join(dir, 'daemon.lock'), String(process.pid));
    const { code, out, service } = await doctor(dir, {}, { ask: async () => true });
    expect(code).toBe(1);
    expect(out).toContain(
      `Stop Ops Console process ${process.pid}, which the service manager did not start, before repairing the database.`,
    );
    expect(service.calls).toEqual([]);
  });

  it('refuses while another program has the database open', async () => {
    const dir = await dataFolder(200);
    const holder = new DatabaseSync(path.join(dir, 'state.db'));
    holder.prepare('SELECT count(*) FROM settings').get();
    cleanups.push(() => holder.close());
    const { code, out } = await doctor(dir, {}, { ask: async () => true });
    expect(code).toBe(1);
    expect(out).toContain('Another program has the database open.');
  });

  it('fails a damaged database and offers no reclaim of it', async () => {
    const dir = await dataFolder(50);
    const handle = await open(path.join(dir, 'state.db'), 'r+');
    await handle.write(Buffer.alloc(4096, 0xab), 0, 4096, 4096);
    await handle.close();
    const { code, out } = await doctor(dir, { fix: true });
    expect(code).toBe(1);
    expect(out).toMatch(/^Database +fail +/m);
    expect(out).not.toContain('Reclaim database space');
  });

  it('fails a port another program holds', async () => {
    const dir = await dataFolder();
    const port = await freePort();
    const blocker: Server = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => blocker.close(resolve)));
    const { code, out } = await doctor(dir, {}, { port });
    expect(code).toBe(1);
    expect(out).toContain(`port ${port} is in use by another program, so ops-console start will fail`);
  });

  it('starts a service from another version again with --fix, and leaves a stopped one stopped', async () => {
    const dir = await dataFolder();
    const pending = new FakeService({ manager: 'systemd', state: 'restart-pending', detail: 'from another version' });
    const fixed = await doctor(dir, { fix: true }, { service: pending });
    expect(fixed.out).toMatch(/^Service +warn +restart-pending: from another version$/m);
    expect(fixed.out).toContain('Start the service again (recommended)');
    expect(pending.calls).toEqual(['load']);

    const stopped = new FakeService({ manager: 'systemd', state: 'service-stopped', detail: 'not running' });
    await doctor(dir, { fix: true }, { service: stopped });
    expect(stopped.calls).toEqual([]);

    const linger = new FakeService({ manager: 'systemd', state: 'linger-disabled', detail: 'run sudo loginctl' });
    const lingering = await doctor(dir, { fix: true }, { service: linger });
    expect(lingering.out).toContain('Nothing to repair.');
  });

  it('says a data folder not made yet is fine to start from', async () => {
    const dir = path.join(await dataFolder(), 'not-yet');
    const { code, out } = await doctor(dir);
    expect(code).toBe(0);
    expect(out).toMatch(/^Data +warn +.*does not exist yet; ops-console start makes it$/m);
    expect(out).toMatch(/^Database +warn +/m);
  });

  it('warns about names service.env cannot set', async () => {
    const dir = await dataFolder();
    const { code, out } = await doctor(dir, {}, { serviceEnvIgnored: ['PATH'] });
    expect(code).toBe(0);
    expect(out).toMatch(/^Env +warn +service\.env ignores PATH: /m);
  });
});
