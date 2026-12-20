import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestApp, TEST_ENV } from './helpers.ts';
import { loadConfig } from '../src/config.ts';
import { createDb } from '../src/db/client.ts';

describe('Task 1: health and config', () => {
  it('GET /api/health returns 200 { ok: true }', async () => {
    const { app } = await createTestApp();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  it('fails startup when SIGNING_SECRET is missing, naming the variable', () => {
    const env = { ...TEST_ENV };
    delete env.SIGNING_SECRET;
    expect(() => loadConfig(env)).toThrow(/SIGNING_SECRET/);
  });

  it('returns 404 with { error: { code: "not_found", message } } for unknown routes', async () => {
    const { app } = await createTestApp();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: { code: 'not_found', message: expect.any(String) },
      });
    } finally {
      await app.close();
    }
  });

  it('survives a dropped database connection without crashing', async () => {
    const { app } = await createTestApp();
    const { db: adminDb, pool: adminPool } = createDb(TEST_ENV.DATABASE_URL!);
    try {
      // Warm up app's DB pool
      await app.db.execute(sql`SELECT 1`);

      // Terminate all other connections to shareit_test
      await adminDb.execute(
        sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'shareit_test' AND pid <> pg_backend_pid()`,
      );

      // Next request using app's DB pool should still succeed
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/signup',
        payload: { email: `resilient-${Date.now()}@example.com`, password: 'correct-horse-battery' },
      });
      expect(res.statusCode).toBe(201);
    } finally {
      await adminPool.end();
      await app.close();
    }
  });
});
