import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { defineConfig } from 'vitest/config';

/** A whole number from the environment, for a CI job that wants a hang to fail sooner; `fallback` when unset. */
const fromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isInteger(value) && value >= 0 ? value : fallback;
};

/** What a Windows test run sets: the daemon and git then read back what the tests wrote, at the paths they wrote it. */
const windowsEnv = (): Record<string, string> => {
  // GitHub's runners name the temp folder by its short name (RUNNER~1); git and realpath give the long one back.
  const temp = realpathSync.native(tmpdir());
  return {
    TEMP: temp,
    TMP: temp,
    // Git for Windows turns LF into CRLF on checkout; the tests write LF and read back what they wrote.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.autocrlf',
    GIT_CONFIG_VALUE_0: 'false',
  };
};

const shared = {
  testTimeout: fromEnv('OPS_CONSOLE_TEST_TIMEOUT_MS', 60_000),
  // Vitest goes on to the next test when a hook runs out of time, and the hook, still running, stops that test's servers.
  hookTimeout: fromEnv('OPS_CONSOLE_TEST_TIMEOUT_MS', 60_000),
  // A slow runner fails one test once; a second attempt tells that from a real failure.
  retry: fromEnv('OPS_CONSOLE_TEST_RETRY', process.env.CI ? 1 : 0),
  env: {
    // Test Repos name a GitHub origin for its host and slug; git reaches only local remotes, never the network.
    GIT_ALLOW_PROTOCOL: 'file',
    // The console gives every agent run these, and a test run started by an agent must not pass them on to the daemon.
    NO_PROXY: '',
    no_proxy: '',
    ...(process.platform === 'win32' ? windowsEnv() : {}),
  },
};

// Each of these starts a real Chrome that draws and streams frames. Run side by side, or beside the whole suite, a
// runner's CPUs are short and a frame or a click arrives late, so they go one file at a time, after the rest.
const CHROME = ['test/browser*.test.ts', 'test/session-tools.test.ts'];
// Judges response times against a budget, which the rest of the suite beside it would slow past the limit.
const TIMED = ['test/perf-budget.test.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          ...shared,
          name: 'daemon',
          include: ['test/**/*.test.ts'],
          exclude: [...CHROME, ...TIMED],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          ...shared,
          name: 'alone',
          include: [...CHROME, ...TIMED],
          globalSetup: ['test/chrome-copy.setup.ts'],
          maxWorkers: 1,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
