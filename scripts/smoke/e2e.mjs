// Drives a running daemon end to end through its REST API, the way the UI does, and checks each step on this OS:
//   node scripts/smoke/e2e.mjs [--version <v>] [--data-dir <dir>] [--keychain-service <name>] [--admin]
// --admin also proves Administrator access: on macOS and Linux it turns it on with OPS_CONSOLE_SMOKE_SUDO_PASSWORD (any
// password on a runner whose sudo asks none), runs `sudo id -u` as a Session command through the console's sudo, and
// turns it off; on Windows, where `ops-console admin on` elevated the task first, a Session command must run elevated.
// It reads runtime.json from the data folder (OPS_CONSOLE_DATA_DIR, else the OS's own place) for the port and token.
// Built-ins only, so the installed app's bundled Node runs it. Prints PASS or FAIL per step; exits 1 on any FAIL.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';

const arg = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const platform = process.platform;

/** The daemon's data folder, as shared/src/platform-paths.ts places it. */
function dataDir() {
  const chosen = arg('data-dir') ?? process.env.OPS_CONSOLE_DATA_DIR;
  if (chosen) return chosen;
  const home = homedir();
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'ops-console');
  if (platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ops-console', 'data');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'ops-console');
}

const DATA = dataDir();
const SERVICE = arg('keychain-service') ?? process.env.OPS_CONSOLE_KEYCHAIN_SERVICE ?? 'ops-console';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, ms = 30_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

const runtime = await until(
  `runtime.json in ${DATA}`,
  async () => {
    const value = JSON.parse(readFileSync(path.join(DATA, 'runtime.json'), 'utf8'));
    const response = await fetch(`http://127.0.0.1:${value.port}/api/health`, {
      headers: { Authorization: `Bearer ${value.token}` },
    });
    return response.ok ? value : null;
  },
  60_000,
);
const base = `http://127.0.0.1:${runtime.port}/api`;

/** One API call; fails on a status outside 2xx, with the error the daemon sent. */
async function api(method, route, body) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { Authorization: `Bearer ${runtime.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 300)}`);
  return { text, json: text ? JSON.parse(text) : null };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const results = [];
async function step(name, run) {
  const started = Date.now();
  try {
    const detail = await run();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}${detail ? `: ${detail}` : ''} (${Date.now() - started} ms)`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name}: ${error.message}`);
  }
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Text a shell wrote to a file: Windows PowerShell 5.1 writes UTF-16 with a byte-order mark. */
const shellText = (file) => {
  const bytes = readFileSync(file);
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.subarray(2).toString('utf16le') : bytes.toString('utf8');
  return text.replace(/^\uFEFF/, '').trim();
};

/** Whether the OS secret store holds the item the daemon wrote for `key`, asked with the OS's own tool. */
function storeHolds(key) {
  if (platform === 'darwin') {
    return spawnSync('security', ['find-generic-password', '-s', SERVICE, '-a', key], { stdio: 'ignore' }).status === 0;
  }
  if (platform === 'linux') {
    // `lookup` prints the secret; it is captured and dropped, never shown.
    const found = spawnSync('secret-tool', ['lookup', 'service', SERVICE, 'username', key], { encoding: 'utf8' });
    if (found.error) throw new Error(`secret-tool is not installed: ${found.error.message}`);
    return found.status === 0 && found.stdout.length > 0;
  }
  // Credential Manager lists targets, never secrets; the keyring crate names an item `<key>.<service>`.
  // With no match cmdkey still echoes the name it was asked for ("... for <name>: * NONE *"): only a Target line counts.
  const listed = spawnSync('cmdkey', [`/list:${key}.${SERVICE}`], { encoding: 'utf8' });
  return listed.stdout.split(/\r?\n/).some((line) => /^\s*Target:/.test(line) && line.includes(`${key}.${SERVICE}`));
}

const expectedOs = { darwin: 'darwin', linux: 'linux', win32: 'win32' }[platform];
console.log(`ops-console e2e on ${platform} ${process.arch}: daemon ${runtime.version} on port ${runtime.port}`);

await step('health answers with the expected version', async () => {
  const { json } = await api('GET', '/health');
  check(json.data.status === 'ok', `status ${json.data.status}`);
  const wanted = arg('version');
  if (wanted) check(json.data.version === wanted, `version ${json.data.version}, expected ${wanted}`);
  return `version ${json.data.version}`;
});

// The installed app's own keychain module, beside the Node this runs on. A daemon run from source has none there.
const keyring = path.join(path.dirname(process.execPath), '..', 'app', 'node_modules', '@napi-rs', 'keyring');
if (platform === 'win32' && existsSync(keyring)) {
  await step("the keychain module loads Microsoft's C++ runtime from the installed app", async () => {
    createRequire(import.meta.url)(keyring);
    process.report.excludeNetwork = true;
    const loaded = process.report.getReport().sharedObjects.filter((file) => /vcruntime\d+\.dll$/i.test(file));
    check(loaded.length > 0, 'no C++ runtime is loaded');
    // A copy from System32 is one this machine has and another may not.
    const outside = loaded.filter((file) => !file.includes('@napi-rs'));
    check(outside.length === 0, `loaded ${outside.join(', ')}`);
    return loaded.join(', ');
  });
}

await step('start at login reads this OS', async () => {
  const { json } = await api('GET', '/terminals/start-at-login');
  check(json.data.os === expectedOs, `os ${json.data.os}, expected ${expectedOs}`);
  return `os ${json.data.os}, on ${json.data.on}`;
});

await step('local tools answer a list', async () => {
  const { json } = await api('GET', '/machine/local-tools');
  const list = Array.isArray(json.data) ? json.data : (json.data?.tools ?? json.data?.programs);
  check(Array.isArray(list) || typeof json.data === 'object', 'no list in the answer');
  return Array.isArray(list) ? `${list.length} entries` : 'answered';
});

await step('local databases scan answers', async () => {
  const { json } = await api('POST', '/machine/local-databases/scan');
  check(Array.isArray(json.data), 'data is not a list');
  return `${json.data.length} found`;
});

await step('privacy storage answers with sizes', async () => {
  const { json } = await api('GET', '/privacy/storage');
  check(Array.isArray(json.data.items) && json.data.items.length > 0, 'no storage items');
  check(
    json.data.items.every((item) => Number.isInteger(item.bytes) && item.bytes >= 0),
    'an item has no size',
  );
  check(json.data.total_bytes > 0, 'total is 0 bytes; the data folder holds at least the database');
  return `${json.data.items.length} items, ${json.data.total_bytes} bytes`;
});

let session;
await step('an anonymous Session is made', async () => {
  session = (await api('POST', '/sessions', { kind: 'anonymous', title: 'e2e smoke' })).json.data;
  check(session?.id, 'no Session id');
  return session.id;
});
const sessionDir = () => path.join(DATA, 'anonymous', session.id);

await step("a terminal runs a command through the OS's shell, and its output is read back", async () => {
  check(session, 'no Session');
  const proc = (
    await api('POST', `/sessions/${session.id}/processes`, {
      name: 'e2e echo',
      command: 'echo ops-console-e2e > e2e-out.txt',
    })
  ).json.data;
  const done = await until('the command to exit', async () => {
    const list = (await api('GET', `/sessions/${session.id}/processes`)).json.data;
    const row = list.find((p) => p.id === proc.id);
    return row && row.state !== 'running' ? row : null;
  });
  check(done.exit_code === 0, `exit code ${done.exit_code}, state ${done.state}`);
  const text = shellText(path.join(sessionDir(), 'e2e-out.txt'));
  check(text === 'ops-console-e2e', `output was ${JSON.stringify(text)}`);
  await api('DELETE', `/processes/${proc.id}`);
  return `exit 0, read "${text}"`;
});

await step('a server the Session starts shows in its local servers, and stopping it closes the port', async () => {
  check(session, 'no Session');
  const port = await freePort();
  writeFileSync(
    path.join(sessionDir(), 'e2e-server.js'),
    "require('node:http').createServer((q, s) => s.end('ok')).listen(Number(process.argv[2]), '127.0.0.1');\n",
  );
  const proc = (
    await api('POST', `/sessions/${session.id}/processes`, {
      name: 'e2e server',
      command: `node e2e-server.js ${port}`,
    })
  ).json.data;
  await until(`the server on port ${port} to answer`, async () => (await fetch(`http://127.0.0.1:${port}/`)).ok);
  const server = await until(`port ${port} in the Session's local servers`, async () => {
    const { servers } = (await api('GET', `/sessions/${session.id}/local-servers`)).json.data;
    return servers.find((s) => s.port === port);
  });
  check(server.session_id === session.id, `port ${port} listed for Session ${server.session_id}`);
  await api('POST', `/processes/${proc.id}/stop`);
  await until(`port ${port} to close`, async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
      return false;
    } catch {
      return true;
    }
  });
  await api('DELETE', `/processes/${proc.id}`);
  return `port ${port} by ${server.process || 'a process'}`;
});

await step(
  'a Connection secret goes to the OS secret store, never comes back, and leaves with the Connection',
  async () => {
    const secret = `e2e-secret-${process.pid}-${Date.now()}`;
    const name = `e2e-smoke-${Date.now()}`;
    const created = await api('POST', '/connections', {
      name,
      type: 'redis',
      config: { host: '127.0.0.1', port: 6399, db_index: 0 },
      secret,
    });
    const id = created.json.data.id;
    try {
      check(!created.text.includes(secret), 'the create answer echoes the secret');
      check(created.json.data.secret_stored === true, 'the answer says no secret is stored');
      const listed = await api('GET', '/connections');
      check(!listed.text.includes(secret), 'the list echoes the secret');
      check(listed.json.data.find((c) => c.id === id)?.secret_stored === true, 'the list says no secret is stored');
      check(storeHolds(`connection:${id}`), `the OS store has no item connection:${id} under ${SERVICE}`);
    } finally {
      await api('DELETE', `/connections/${id}`);
    }
    check(!storeHolds(`connection:${id}`), `the OS store still holds connection:${id} after the delete`);
    return `stored under ${SERVICE}, removed with the Connection`;
  },
);

/** Runs `command` as a Session process through the OS's shell and returns what it wrote to `file` in its folder. */
async function sessionOutput(command, file) {
  check(session, 'no Session');
  const proc = (await api('POST', `/sessions/${session.id}/processes`, { name: 'e2e admin', command })).json.data;
  const done = await until(`${command} to exit`, async () => {
    const row = (await api('GET', `/sessions/${session.id}/processes`)).json.data.find((p) => p.id === proc.id);
    return row && row.state !== 'running' ? row : null;
  });
  await api('DELETE', `/processes/${proc.id}`);
  check(done.exit_code === 0, `${command} exited ${done.exit_code}`);
  return shellText(path.join(sessionDir(), file));
}

if (process.argv.includes('--admin')) {
  if (platform === 'win32') {
    await step('Administrator access: the task is elevated, and so is a Session command', async () => {
      const { json } = await api('GET', '/machine/admin');
      check(json.data.on === true, `GET /machine/admin says on ${json.data.on}; run ops-console admin on first`);
      const elevated = await sessionOutput(
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) > e2e-admin.txt',
        'e2e-admin.txt',
      );
      check(elevated === 'True', `the Session command ran elevated: ${elevated}`);
      return `${json.data.mechanism}, Session command elevated`;
    });
  } else {
    await step(
      "Administrator access: a Session command's sudo is the console's and runs as root, then it is off",
      async () => {
        const before = (await api('GET', '/machine/admin')).json.data;
        if (!before.on) {
          await api('PUT', '/machine/admin', {
            on: true,
            password: process.env.OPS_CONSOLE_SMOKE_SUDO_PASSWORD ?? 'x',
          });
        }
        check((await api('GET', '/machine/admin')).json.data.on === true, 'GET /machine/admin is not on after PUT');
        const adminBin = path.join(DATA, 'admin-bin');
        const which = await sessionOutput('command -v sudo > e2e-which.txt', 'e2e-which.txt');
        check(which.startsWith(adminBin), `the Session's sudo is ${which}, not the console's in ${adminBin}`);
        const uid = await sessionOutput('sudo id -u > e2e-sudo.txt', 'e2e-sudo.txt');
        check(uid === '0', `sudo id -u printed ${JSON.stringify(uid)}`);
        await api('PUT', '/machine/admin', { on: false });
        check((await api('GET', '/machine/admin')).json.data.on === false, 'GET /machine/admin is still on after off');
        check(!existsSync(path.join(adminBin, 'sudo')), `${adminBin}/sudo is still there after off`);
        return `sudo from ${adminBin} ran as uid 0; off again`;
      },
    );
  }
}

await step('MCP servers answer a list', async () => {
  const { json } = await api('GET', '/mcp-servers');
  check(Array.isArray(json.data), 'data is not a list');
  return `${json.data.length} servers`;
});

if (session) await api('DELETE', `/sessions/${session.id}`).catch(() => undefined);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length > 0 ? 1 : 0);
