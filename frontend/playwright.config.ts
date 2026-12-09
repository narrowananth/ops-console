import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// The global setup writes it once the daemon listens; workers inherit the path.
process.env.OC_E2E_STORAGE_FILE ??= path.join(tmpdir(), `ops-console-e2e-storage-${process.pid}.json`);

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  // A slow runner fails one test once; a second attempt tells that from a real failure. The list reporter marks a test that passed on retry as flaky.
  retries: process.env.CI ? 1 : 0,
  // On CI each failed test is also an annotation on the run and the pull request.
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  // Pages open at Large (100%), the size the specs measure at; the display-size spec sets its own.
  use: { trace: 'retain-on-failure', storageState: process.env.OC_E2E_STORAGE_FILE },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
