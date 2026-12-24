import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export type Trouble = 'drops' | 'stalls' | 'drops, no resume' | 'missing' | 'errors once';

/** Serves a release folder over HTTP, with trouble on the tarball or zip; `ranges` lists the Range header of each GET for it. */
export async function serve(release: string, trouble?: Trouble) {
  const ranges: (string | undefined)[] = [];
  const server = createServer(async (request, response) => {
    const name = path.basename(request.url ?? '');
    const body = await readFile(path.join(release, name));
    if (request.method === 'HEAD' || !/\.(tar\.gz|zip)$/.test(name)) {
      response.writeHead(200, { 'content-length': body.length }).end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    ranges.push(request.headers.range);
    const first = ranges.length === 1;
    if (trouble === 'missing') return void response.writeHead(404).end();
    if (trouble === 'errors once' && first) return void response.writeHead(503).end();
    const from =
      trouble === 'drops, no resume' ? 0 : Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(from ? 206 : 200, {
      'content-length': body.length - from,
      ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}),
    });
    if (trouble === 'stalls') return void response.write(body.subarray(from, from + 1000));
    if (trouble?.startsWith('drops') && first) {
      return void response.write(body.subarray(0, body.length / 2), () => setTimeout(() => response.destroy(), 200));
    }
    response.end(body.subarray(from));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    ranges,
    env: { OPS_CONSOLE_RELEASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
