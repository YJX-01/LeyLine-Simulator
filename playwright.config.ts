import { defineConfig } from '@playwright/test';
import { sourceFingerprint } from './tools/lib/catalog/source-fingerprint.mjs';

export default defineConfig({
  testDir: './tests/e2e/dev',
  tsconfig: './tests/e2e/playwright-runtime.json',
  metadata: { sourceFingerprint: sourceFingerprint() },
  outputDir: 'test-results/development',
  workers: 1,
  globalTimeout: 300000,
  timeout: 150000,
  expect: { timeout: 10000 },
  reporter: [['list'], ['json', { outputFile: 'artifacts/playwright/results.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:5174',
    headless: true,
    actionTimeout: 20000,
    navigationTimeout: 30000,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', channel: process.env.PLAYWRIGHT_CHANNEL } },
  ],
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174 --strictPort',
    cwd: './src/web',
    url: 'http://127.0.0.1:5174',
    timeout: 120000,
    reuseExistingServer: false,
  },
});
