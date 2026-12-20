import { buildApp, type BuildAppOptions } from '../src/app.ts';
import { loadConfig, type Config } from '../src/config.ts';

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '0',
  DATABASE_URL: 'postgresql://shareit:shareit@127.0.0.1:5432/shareit_test',
  REDIS_URL: 'redis://127.0.0.1:6379/1',
  APP_ORIGIN: 'http://localhost:5173',
  SIGNING_SECRET: 'test-signing-secret-must-be-at-least-32-chars',
  STORAGE_DRIVER: 'local',
  LOCAL_STORAGE_DIR: './storage-data-test',
  TRUST_PROXY_HOPS: '0',
};

export function createTestConfig(overrides: Partial<Record<string, string | undefined>> = {}): Config {
  return loadConfig({ ...TEST_ENV, ...overrides });
}

export async function createTestApp(
  overrides: Partial<Record<string, string | undefined>> = {},
  options?: BuildAppOptions,
) {
  const config = createTestConfig(overrides);
  const app = await buildApp(config, options);
  return { app, config };
}
