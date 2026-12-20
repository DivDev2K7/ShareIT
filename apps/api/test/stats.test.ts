import fs from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { createTestApp, TEST_ENV } from './helpers.ts';
import { createDb } from '../src/db/client.ts';
import { downloadEvents, transfers, users } from '../src/db/schema.ts';

async function signupUser(app: FastifyInstance, email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: 'correct-horse-battery' },
  });
  expect(res.statusCode).toBe(201);
  return String(res.headers['set-cookie']).split(';')[0]!;
}

async function createAndCompleteTransfer(
  app: FastifyInstance,
  cookie: string,
  payloadSize = 64,
) {
  const payload = Buffer.alloc(payloadSize, 7);
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/transfers',
    headers: { cookie },
    payload: {
      sizeBytes: payload.length,
      encryptedMeta: 'meta',
      expirySeconds: 3600,
      maxDownloads: 5,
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

async function downloadTransfer(app: FastifyInstance, shareToken: string, cookie?: string) {
  const unlock = await app.inject({
    method: 'POST',
    url: `/api/vault/${shareToken}/unlock`,
    payload: {},
  });
  expect(unlock.statusCode).toBe(200);
  const { accessToken } = unlock.json() as { accessToken: string };

  const dl = await app.inject({
    method: 'POST',
    url: `/api/vault/${shareToken}/download`,
    headers: {
      'x-access-token': accessToken,
      ...(cookie ? { cookie } : {}),
    },
  });
  expect(dl.statusCode).toBe(200);
}

describe('Task 7: download history and analytics', () => {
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

  it('isolates download history and analytics per user', async () => {
    const cookieA = await signupUser(app, 'statsA@example.com');
    const cookieB = await signupUser(app, 'statsB@example.com');

    const tA = await createAndCompleteTransfer(app, cookieA, 128);
    await downloadTransfer(app, tA.shareToken, cookieA);

    const histB = await app.inject({
      method: 'GET',
      url: '/api/downloads',
      headers: { cookie: cookieB },
    });
    expect(histB.statusCode).toBe(200);
    expect(histB.json().items).toHaveLength(0);

    const analyticsB = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=7&tz=UTC',
      headers: { cookie: cookieB },
    });
    expect(analyticsB.statusCode).toBe(200);
    expect(analyticsB.json().totals).toEqual({
      uploads: 0,
      bytesUploaded: 0,
      downloadsReceived: 0,
      activeTransfers: 0,
    });
  });

  it('returns 7 entries oldest first with zeros for empty days, and excludes pending/abandoned', async () => {
    const cookie = await signupUser(app, 'days7@example.com');

    // Pending transfer (should NOT count as upload)
    await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie },
      payload: { sizeBytes: 500, encryptedMeta: 'pending', expirySeconds: 600, maxDownloads: 1 },
    });

    const completed = await createAndCompleteTransfer(app, cookie, 256);
    await downloadTransfer(app, completed.shareToken);

    const res = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=7&tz=UTC',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.daily).toHaveLength(7);
    expect(body.daily.map((d: { date: string }) => d.date)).toEqual(
      [...body.daily.map((d: { date: string }) => d.date)].sort(),
    );
    expect(body.daily[0].uploads).toBe(0);
    expect(body.daily[6].uploads).toBe(1);
    expect(body.daily[6].downloads).toBe(1);
    expect(body.totals.uploads).toBe(1);
    expect(typeof body.totals.bytesUploaded).toBe('number');
    expect(body.totals.bytesUploaded).toBe(256);
  });

  it('counts an upload at 19:00Z on the next day in Asia/Kolkata', async () => {
    const cookie = await signupUser(app, 'tz@example.com');
    const created = await createAndCompleteTransfer(app, cookie, 100);

    // Set created_at to yesterday at 19:00:00Z -> 00:30:00 today in Asia/Kolkata
    const now = new Date();
    const yesterday19Utc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 19, 0, 0),
    );
    await app.db
      .update(transfers)
      .set({ createdAt: yesterday19Utc })
      .where(eq(transfers.id, created.id));

    const kolkataRes = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=7&tz=Asia/Kolkata',
      headers: { cookie },
    });
    expect(kolkataRes.statusCode).toBe(200);
    const kolkataDaily = kolkataRes.json().daily as { date: string; uploads: number }[];

    const kolkataDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
      yesterday19Utc,
    );
    const matched = kolkataDaily.find((d) => d.date === kolkataDate);
    expect(matched?.uploads).toBe(1);
  });

  it('returns 400 for invalid tz or days=8', async () => {
    const cookie = await signupUser(app, 'badparams@example.com');

    const badDays = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=8&tz=UTC',
      headers: { cookie },
    });
    expect(badDays.statusCode).toBe(400);

    const badTz = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=7&tz=Mars/Olympus',
      headers: { cookie },
    });
    expect(badTz.statusCode).toBe(400);
  });

  it('still counts purged transfers in totals and daily analytics, and returns download history', async () => {
    const cookie = await signupUser(app, 'purged@example.com');
    const created = await createAndCompleteTransfer(app, cookie, 333);
    await downloadTransfer(app, created.shareToken, cookie);

    await app.inject({
      method: 'DELETE',
      url: `/api/transfers/${created.id}`,
      headers: { cookie },
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/analytics?days=7&tz=UTC',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().totals).toEqual({
      uploads: 1,
      bytesUploaded: 333,
      downloadsReceived: 1,
      activeTransfers: 0,
    });

    const dlHist = await app.inject({
      method: 'GET',
      url: '/api/downloads',
      headers: { cookie },
    });
    expect(dlHist.statusCode).toBe(200);
    expect(dlHist.json().items).toHaveLength(1);
    expect(dlHist.json().items[0]).toEqual({
      id: expect.any(String),
      transferId: created.id,
      sizeBytes: 333,
      downloadedAt: expect.any(String),
    });
  });

  it('lists 25 download events inside one millisecond as 20 and then 5 with no repeats', async () => {
    const cookie = await signupUser(app, 'samems-d@example.com');
    const created = await createAndCompleteTransfer(app, cookie, 100);
    const [u] = await app.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, 'samems-d@example.com'));

    const sameMs = new Date('2026-06-01T12:00:00.456Z');
    await app.db.insert(downloadEvents).values(
      Array.from({ length: 25 }, () => ({
        transferId: created.id,
        userId: u!.id,
        createdAt: sameMs,
      })),
    );

    const p1 = await app.inject({ method: 'GET', url: '/api/downloads', headers: { cookie } });
    expect(p1.statusCode).toBe(200);
    const b1 = p1.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(b1.items).toHaveLength(20);
    expect(b1.nextCursor).not.toBeNull();

    const p2 = await app.inject({
      method: 'GET',
      url: `/api/downloads?cursor=${encodeURIComponent(b1.nextCursor!)}`,
      headers: { cookie },
    });
    expect(p2.statusCode).toBe(200);
    const b2 = p2.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(b2.items).toHaveLength(5);
    expect(b2.nextCursor).toBeNull();

    const all = [...b1.items, ...b2.items].map((x) => x.id);
    expect(new Set(all).size).toBe(25);
  });
});
