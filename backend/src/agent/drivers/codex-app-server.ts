import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { StdioRpc } from './stdio-rpc';

/** What starts the Codex CLI: a program and the arguments that come before `app-server`. */
export type CodexCommand = { command: string; args: string[] };

/** The platform package each Mac and Linux build of `@openai/codex` ships its binary in, by target triple. */
const PLATFORMS: Record<string, { triple: string; pkg: string }> = {
  'darwin-arm64': { triple: 'aarch64-apple-darwin', pkg: '@openai/codex-darwin-arm64' },
  'darwin-x64': { triple: 'x86_64-apple-darwin', pkg: '@openai/codex-darwin-x64' },
  'linux-arm64': { triple: 'aarch64-unknown-linux-musl', pkg: '@openai/codex-linux-arm64' },
  'linux-x64': { triple: 'x86_64-unknown-linux-musl', pkg: '@openai/codex-linux-x64' },
};

/**
 * The pinned Codex CLI's binary, found as `@openai/codex` finds it: its platform package's
 * `vendor/<triple>/bin/codex`, resolved from the main package, which lists the platform packages as its own.
 */
export function pinnedCodex(): CodexCommand {
  const platform = PLATFORMS[`${process.platform}-${process.arch}`];
  if (!platform) throw new Error(`Codex does not run on ${process.platform} ${process.arch}`);
  const main = createRequire(import.meta.url).resolve('@openai/codex/package.json');
  const vendor = path.dirname(createRequire(main).resolve(`${platform.pkg}/package.json`));
  return { command: path.join(vendor, 'vendor', platform.triple, 'bin', 'codex'), args: [] };
}

export { RpcError as CodexRpcError, type ServerRequestHandler } from './stdio-rpc';

/** A `codex app-server` process: Codex's JSON-RPC, whose messages carry no `jsonrpc` field. */
export class CodexAppServer extends StdioRpc {
  /** Starts `codex app-server` with `CODEX_HOME` at `home` and each `-c key=value` in `config`. */
  static start(launch: CodexCommand, home: string, config: string[], env: Record<string, string> = {}): CodexAppServer {
    const args = [...launch.args, ...config.flatMap((entry) => ['-c', entry]), 'app-server'];
    return StdioRpc.spawn(launch.command, args, { ...env, CODEX_HOME: home }, 'the Codex app-server', false);
  }
}

/** The Codex home every run shares, under the data folder: its threads, so a thread resumes on any ChatGPT account. */
export async function codexHome(dataDir: string): Promise<string> {
  const home = path.join(dataDir, 'codex-home');
  await mkdir(home, { recursive: true, mode: 0o700 });
  return home;
}

/** The app-server keeps the tokens the console hands it in memory only. */
export const EPHEMERAL_AUTH = 'cli_auth_credentials_store="ephemeral"';

/** The tokens of a ChatGPT account the console signed in. */
export type ChatgptTokens = { accessToken: string; accountId: string; plan: string | null };

/** The handshake every connection opens with; with `tokens`, the app-server then runs as that ChatGPT account. */
export async function openSession(server: CodexAppServer, tokens: ChatgptTokens | null): Promise<void> {
  await server.request('initialize', {
    clientInfo: { name: 'ops-console', title: 'Ops Console', version: '1' },
    capabilities: { experimentalApi: true },
  });
  server.notify('initialized');
  if (tokens === null) return;
  await server.request('account/login/start', {
    type: 'chatgptAuthTokens',
    accessToken: tokens.accessToken,
    chatgptAccountId: tokens.accountId,
    chatgptPlanType: tokens.plan,
  });
}
