import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_ENV } from './helpers.ts';
import { loadConfig } from '../src/config.ts';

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
});
