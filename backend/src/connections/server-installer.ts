import { spawn } from 'node:child_process';
import type { ServerPackage } from '@ops-console/shared';
import { packagesBase } from '../mcp/launcher';
import { NpmPackages } from '../mcp/npm-packages';
import { maskSecrets } from '../secrets/secret-values';

export const SERVER_INSTALLER = Symbol('SERVER_INSTALLER');

/** Installs the package a Connection type's MCP Server starts from. Tests replace it with a scripted fake. */
export interface ServerInstaller {
  /** Whether the package is on this Mac, so a start needs no download. */
  installed(server: ServerPackage): Promise<boolean>;
  /** Installs the package, handing on each line the installer prints; rejects with the reason it failed. */
  install(server: ServerPackage, onLine: (line: string) => void): Promise<void>;
}

/** What to install when the runner itself is missing. */
const RUNNER_MISSING: Record<ServerPackage['runner'], string> = {
  npx: 'npm is not installed: brew install node',
  uvx: 'uv is not installed: brew install uv',
};

/** A uv install's longest wait; a stuck one fails rather than reading installing for ever. */
const UV_TIMEOUT_MS = 10 * 60_000;

/**
 * npm packages go into the console's own package folder, the one the Connection check and every run start them from.
 * A uv package is fetched into uv's cache by running `python` from the tool's environment, which starts no server.
 */
export class LocalServerInstaller implements ServerInstaller {
  constructor(private readonly packages = new NpmPackages(packagesBase())) {}

  async installed(server: ServerPackage): Promise<boolean> {
    if (server.runner === 'npx') return (await this.packages.installedVersion(server.package)) !== null;
    return uvx(['--offline', '--from', server.package, 'python', '-c', 'pass'], () => {}).then(
      () => true,
      () => false,
    );
  }

  async install(server: ServerPackage, onLine: (line: string) => void): Promise<void> {
    if (server.runner === 'uvx') {
      onLine(`uvx --from ${server.package}`);
      await uvx(['--from', server.package, 'python', '-c', 'pass'], onLine);
      return;
    }
    onLine(`npm install ${server.package}@latest`);
    try {
      onLine(`installed ${server.package} ${await this.packages.ensure(server.package)}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(RUNNER_MISSING.npx);
      throw new Error(lastLine(error instanceof Error ? error.message : String(error)));
    }
  }
}

/** The last line of an error that says something, such as npm's `npm error 404 Not Found`. */
function lastLine(text: string): string {
  // Masked before the cut, which could leave the first half of a secret.
  const lines = maskSecrets(text)
    .split('\n')
    .map((line) => line.trim());
  return (
    lines.findLast((line) => /\berr(or)?\b/i.test(line)) ??
    lines.findLast(Boolean) ??
    'the install failed'
  ).slice(0, 300);
}

function uvx(args: string[], onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('uvx', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: UV_TIMEOUT_MS });
    let said = '';
    const read = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        said = line.trim();
        onLine(said);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (error: NodeJS.ErrnoException) =>
      reject(new Error(error.code === 'ENOENT' ? RUNNER_MISSING.uvx : error.message)),
    );
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(said || `uvx exited with ${code}`))));
  });
}
