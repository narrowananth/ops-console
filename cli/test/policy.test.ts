import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { type LoadedPolicy, ManagedPolicyError, parsePolicyText, type Runtime } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { policyCommand, policyFingerprint } from '../src/policy';
import { tempDir } from './helpers';

const DOCUMENT = {
  schemaVersion: 1,
  organization: 'Example Corp',
  settings: { 'session_defaults.access_mode': { value: 'supervised', locked: true } },
  limits: { mcpClients: false },
};
const INSTALLED: LoadedPolicy = {
  source: '/etc/ops-console/policy.json',
  document: parsePolicyText(JSON.stringify(DOCUMENT), 'x'),
};

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

/** A daemon with the policy routes, reporting `fingerprint` as the policy it loaded and refusing `bad_key`. */
async function fakeDaemon(fingerprint: string | null): Promise<Runtime> {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const send = (data: unknown) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ data }));
      };
      if (request.url === '/api/policy/settings') return send([{ key: 'theme', default: 'system' }]);
      if (request.url === '/api/policy/check') {
        const bad = (JSON.parse(body) as { text: string }).text.includes('bad_key');
        return send({ ok: !bad, reason: bad ? 'settings.bad_key is not an Ops Console setting' : null });
      }
      send({
        managed: fingerprint !== null,
        organization: fingerprint === null ? null : 'Old Corp',
        support_url: null,
        source: fingerprint === null ? null : '/etc/ops-console/policy.json',
        fingerprint,
        locked_settings: [],
        limits: {
          max_access_mode: null,
          allowed_agents: null,
          locked_account_fields: {},
          remote_access_modes: null,
          require_approval: false,
          pairing_scopes: null,
          mcp_clients: true,
          otlp_export: true,
          worktree_layout_commands: true,
          updates: null,
        },
      });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { pid: 4242, port: address.port, version: '1.0.0', token: 't0ken', started_at: new Date().toISOString() };
}

async function run(
  args: string[],
  options: { installed?: () => LoadedPolicy | null; daemon?: Runtime | null } = {},
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await policyCommand(args, {
    installed: options.installed ?? (() => INSTALLED),
    daemon: async () => options.daemon ?? null,
    log: (text) => out.push(text),
    error: (text) => err.push(text),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('ops-console policy show', () => {
  it('prints the installed policy and says the daemon loaded it', async () => {
    const daemon = await fakeDaemon(policyFingerprint(INSTALLED.document));
    const result = await run(['show'], { daemon });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Managed by Example Corp (/etc/ops-console/policy.json');
    expect(result.out).toContain('session_defaults.access_mode = "supervised" (locked)');
    expect(result.out).toContain('"mcpClients": false');
    expect(result.out).toContain('The running daemon (pid 4242) loaded this policy.');
  });

  it('says to restart when the daemon runs an older policy', async () => {
    const result = await run(['show'], { daemon: await fakeDaemon('0123456789ab') });
    expect(result.out).toContain("loaded Old Corp's policy");
    expect(result.out).toContain('ops-console service restart');
  });

  it('names a machine without a policy, and a stopped daemon', async () => {
    const result = await run(['show'], { installed: () => null });
    expect(result.out).toContain('No managed policy on this machine.');
    expect(result.out).toContain('The daemon is not running.');
  });

  it('exits 1 with the reason for an installed policy the daemon would refuse', async () => {
    const result = await run(['show'], {
      installed: () => {
        throw new ManagedPolicyError('/etc/ops-console/policy.json', 'it is not valid JSON');
      },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('it is not valid JSON');
  });
});

describe('ops-console policy check', () => {
  async function draft(value: unknown): Promise<string> {
    const file = path.join(await tempDir(), 'policy.json');
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }

  it('accepts a valid draft, its managed settings checked by the running daemon', async () => {
    const result = await run(['check', await draft(DOCUMENT)], { daemon: await fakeDaemon(null) });
    expect(result).toMatchObject({ code: 0 });
    expect(result.out).toContain('This policy is valid.');
  });

  it('refuses an unknown key and names it', async () => {
    const result = await run(['check', await draft({ ...DOCUMENT, limits: { telemetry: false } })]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('unknown key telemetry');
  });

  it('refuses a managed setting the daemon does not know', async () => {
    const file = await draft({ ...DOCUMENT, settings: { bad_key: { value: 1, locked: true } } });
    const result = await run(['check', file], { daemon: await fakeDaemon(null) });
    expect(result.code).toBe(1);
    expect(result.err).toContain('settings.bad_key is not an Ops Console setting');
  });

  it('checks the format only while the daemon is stopped, and says so', async () => {
    const result = await run(['check', await draft(DOCUMENT)]);
    expect(result.code).toBe(0);
    expect(result.out).toContain('check again to check the managed settings too');
  });

  it('exits 1 for a file that is not there', async () => {
    const result = await run(['check', '/no/such/policy.json']);
    expect(result).toMatchObject({ code: 1, err: 'No policy file at /no/such/policy.json.' });
  });
});

describe('ops-console policy settings and templates', () => {
  it('lists the manageable settings with their defaults', async () => {
    const result = await run(['settings'], { daemon: await fakeDaemon(null) });
    expect(result.out).toBe('theme = "system"');
  });

  it('writes the ADMX, ADML and a profile holding the policy given', async () => {
    const folder = await tempDir();
    const policy = path.join(folder, 'policy.json');
    await writeFile(policy, JSON.stringify(DOCUMENT));
    const result = await run(['templates', path.join(folder, 'out'), '--policy', policy]);
    expect(result.code).toBe(0);
    expect(result.out.split('\n')).toHaveLength(3);
    expect(await readFile(path.join(folder, 'out/windows/OpsConsole.admx'), 'utf8')).toContain('<policyDefinitions');
    expect(await readFile(path.join(folder, 'out/windows/en-US/OpsConsole.adml'), 'utf8')).toContain('Ops Console');
    expect(await readFile(path.join(folder, 'out/macos/OpsConsole.mobileconfig'), 'utf8')).toContain('Example Corp');
  });

  it('prints usage for a command it does not know', async () => {
    expect((await run(['nope'])).code).toBe(2);
    expect((await run(['templates'])).code).toBe(2);
  });
});
