import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // The longest install, start and update the real console, which takes close to a minute beside the other files.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
