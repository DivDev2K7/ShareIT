import fs from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { createTestApp, TEST_ENV } from './helpers.ts';
import { createDb } from '../src/db/client.ts';
import { downloadEvents, transfers } from '../src/db/schema.ts';

async function signupUser(app: FastifyInstance, email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: 'correct-horse-battery' },
  });
  expect(res.statusCode).toBe(201);
  return {
    user: res.json() as { id: string; email: string },
    cookie: String(res.headers['set-cookie']).split(';')[0]!,
  };
}

async function createActiveTransfer(
  app: FastifyInstance,
  cookie: string,
  options: { maxDownloads?: number; expirySeconds?: number; passkey?: string } = {},
) {
  const payload = Buffer.from('cipher-payload-bytes-0123456789');
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/transfers',
    headers: { cookie },
    payload: {
      sizeBytes: payload.length,
      encryptedMeta: 'enc-meta-123',
      expirySeconds: options.expirySeconds ?? 3600,
      maxDownloads: options.maxDownloads ?? 3,
      ...(options.passkey ? { passkey: options.passkey } : {}),
    },
  });
  expect(createRes.statusCode).toBe(201);
  const created = createRes.json() as { id: string; shareToken: string; uploadUrl: string };

  const putRes = await app.inject({
    method: 'PUT',
    url: created.uploadUrl,
    headers: { 'content-type': 'application/octet-stream' },
    payload,
  });
  expect(putRes.statusCode).toBe(200);

  const compRes = await app.inject({
    method: 'POST',
    url: `/api/transfers/${created.id}/complete`,
    headers: { cookie },
  });
  expect(compRes.statusCode).toBe(200);
  return created;
}

describe('Task 5: vault unlock and download', () => {
  let app: FastifyInstance;
  let storageDir: string;

  beforeAll(async () => {
    const built = await createTestApp();
    app = built.app;
    storageDir = built.config.LOCAL_STORAGE_DIR;
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const { db, pool } = createDb(TEST_ENV.DATABASE_URL!);
    await db.execute(sql`TRUNCATE TABLE download_events, transfers, users CASCADE`);
    await pool.end();

    const redis = new Redis(TEST_ENV.REDIS_URL!);
    await redis.flushdb();
    await redis.quit();
  });

  it('returns 404 with identical body for unknown, expired, used-up, and deleted tokens', async () => {
    const { cookie } = await signupUser(app, 'vault404@example.com');

    // Expired
    const expired = await createActiveTransfer(app, cookie);
    await app.db
      .update(transfers)
      .set({ expiresAt: new Date(Date.now() - 10_000) })
      .where(eq(transfers.id, expired.id));

    // Used up
    const usedUp = await createActiveTransfer(app, cookie, { maxDownloads: 1 });
    await app.db
      .update(transfers)
      .set({ downloadsLeft: 0 })
      .where(eq(transfers.id, usedUp.id));

    // Deleted
    const deleted = await createActiveTransfer(app, cookie);
    await app.inject({
      method: 'DELETE',
      url: `/api/transfers/${deleted.id}`,
      headers: { cookie },
    });

    const tokens = ['nonexistent-token-xyz', expired.shareToken, usedUp.shareToken, deleted.shareToken];
    const bodies: unknown[] = [];

    for (const token of tokens) {
      const statusRes = await app.inject({ method: 'GET', url: `/api/vault/${token}` });
      expect(statusRes.statusCode).toBe(404);
      bodies.push(statusRes.json());

      const unlockRes = await app.inject({
        method: 'POST',
        url: `/api/vault/${token}/unlock`,
        payload: {},
      });
      expect(unlockRes.statusCode).toBe(404);
      bodies.push(unlockRes.json());
    }

    for (const body of bodies) {
      expect(body).toEqual(bodies[0]);
    }
  });

  it('returns exact { requiresPasskey: true } for passkey vault and 401 with no metadata on wrong/missing passkey', async () => {
    const { cookie } = await signupUser(app, 'passkey@example.com');
    const created = await createActiveTransfer(app, cookie, { passkey: 'secret-passkey' });

    const statusRes = await app.inject({
      method: 'GET',
      url: `/api/vault/${created.shareToken}`,
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toEqual({ requiresPasskey: true });
    expect(Object.keys(statusRes.json())).toEqual(['requiresPasskey']);

    const missingRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: {},
    });
    expect(missingRes.statusCode).toBe(401);
    expect(JSON.stringify(missingRes.json())).not.toContain('enc-meta-123');

    const wrongRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: { passkey: 'wrong-passkey' },
    });
    expect(wrongRes.statusCode).toBe(401);
    expect(JSON.stringify(wrongRes.json())).not.toContain('enc-meta-123');
  });

  it('rate limits wrong passkeys: 6th wrong passkey gets 429, and correct passkeys do not count', async () => {
    const { cookie } = await signupUser(app, 'pkrate@example.com');
    const created = await createActiveTransfer(app, cookie, { passkey: 'right-passkey' });

    // Correct passkeys first do not count toward the failure limit
    for (let i = 0; i < 3; i++) {
      const ok = await app.inject({
        method: 'POST',
        url: `/api/vault/${created.shareToken}/unlock`,
        payload: { passkey: 'right-passkey' },
      });
      expect(ok.statusCode).toBe(200);
    }

    // 5 wrong passkeys -> 401
    for (let i = 0; i < 5; i++) {
      const bad = await app.inject({
        method: 'POST',
        url: `/api/vault/${created.shareToken}/unlock`,
        payload: { passkey: 'wrong-passkey' },
      });
      expect(bad.statusCode).toBe(401);
    }

    // 6th wrong passkey -> 429
    const sixth = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: { passkey: 'wrong-passkey' },
    });
    expect(sixth.statusCode).toBe(429);
  });

  it('60 parallel wrong passkeys from one IP give 5 401s and 55 429s, token counter is 5, and correct passkey does not count', async () => {
    const { cookie } = await signupUser(app, 'pkparallel@example.com');
    const created = await createActiveTransfer(app, cookie, { passkey: 'right-passkey' });

    const responses = await Promise.all(
      Array.from({ length: 60 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/vault/${created.shareToken}/unlock`,
          payload: { passkey: 'wrong-passkey' },
        }),
      ),
    );

    expect(responses.filter((r) => r.statusCode === 401)).toHaveLength(5);
    expect(responses.filter((r) => r.statusCode === 429)).toHaveLength(55);

    const tokenCount = await app.redis.get(`ratelimit:passkey_token:${created.shareToken}`);
    expect(tokenCount).toBe('5');

    // On a fresh transfer, a correct passkey leaves the token counter at 0
    const created2 = await createActiveTransfer(app, cookie, { passkey: 'right-passkey' });
    const ok = await app.inject({
      method: 'POST',
      url: `/api/vault/${created2.shareToken}/unlock`,
      payload: { passkey: 'right-passkey' },
    });
    expect(ok.statusCode).toBe(200);
    const tokenCount2 = await app.redis.get(`ratelimit:passkey_token:${created2.shareToken}`);
    expect(tokenCount2).toBe('0');
  });

  it('returns 401 when downloading without an access token or with one from another transfer', async () => {
    const { cookie } = await signupUser(app, 'acctok@example.com');
    const t1 = await createActiveTransfer(app, cookie);
    const t2 = await createActiveTransfer(app, cookie);

    const noTok = await app.inject({
      method: 'POST',
      url: `/api/vault/${t1.shareToken}/download`,
    });
    expect(noTok.statusCode).toBe(401);

    const unlock2 = await app.inject({
      method: 'POST',
      url: `/api/vault/${t2.shareToken}/unlock`,
      payload: {},
    });
    expect(unlock2.statusCode).toBe(200);
    const { accessToken: token2 } = unlock2.json() as { accessToken: string };

    const crossTok = await app.inject({
      method: 'POST',
      url: `/api/vault/${t1.shareToken}/download`,
      headers: { 'x-access-token': token2 },
    });
    expect(crossTok.statusCode).toBe(401);
  });

  it('race: 20 parallel downloads of a limit-1 transfer give exactly one 200, nineteen 404s, downloads_left=0, and 1 event', async () => {
    const { cookie } = await signupUser(app, 'race@example.com');
    const created = await createActiveTransfer(app, cookie, { maxDownloads: 1 });

    const unlockRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: {},
    });
    expect(unlockRes.statusCode).toBe(200);
    const { accessToken } = unlockRes.json() as { accessToken: string };

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/vault/${created.shareToken}/download`,
          headers: { 'x-access-token': accessToken },
        }),
      ),
    );

    const okCount = responses.filter((r) => r.statusCode === 200).length;
    const notFoundCount = responses.filter((r) => r.statusCode === 404).length;
    expect(okCount).toBe(1);
    expect(notFoundCount).toBe(19);

    const [row] = await app.db
      .select({ downloadsLeft: transfers.downloadsLeft })
      .from(transfers)
      .where(eq(transfers.id, created.id));
    expect(row!.downloadsLeft).toBe(0);

    const events = await app.db
      .select()
      .from(downloadEvents)
      .where(eq(downloadEvents.transferId, created.id));
    expect(events).toHaveLength(1);
  });

  it('allows exactly 7 downloads for a custom cap of 7, and 8th gets 404', async () => {
    const { cookie } = await signupUser(app, 'cap7@example.com');
    const created = await createActiveTransfer(app, cookie, { maxDownloads: 7 });

    const unlockRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: {},
    });
    const { accessToken } = unlockRes.json() as { accessToken: string };

    for (let i = 0; i < 7; i++) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/vault/${created.shareToken}/download`,
        headers: { 'x-access-token': accessToken },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().downloadsLeft).toBe(6 - i);
    }

    const eighth = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/download`,
      headers: { 'x-access-token': accessToken },
    });
    expect(eighth.statusCode).toBe(404);
  });

  it('stores userId in download_events when logged in and null when logged out', async () => {
    const { user: sender, cookie: senderCookie } = await signupUser(app, 'sender@example.com');
    const { user: receiver, cookie: receiverCookie } = await signupUser(app, 'receiver@example.com');
    const created = await createActiveTransfer(app, senderCookie, { maxDownloads: 2 });

    const unlockRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/unlock`,
      payload: {},
    });
    const { accessToken } = unlockRes.json() as { accessToken: string };

    // Anonymous download
    const anonRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/download`,
      headers: { 'x-access-token': accessToken },
    });
    expect(anonRes.statusCode).toBe(200);

    // Logged-in download
    const authRes = await app.inject({
      method: 'POST',
      url: `/api/vault/${created.shareToken}/download`,
      headers: { 'x-access-token': accessToken, cookie: receiverCookie },
    });
    expect(authRes.statusCode).toBe(200);

    const events = await app.db
      .select({ userId: downloadEvents.userId })
      .from(downloadEvents)
      .where(eq(downloadEvents.transferId, created.id));
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.userId).sort()).toEqual([null, receiver.id].sort());
    expect(sender.id).not.toBe(receiver.id);
  });
});
