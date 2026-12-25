import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';

/** The desktop app's identity check and the headers both sides use (`desktop/src/custom-frontend.ts`). */
const IDENTITY_PATH = '/@ops-console/desktop-frontend';
const CHALLENGE_HEADER = 'x-ops-console-desktop-frontend';
const KEY_HEADER = 'x-ops-console-frontend-key';
const PROOF_HEADER = 'x-ops-console-frontend-proof';

/** This checkout's key, kept under node_modules so it survives restarts of the dev server and never reaches git. */
function checkoutKey(root: string): KeyObject {
  const file = path.join(root, 'node_modules', '.ops-console', 'desktop-frontend-key.pem');
  try {
    return createPrivateKey(readFileSync(file, 'utf8'));
  } catch {
    const { privateKey } = generateKeyPairSync('ed25519');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    return privateKey;
  }
}

const proofText = (challenge: string, pathAndQuery: string, status: number, type: string, body: Buffer) =>
  [challenge, pathAndQuery, String(status), type, createHash('sha256').update(body).digest('hex')].join('\n');

/**
 * Lets the Ops Console desktop app use this dev server as a Custom frontend (View › Use Custom Frontend…): it proves
 * the checkout's identity, and signs each answer the app asks for, so a server on the LAN cannot be swapped. A browser,
 * which sends no challenge, sees no difference.
 */
export function desktopFrontend(): Plugin {
  let key: KeyObject;
  let publicKey: string;
  return {
    name: 'ops-console-desktop-frontend',
    apply: 'serve',
    configResolved(config) {
      key = checkoutKey(config.root);
      publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64url');
    },
    configureServer(server) {
      server.middlewares.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
        const challenge = request.headers[CHALLENGE_HEADER];
        if (typeof challenge !== 'string' || !/^[0-9a-f]{32}$/.test(challenge)) {
          next();
          return;
        }
        if (request.url === IDENTITY_PATH) {
          response.setHeader(KEY_HEADER, publicKey);
          response.setHeader(PROOF_HEADER, sign(null, Buffer.from(challenge), key).toString('base64url'));
          response.end();
          return;
        }
        // Holds the answer until it is whole, then signs it and sends it.
        const chunks: Buffer[] = [];
        const writeHead = response.writeHead;
        const write = response.write.bind(response);
        const end = response.end.bind(response);
        // Headers wait too: the signature goes among them.
        response.writeHead = ((status: number, ...rest: unknown[]) => {
          response.statusCode = status;
          const headers = rest.find((one) => typeof one === 'object' && one !== null) as
            | Record<string, string | number | string[]>
            | undefined;
          for (const [name, value] of Object.entries(headers ?? {})) response.setHeader(name, value);
          return response;
        }) as typeof response.writeHead;
        response.write = ((chunk: unknown) => {
          if (chunk) chunks.push(Buffer.from(chunk as Buffer));
          return true;
        }) as typeof response.write;
        response.end = ((chunk?: unknown) => {
          if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk as Buffer));
          const body = Buffer.concat(chunks);
          const type = String(response.getHeader('content-type') ?? '');
          const text = proofText(challenge, request.url ?? '/', response.statusCode, type, body);
          if (!response.headersSent) {
            response.setHeader(PROOF_HEADER, sign(null, Buffer.from(text), key).toString('base64url'));
            response.removeHeader('content-length');
            response.setHeader('content-length', body.byteLength);
          }
          // Node writes the status line and the headers through `writeHead`, on the first write.
          response.writeHead = writeHead;
          write(body);
          return end();
        }) as typeof response.end;
        next();
      });
    },
  };
}
