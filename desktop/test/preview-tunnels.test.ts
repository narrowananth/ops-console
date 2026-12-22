import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { PreviewTunnels, tunnelSocketUrl } from '../src/preview-tunnels';

describe('the Preview tunnel on a Paired device', () => {
  it('opens the socket on the console’s own scheme and host', () => {
    expect(tunnelSocketUrl('https://console.example.com:8443', 5173)).toBe(
      'wss://console.example.com:8443/preview-tunnel/5173',
    );
    expect(tunnelSocketUrl('http://192.0.2.10:4546', 3000)).toBe('ws://192.0.2.10:4546/preview-tunnel/3000');
  });

  it('takes the same port when free, another when not, and reuses an open tunnel', async () => {
    const busy = createServer();
    busy.listen(0, '127.0.0.1');
    await once(busy, 'listening');
    const taken = (busy.address() as AddressInfo).port;
    const tunnels = new PreviewTunnels();
    try {
      const local = await tunnels.open('http://192.0.2.10:4546', taken, async () => null);
      expect(local).not.toBe(taken);
      expect(await tunnels.open('http://192.0.2.10:4546', taken, async () => null)).toBe(local);
      // No ticket: the connection is closed, and nothing is dialled.
      const socket = connect(local, '127.0.0.1');
      await once(socket, 'close');
    } finally {
      tunnels.closeAll();
      busy.close();
    }
  });
});
