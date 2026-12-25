import { lookup } from 'node:dns';
import { type AddressInfo, connect, createServer, type LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';
import { isPrivateHost } from '@ops-console/shared';

/** Looks a name up for a connection, and fails when one of its addresses is local or private. */
const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, addresses) => {
    const refused = !error && addresses.some(({ address }) => isPrivateHost(address));
    done(refused ? new Error(`${host} is on this machine or its network`) : error, addresses);
  });

/**
 * A SOCKS5 proxy on this machine for a Chrome that may reach public addresses only. The proxy looks a name up itself and
 * connects to the address it checked, so a redirect, a WebSocket or a name whose address changes leads nowhere else.
 */
export async function startPublicProxy(): Promise<{ url: string; stop: () => void }> {
  const server = createServer((client) => {
    client.on('error', () => client.destroy());
    // Chrome sends the greeting and the request in one piece each, and writes every host as text.
    client.once('data', () => {
      client.write(Buffer.from([5, 0]));
      client.once('data', (request) => {
        const end = 5 + (request[4] ?? 0);
        const host = request.toString('latin1', 5, end);
        if (request[1] !== 1 || request[3] !== 3 || request.length !== end + 2 || isPrivateHost(host)) {
          client.destroy();
          return;
        }
        const target = connect({ host, port: request.readUInt16BE(end), lookup: publicLookup, autoSelectFamily: true });
        target.once('connect', () => client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])));
        pipeline(client, target, client, () => undefined);
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { url: `socks5://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => server.close() };
}
