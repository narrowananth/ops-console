import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Listener, LocalToolsHost } from '../../src/machine/local-tools';
import { tempDir, writeProgram } from '../helpers';

/** A Mac with some tools: each name is an executable in a folder that is the whole PATH, and `answers` is what it prints. */
export async function mac(
  /** A function answers when the promise it returns settles, for a tool that is slow to answer. */
  answers: Record<string, string | Error | (() => Promise<string>)>,
  installed: string[],
  /** What Homebrew does for `brew <args>`: prints through `say`, puts the tool on the PATH, or throws. */
  brew: (bin: string, args: string[], say: (text: string) => void) => Promise<void> = async () => {},
  /** What `lsof` reports as listening; an Error is an `lsof` that fails. */
  listening: Listener[] | Error = [],
  /** The folders that stand in for Homebrew's nginx log folders; none by default. */
  nginxLogFolders: string[] = [],
) {
  const bin = await tempDir('local-tools-bin');
  await mkdir(bin, { recursive: true });
  for (const name of installed) {
    await writeProgram(path.join(bin, name), '#!/bin/sh\n');
  }
  const calls: string[] = [];
  /** The time each command was given, by `tool args`. */
  const limits: Record<string, number | undefined> = {};
  const brewed: string[][] = [];
  const host: LocalToolsHost = {
    loginPath: async () => bin,
    nginxLogFolders,
    platform: 'darwin',
    install: async (route, _env, onOutput) => {
      if (route.kind !== 'brew') throw new Error(`a Mac installs with Homebrew, not ${route.kind}`);
      brewed.push(route.args);
      await brew(bin, route.args, onOutput);
    },
    listeners: async () => {
      if (listening instanceof Error) throw listening;
      return listening;
    },
    exec: async (file, args, _env, timeoutMs) => {
      // Windows finds the `.cmd` that `writeProgram` puts beside each script.
      const key = `${path.basename(file).replace(/\.cmd$/, '')} ${args.join(' ')}`;
      calls.push(key);
      limits[key] = timeoutMs;
      const answer = answers[key];
      if (answer === undefined) throw new Error(`no answer for ${key}`);
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer() : answer;
    },
  };
  return { host, calls, limits, brewed, bin };
}
