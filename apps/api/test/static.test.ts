import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from './helpers.ts';

describe('Task 15: static web serving and production security headers', () => {
  let distDir: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shareit-web-dist-'));
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
    await fs.writeFile(path.join(distDir, 'assets', 'app-123.js'), 'console.log("ok");');

    const built = await createTestApp({
      NODE_ENV: 'production',
      WEB_DIST: distDir,
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'https://fly.storage.tigris.dev',
      S3_BUCKET: 'shareit-test',
    });
    app = built.app;
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(distDir, { recursive: true, force: true });
  });

  it('serves index.html for page routes like /vault/abc with no-store', async () => {
    const res = await app.inject({ method: 'GET', url: '/vault/abc' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('SPA');
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('caches /assets/* for 1 year and returns 404 for missing /assets/*', async () => {
    const ok = await app.inject({ method: 'GET', url: '/assets/app-123.js' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toContain('max-age=31536000');

    const missing = await app.inject({ method: 'GET', url: '/assets/missing.js' });
    expect(missing.statusCode).toBe(404);
  });

  it('keeps JSON 404 for unknown /api/* routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/no-such-route' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: 'not_found', message: expect.any(String) },
    });
  });

  it('sets HSTS, Referrer-Policy, X-Content-Type-Options, and CSP in production', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    const csp = String(res.headers['content-security-policy'] ?? '');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain('https://fly.storage.tigris.dev');
  });
});
