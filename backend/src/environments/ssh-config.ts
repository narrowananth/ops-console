import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SshConfigHost } from '@ops-console/shared';

/** `Include` may nest this deep, as OpenSSH allows; deeper, or a file that includes itself, is not read again. */
const MAX_INCLUDE_DEPTH = 16;

export type ReadConfigFile = (file: string) => Promise<string | null>;
export type ListConfigFiles = (pattern: string) => Promise<string[]>;

/** Expands `~` and a path relative to `~/.ssh`, as `Include` reads them. */
function includePath(raw: string, home: string): string {
  if (raw.startsWith('~/') || raw === '~') return path.join(home, raw.slice(1));
  return path.isAbsolute(raw) ? raw : path.join(home, '.ssh', raw);
}

/** A glob with `*` and `?` in its last part only, as `Include ~/.ssh/config.d/*` is written. */
export async function listGlob(pattern: string): Promise<string[]> {
  const dir = path.dirname(pattern);
  const base = path.basename(pattern);
  if (!/[*?]/.test(base)) return [pattern];
  const matcher = new RegExp(
    `^${base
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );
  const names = await readdir(dir).catch(() => [] as string[]);
  return names
    .filter((name) => matcher.test(name))
    .sort()
    .map((name) => path.join(dir, name));
}

/**
 * The hosts `~/.ssh/config` names, `Include`d files read in place. Wildcard patterns (`Host *`, `Host *.example.com`) and
 * negations are not hosts to pick. Each alias keeps the first HostName, User and Port given for it, as `ssh` does.
 */
export async function sshConfigHosts(
  options: { home?: string; read?: ReadConfigFile; list?: ListConfigFiles } = {},
): Promise<SshConfigHost[]> {
  const home = options.home ?? homedir();
  const read = options.read ?? ((file: string) => readFile(file, 'utf8').catch(() => null));
  const list = options.list ?? listGlob;
  const hosts = new Map<string, SshConfigHost>();
  const reading = new Set<string>();

  const walk = async (file: string, depth: number): Promise<void> => {
    if (depth > MAX_INCLUDE_DEPTH || reading.has(file)) return;
    const text = await read(file);
    if (text === null) return;
    reading.add(file);
    let current: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) continue;
      const match = /^(\S+?)\s*(?:=\s*|\s+)(.+)$/.exec(line);
      if (!match) continue;
      const key = (match[1] ?? '').toLowerCase();
      const value = (match[2] ?? '').trim().replace(/^"(.*)"$/, '$1');
      if (key === 'include') {
        for (const one of value.split(/\s+/)) {
          for (const found of await list(includePath(one, home))) await walk(found, depth + 1);
        }
        continue;
      }
      if (key === 'host') {
        current = value.split(/\s+/).filter((alias) => !/[*?!]/.test(alias));
        for (const alias of current) {
          if (!hosts.has(alias)) hosts.set(alias, { alias, hostname: null, user: null, port: null });
        }
        continue;
      }
      if (key === 'match') {
        current = [];
        continue;
      }
      for (const alias of current) {
        const host = hosts.get(alias);
        if (!host) continue;
        if (key === 'hostname' && host.hostname === null) host.hostname = value;
        if (key === 'user' && host.user === null) host.user = value;
        if (key === 'port' && host.port === null) host.port = Number.parseInt(value, 10) || null;
      }
    }
    reading.delete(file);
  };

  await walk(path.join(home, '.ssh', 'config'), 0);
  return [...hosts.values()].sort((a, b) => a.alias.localeCompare(b.alias));
}
