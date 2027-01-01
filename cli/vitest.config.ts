import { defineConfig } from 'vitest/config';

/** The longest one test may take; a busy machine sets a longer one, by the name the backend's tests read. */
const limit = Number(process.env.OPS_CONSOLE_TEST_TIMEOUT_MS) || 120_000;

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // The longest install, start and update the real console, which takes close to a minute beside the other files.
    testTimeout: limit,
    hookTimeout: limit,
  },
});
