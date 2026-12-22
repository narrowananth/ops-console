import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { isPrivateAddress, lanAddresses } from '../src/remote/networks';
import { parseSshEnabled, parseStatus, runBounded, TailscaleUnavailable } from '../src/remote/tailscale';
import { FakeTailscale } from './fakes/tailscale';
import { freePort, startTestDaemon, type TestDaemon, tempDir, writeProgram } from './helpers';

const running: TestDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const entry = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4', internal = false) => ({ address, family, internal });

describe('the lan Remote port', () => {
  it('serves only private, loopback, link-local and tailnet peers', () => {
    for (const address of [
      '10.1.2.3',
      '172.16.0.9',
      '172.31.255.1',
      '192.168.1.20',
      '127.0.0.1',
      '::ffff:192.168.1.20',
      '169.254.10.1',
      '100.100.1.1',
      '::1',
      'fd7a:115c:a1e0::1',
      'fe80::1',
    ])
      expect(isPrivateAddress(address), address).toBe(true);
    for (const address of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '::ffff:203.0.113.9', '2001:db8::1', ''])
      expect(isPrivateAddress(address), address).toBe(false);
  });

  it('offers only LAN addresses on the machine’s own interfaces, never Docker, VM or VPN ones', () => {
    const offered = lanAddresses({
      en0: [entry('192.168.1.20'), entry('fe80::1', 'IPv6')],
      lo0: [entry('127.0.0.1', 'IPv4', true)],
      docker0: [entry('172.17.0.1')],
      'br-3f2a': [entry('172.18.0.1')],
      vboxnet0: [entry('192.168.56.1')],
      utun3: [entry('10.8.0.2')],
      tailscale0: [entry('100.101.1.2')],
      'vEthernet (WSL)': [entry('172.20.0.1')],
      eth1: [entry('203.0.113.9'), entry('169.254.3.3')],
    });
    expect(offered).toEqual(['192.168.1.20']);
  });

  it('lists the tailnet name beside the LAN addresses, and warns of an exit node and Tailscale SSH', async () => {
    const tailscale = new FakeTailscale();
    tailscale.state = { ...tailscale.state, exitNode: { name: 'exit-box', online: true } };
    tailscale.ssh = true;
    const daemon = await startTestDaemon({ tailscale });
    running.push(daemon);
    const port = await freePort();
    const auth = { Authorization: `Bearer ${daemon.token}` };
    await request(daemon.url).put('/api/remote-access').set(auth).send({ mode: 'lan', port });
    let view = (await request(daemon.url).get('/api/remote-access').set(auth)).body.data;
    for (let i = 0; i < 50 && view.tailnet === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      view = (await request(daemon.url).get('/api/remote-access').set(auth)).body.data;
    }
    expect(view.addresses).toContain(`http://devbox.example-tailnet.ts.net:${port}`);
    expect(view.tailnet).toEqual({ exit_node: { name: 'exit-box', online: true }, ssh: true });

    // Tailscale gone: the LAN addresses stay, the tailnet entry goes.
    tailscale.installed = false;
    await request(daemon.url).put('/api/remote-access').set(auth).send({ mode: 'lan', port });
    for (let i = 0; i < 50 && view.tailnet !== null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      view = (await request(daemon.url).get('/api/remote-access').set(auth)).body.data;
    }
    expect(view.tailnet).toBeNull();
    expect(view.addresses).not.toContain(`http://devbox.example-tailnet.ts.net:${port}`);
  });
});

describe('the tailscale CLI', () => {
  it('names the exit node from the peer marked as one, and reads SSH from the prefs', () => {
    const status = parseStatus(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'devbox.example-tailnet.ts.net.' },
        ExitNodeStatus: { Online: false },
        Peer: { a: { DNSName: 'exit-box.example-tailnet.ts.net.', ExitNode: true } },
      }),
    );
    expect(status.exitNode).toEqual({ name: 'exit-box', online: false });
    expect(parseStatus(JSON.stringify({ BackendState: 'Running' })).exitNode).toBeNull();
    expect(parseStatus(JSON.stringify({ BackendState: 'NeedsLogin' }))).toMatchObject({
      running: false,
      signedOut: true,
    });
    expect(parseStatus(JSON.stringify({ BackendState: 'Stopped' }))).toMatchObject({
      running: false,
      signedOut: false,
    });
    expect(parseSshEnabled('{"RunSSH":true,"WantRunning":true}')).toBe(true);
    expect(parseSshEnabled('{"RunSSH":true,"WantRunning":false}')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('kills a CLI that ignores SIGTERM once its time is up', async () => {
    const dir = await tempDir();
    const stuck = await writeProgram(path.join(dir, 'tailscale'), "#!/bin/sh\ntrap '' TERM\nsleep 30\n");
    const started = Date.now();
    await expect(runBounded(stuck, ['status'], 200)).rejects.toBeInstanceOf(TailscaleUnavailable);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
