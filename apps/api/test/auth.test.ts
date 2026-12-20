import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from './helpers.ts';
import { createDb } from '../src/db/client.ts';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { TEST_ENV } from './helpers.ts';

describe('Task 2: database and accounts', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const built = await createTestApp();
    app = built.app;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    const { db, pool } = createDb(TEST_ENV.DATABASE_URL!);
    await db.execute(sql`TRUNCATE TABLE download_events, transfers, users CASCADE`);
    await pool.end();

    const redis = new Redis(TEST_ENV.REDIS_URL!);
    await redis.flushdb();
    await redis.quit();
  });

  it('signup returns 201 and sets HttpOnly, SameSite=Lax cookie (and Secure in production)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'alice@example.com', password: 'correct-horse-battery' },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toEqual({ id: expect.any(String), email: 'alice@example.com' });

    const setCookie = res.headers['set-cookie'];
    const cookieStr = Array.isArray(setCookie) ? setCookie.join('; ') : String(setCookie ?? '');
    expect(cookieStr).toContain('HttpOnly');
    expect(cookieStr).toContain('SameSite=Lax');
    expect(cookieStr).not.toContain('Secure');

    const { app: prodApp } = await createTestApp({ NODE_ENV: 'production' });
    try {
      const prodRes = await prodApp.inject({
        method: 'POST',
        url: '/api/auth/signup',
        payload: { email: 'bob@example.com', password: 'correct-horse-battery' },
      });
      expect(prodRes.statusCode).toBe(201);
      const prodCookie = prodRes.headers['set-cookie'];
      const prodCookieStr = Array.isArray(prodCookie)
        ? prodCookie.join('; ')
        : String(prodCookie ?? '');
      expect(prodCookieStr).toContain('HttpOnly');
      expect(prodCookieStr).toContain('SameSite=Lax');
      expect(prodCookieStr).toContain('Secure');
    } finally {
      await prodApp.close();
    }
  });

  it('normalizes email so " A@B.com " and "a@b.com" are the same account (409 on duplicate)', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: ' A@B.com ', password: 'correct-horse-battery' },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().email).toBe('a@b.com');

    const second = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'a@b.com', password: 'another-long-password' },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({
      error: { code: expect.any(String), message: expect.any(String) },
    });
  });

  it('rejects passwords under 10 or over 128 characters with 400', async () => {
    const shortRes = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'short@example.com', password: '123456789' },
    });
    expect(shortRes.statusCode).toBe(400);

    const longRes = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'long@example.com', password: 'a'.repeat(129) },
    });
    expect(longRes.statusCode).toBe(400);
  });

  it('returns 401 with identical body for wrong password and unknown email', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'user@example.com', password: 'correct-horse-battery' },
    });

    const wrongPw = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'user@example.com', password: 'wrong-password-123' },
    });
    const unknownEmail = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'nobody@example.com', password: 'wrong-password-123' },
    });

    expect(wrongPw.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPw.json()).toEqual(unknownEmail.json());
  });

  it('invalidates the session cookie on logout', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'logout@example.com', password: 'correct-horse-battery' },
    });
    const cookieHeader = String(signup.headers['set-cookie']).split(';')[0]!;

    const meBefore = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieHeader },
    });
    expect(meBefore.statusCode).toBe(200);

    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookieHeader },
    });
    expect(logout.statusCode).toBe(204);

    const meAfter = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieHeader },
    });
    expect(meAfter.statusCode).toBe(401);
  });

  it('rate limits login: 11th login in 15 minutes for one IP and email gets 429', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'ratelimit@example.com', password: 'correct-horse-battery' },
    });

    for (let i = 0; i < 10; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'ratelimit@example.com', password: 'wrong-password-123' },
      });
      expect(res.statusCode).toBe(401);
    }

    const eleventh = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ratelimit@example.com', password: 'wrong-password-123' },
    });
    expect(eleventh.statusCode).toBe(429);
  });

  it('rejects a POST whose Origin header differs from APP_ORIGIN with 403', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://evil.example.com' },
      payload: { email: 'a@b.com', password: 'correct-horse-battery' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('rate limits login by IP across different emails: 101st login gets 429', async () => {
    for (let i = 0; i < 100; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: `user${i}@example.com`, password: 'wrong-password-123' },
      });
      expect(res.statusCode).toBe(401);
    }

    const res101 = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'user100@example.com', password: 'wrong-password-123' },
    });
    expect(res101.statusCode).toBe(429);
  });

  it('never logs password hashes or emails when a database insert fails', async () => {
    const chunks: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });

    const { app: loggedApp } = await createTestApp({}, { loggerStream: logStream });
    const { db, pool } = createDb(TEST_ENV.DATABASE_URL!);
    try {
      await db.execute(
        sql`ALTER TABLE users ADD CONSTRAINT fail_leak_insert CHECK (email <> 'leak@example.com')`,
      );

      const res = await loggedApp.inject({
        method: 'POST',
        url: '/api/auth/signup',
        payload: { email: 'leak@example.com', password: 'correct-horse-battery' },
      });
      expect(res.statusCode).toBe(500);

      const logs = chunks.join('');
      expect(logs.length).toBeGreaterThan(0);
      expect(logs).not.toContain('$argon2');
      expect(logs).not.toContain('leak@example.com');
    } finally {
      await db.execute(sql`ALTER TABLE users DROP CONSTRAINT IF EXISTS fail_leak_insert`);
      await pool.end();
      await loggedApp.close();
    }
  });
});
