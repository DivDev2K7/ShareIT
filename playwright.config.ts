import { defineConfig } from '@playwright/test';

const externalBaseUrl = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  use: {
    baseURL: externalBaseUrl || 'http://localhost:5173',
  },
  ...(externalBaseUrl
    ? {}
    : {
        webServer: [
          {
            command: 'node --env-file-if-exists=.env apps/api/src/server.ts',
            url: 'http://127.0.0.1:3000/api/health',
            reuseExistingServer: !process.env.CI,
            timeout: 60_000,
          },
          {
            command: 'npm --workspace=@shareit/web run dev',
            url: 'http://localhost:5173',
            reuseExistingServer: !process.env.CI,
            timeout: 60_000,
          },
        ],
      }),
});
