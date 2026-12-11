import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Listener, LocalToolsHost } from '../../src/machine/local-tools';
import { tempDir } from '../helpers';

/** A Mac with some tools: each name is an executable in a folder that is the whole PATH, and `answers` is what it prints. */
export async function mac(
  answers: Record<string, string | Error>,
  installed: string[],
  /** What Homebrew does for `brew <args>`: puts the tool on the PATH, or throws. Waits for `gate` when given. */
  brew: (bin: string, args: string[]) => Promise<void> = async () => {},
  /** What `lsof` reports as listening; an Error is an `lsof` that fails. */
  listening: Listener[] | Error = [],
  /** The folders that stand in for Homebrew's nginx log folders; none by default. */
  nginxLogFolders: string[] = [],
) {
  const bin = await tempDir('local-tools-bin');
  await mkdir(bin, { recursive: true });
  for (const name of installed) {
    const file = path.join(bin, name);
    await writeFile(file, '#!/bin/sh\n');
    await chmod(file, 0o755);
  }
  const calls: string[] = [];
  /** The time each command was given, by `tool args`. */
  const limits: Record<string, number | undefined> = {};
  const brewed: string[][] = [];
  const host: LocalToolsHost = {
    loginPath: async () => bin,
    nginxLogFolders,
    brew: async (args) => {
      brewed.push(args);
      await brew(bin, args);
    },
    listeners: async () => {
      if (listening instanceof Error) throw listening;
      return listening;
    },
    exec: async (file, args, _env, timeoutMs) => {
      const key = `${path.basename(file)} ${args.join(' ')}`;
      calls.push(key);
      limits[key] = timeoutMs;
      const answer = answers[key];
      if (answer === undefined) throw new Error(`no answer for ${key}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { host, calls, limits, brewed, bin };
}
