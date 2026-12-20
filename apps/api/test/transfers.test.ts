import fs from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { CIPHER_OVERHEAD, MAX_FILE_BYTES } from '@shareit/shared';
import { createTestApp, TEST_ENV } from './helpers.ts';
import { createDb } from '../src/db/client.ts';
import { transfers } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

async function signupUser(app: FastifyInstance, email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email, password: 'correct-horse-battery' },
  });
  expect(res.statusCode).toBe(201);
  return String(res.headers['set-cookie']).split(';')[0]!;
}

async function createAndUploadTransfer(
  app: FastifyInstance,
  cookie: string,
  overrides: Record<string, unknown> = {},
  payload = Buffer.from('encrypted-file-bytes-123456789012'),
) {
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/transfers',
    headers: { cookie },
    payload: {
      sizeBytes: payload.length,
      encryptedMeta: 'encrypted-meta-blob',
      expirySeconds: 3600,
      maxDownloads: 3,
      ...overrides,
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

  return created;
}

describe('Task 4: transfers create, complete, list, delete', () => {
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

  it('accepts custom expirySeconds (60, 5400, 604800) and maxDownloads (1, 7, 100)', async () => {
    const cookie = await signupUser(app, 'custom@example.com');
    for (const expirySeconds of [60, 5400, 604800]) {
      for (const maxDownloads of [1, 7, 100]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/transfers',
          headers: { cookie },
          payload: {
            sizeBytes: 64,
            encryptedMeta: 'meta',
            expirySeconds,
            maxDownloads,
          },
        });
        expect(res.statusCode).toBe(201);
      }
    }
  });

  it('rejects invalid expirySeconds, maxDownloads, sizeBytes, encryptedMeta, or passkey with 400', async () => {
    const cookie = await signupUser(app, 'invalid@example.com');
    const valid = {
      sizeBytes: 64,
      encryptedMeta: 'meta',
      expirySeconds: 600,
      maxDownloads: 3,
    };

    const badPayloads = [
      { ...valid, expirySeconds: 59 },
      { ...valid, expirySeconds: 604801 },
      { ...valid, expirySeconds: 90.5 },
      { ...valid, maxDownloads: 0 },
      { ...valid, maxDownloads: 101 },
      { ...valid, maxDownloads: 2.5 },
      { sizeBytes: 64, encryptedMeta: 'meta', maxDownloads: 3 }, // missing expirySeconds
      { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600 }, // missing maxDownloads
      { ...valid, sizeBytes: MAX_FILE_BYTES + CIPHER_OVERHEAD + 1 },
      { ...valid, encryptedMeta: 'a'.repeat(4097) },
      { ...valid, passkey: 'p'.repeat(129) },
    ];

    for (const payload of badPayloads) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('returns 409 when completing before upload or with wrong stored size (and deletes wrong-sized object)', async () => {
    const cookie = await signupUser(app, 'complete-err@example.com');

    // Before upload
    const create1 = await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie },
      payload: { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600, maxDownloads: 1 },
    });
    const { id: id1 } = create1.json() as { id: string };
    const comp1 = await app.inject({
      method: 'POST',
      url: `/api/transfers/${id1}/complete`,
      headers: { cookie },
    });
    expect(comp1.statusCode).toBe(409);

    // Wrong stored size: declare 64 bytes, upload 32 bytes
    const create2 = await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie },
      payload: { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600, maxDownloads: 1 },
    });
    const { id: id2, uploadUrl: uploadUrl2 } = create2.json() as {
      id: string;
      uploadUrl: string;
    };
    const put2 = await app.inject({
      method: 'PUT',
      url: uploadUrl2,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(32, 1),
    });
    expect(put2.statusCode).toBe(200);

    const [rowBefore] = await app.db
      .select({ storageKey: transfers.storageKey })
      .from(transfers)
      .where(eq(transfers.id, id2));

    const comp2 = await app.inject({
      method: 'POST',
      url: `/api/transfers/${id2}/complete`,
      headers: { cookie },
    });
    expect(comp2.statusCode).toBe(409);
    expect(await app.storage.size(rowBefore!.storageKey)).toBeNull();
  });

  it('slow upload: expiresAt is expirySeconds after completion, and completing twice does not move expiresAt', async () => {
    const cookie = await signupUser(app, 'slow@example.com');
    const created = await createAndUploadTransfer(app, cookie, { expirySeconds: 600 });

    // Set created_at 9 minutes in the past
    await app.db
      .update(transfers)
      .set({ createdAt: new Date(Date.now() - 9 * 60 * 1000) })
      .where(eq(transfers.id, created.id));

    const beforeComplete = Date.now();
    const comp1 = await app.inject({
      method: 'POST',
      url: `/api/transfers/${created.id}/complete`,
      headers: { cookie },
    });
    expect(comp1.statusCode).toBe(200);
    const t1 = comp1.json();
    const expiresAtMs = new Date(t1.expiresAt).getTime();
    expect(expiresAtMs).toBeGreaterThanOrEqual(beforeComplete + 595_000);
    expect(expiresAtMs).toBeLessThanOrEqual(Date.now() + 605_000);

    // Completing twice does not move expiresAt
    await new Promise((r) => setTimeout(r, 20));
    const comp2 = await app.inject({
      method: 'POST',
      url: `/api/transfers/${created.id}/complete`,
      headers: { cookie },
    });
    expect(comp2.statusCode).toBe(200);
    expect(comp2.json().expiresAt).toBe(t1.expiresAt);
  });

  it('returns 404 when user B tries to complete or delete user A transfer', async () => {
    const cookieA = await signupUser(app, 'usera@example.com');
    const cookieB = await signupUser(app, 'userb@example.com');
    const created = await createAndUploadTransfer(app, cookieA);

    const compB = await app.inject({
      method: 'POST',
      url: `/api/transfers/${created.id}/complete`,
      headers: { cookie: cookieB },
    });
    expect(compB.statusCode).toBe(404);

    const delB = await app.inject({
      method: 'DELETE',
      url: `/api/transfers/${created.id}`,
      headers: { cookie: cookieB },
    });
    expect(delB.statusCode).toBe(404);
  });

  it('deletes transfer, removes object, and lists it as deleted', async () => {
    const cookie = await signupUser(app, 'delete@example.com');
    const created = await createAndUploadTransfer(app, cookie);

    const [row] = await app.db
      .select({ storageKey: transfers.storageKey })
      .from(transfers)
      .where(eq(transfers.id, created.id));
    expect(await app.storage.size(row!.storageKey)).not.toBeNull();

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/transfers/${created.id}`,
      headers: { cookie },
    });
    expect(delRes.statusCode).toBe(204);
    expect(await app.storage.size(row!.storageKey)).toBeNull();

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/transfers',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items[0].state).toBe('deleted');
  });

  it('enforces max 20 live transfers per user (21st gets 409 too_many_transfers)', async () => {
    const cookie = await signupUser(app, 'cap20@example.com');
    for (let i = 0; i < 20; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600, maxDownloads: 1 },
      });
      expect(res.statusCode).toBe(201);
    }

    const res21 = await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie },
      payload: { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600, maxDownloads: 1 },
    });
    expect(res21.statusCode).toBe(409);
    expect(res21.json().error.code).toBe('too_many_transfers');
  });

  it('lists 25 transfers as 20 and then 5, newest first, with no repeats', async () => {
    const cookie = await signupUser(app, 'list25@example.com');

    // Create and delete 25 transfers (or complete/delete in batches so we don't hit the 20 live cap)
    const createdIds: string[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 64, encryptedMeta: `meta-${i}`, expirySeconds: 600, maxDownloads: 1 },
      });
      expect(res.statusCode).toBe(201);
      const id = res.json().id as string;
      createdIds.push(id);

      if (i < 10) {
        await app.inject({
          method: 'DELETE',
          url: `/api/transfers/${id}`,
          headers: { cookie },
        });
      }
    }

    const page1 = await app.inject({
      method: 'GET',
      url: '/api/transfers',
      headers: { cookie },
    });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(body1.items).toHaveLength(20);
    expect(body1.nextCursor).not.toBeNull();

    const page2 = await app.inject({
      method: 'GET',
      url: `/api/transfers?cursor=${encodeURIComponent(body1.nextCursor!)}`,
      headers: { cookie },
    });
    expect(page2.statusCode).toBe(200);
    const body2 = page2.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(body2.items).toHaveLength(5);
    expect(body2.nextCursor).toBeNull();

    const allReturnedIds = [...body1.items, ...body2.items].map((t) => t.id);
    expect(new Set(allReturnedIds).size).toBe(25);
    expect(allReturnedIds).toEqual([...createdIds].reverse());
  });

  it('60 parallel creates give exactly 20 201s and 40 409s', async () => {
    const cookie = await signupUser(app, 'parallel60@example.com');
    const responses = await Promise.all(
      Array.from({ length: 60 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/transfers',
          headers: { cookie },
          payload: { sizeBytes: 64, encryptedMeta: 'meta', expirySeconds: 600, maxDownloads: 1 },
        }),
      ),
    );
    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(20);
    expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(40);
  });

  it('completing a pending row created 61 minutes ago gets 409 invalid_state', async () => {
    const cookie = await signupUser(app, 'stale61@example.com');
    const created = await createAndUploadTransfer(app, cookie);

    await app.db
      .update(transfers)
      .set({ createdAt: new Date(Date.now() - 61 * 60 * 1000) })
      .where(eq(transfers.id, created.id));

    const res = await app.inject({
      method: 'POST',
      url: `/api/transfers/${created.id}/complete`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('invalid_state');
  });

  it('lists 25 transfers created in the same millisecond as 20 and then 5 with no repeats', async () => {
    const cookie = await signupUser(app, 'samems-t@example.com');
    const sameMs = new Date('2026-06-01T12:00:00.123Z');

    // Create 15 deleted + 10 pending = 25, then set all createdAt to sameMs
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 64, encryptedMeta: `m-${i}`, expirySeconds: 600, maxDownloads: 1 },
      });
      const id = res.json().id as string;
      ids.push(id);
      if (i < 15) {
        await app.inject({ method: 'DELETE', url: `/api/transfers/${id}`, headers: { cookie } });
      }
    }
    await app.db.update(transfers).set({ createdAt: sameMs });

    const page1 = await app.inject({ method: 'GET', url: '/api/transfers', headers: { cookie } });
    expect(page1.statusCode).toBe(200);
    const b1 = page1.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(b1.items).toHaveLength(20);
    expect(b1.nextCursor).not.toBeNull();

    const page2 = await app.inject({
      method: 'GET',
      url: `/api/transfers?cursor=${encodeURIComponent(b1.nextCursor!)}`,
      headers: { cookie },
    });
    expect(page2.statusCode).toBe(200);
    const b2 = page2.json() as { items: { id: string }[]; nextCursor: string | null };
    expect(b2.items).toHaveLength(5);
    expect(b2.nextCursor).toBeNull();

    const all = [...b1.items, ...b2.items].map((x) => x.id);
    expect(new Set(all).size).toBe(25);
  });

  it('enforces MAX_STORED_BYTES cap with 503 storage_full, handles races, and frees space when object_deleted_at is set', async () => {
    const { app: cappedApp } = await createTestApp({ MAX_STORED_BYTES: '200' });
    try {
      const cookie = await signupUser(cappedApp, 'cap@example.com');

      // 100 bytes -> 201
      const r1 = await cappedApp.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 100, encryptedMeta: 'm1', expirySeconds: 600, maxDownloads: 1 },
      });
      expect(r1.statusCode).toBe(201);
      const id1 = r1.json().id as string;

      // 101 bytes (total 201 > 200) -> 503 storage_full
      const rOver = await cappedApp.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 101, encryptedMeta: 'm-over', expirySeconds: 600, maxDownloads: 1 },
      });
      expect(rOver.statusCode).toBe(503);
      expect(rOver.json()).toEqual({
        error: {
          code: 'storage_full',
          message: 'ShareIt is full right now. Please try again later.',
        },
      });

      // Exact limit (100 + 100 = 200) -> 201
      const rExact = await cappedApp.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 100, encryptedMeta: 'm2', expirySeconds: 600, maxDownloads: 1 },
      });
      expect(rExact.statusCode).toBe(201);
      const id2 = rExact.json().id as string;

      // Free 100 bytes by setting object_deleted_at on id1 -> 100 bytes left
      await cappedApp.db
        .update(transfers)
        .set({ objectDeletedAt: new Date() })
        .where(eq(transfers.id, id1));

      // Two simultaneous 60-byte requests for the last 100 bytes -> one 201, one 503
      const [p1, p2] = await Promise.all([
        cappedApp.inject({
          method: 'POST',
          url: '/api/transfers',
          headers: { cookie },
          payload: { sizeBytes: 60, encryptedMeta: 'race-1', expirySeconds: 600, maxDownloads: 1 },
        }),
        cappedApp.inject({
          method: 'POST',
          url: '/api/transfers',
          headers: { cookie },
          payload: { sizeBytes: 60, encryptedMeta: 'race-2', expirySeconds: 600, maxDownloads: 1 },
        }),
      ]);
      const statuses = [p1.statusCode, p2.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 503]);

      // Free id2 too -> space returns
      await cappedApp.db
        .update(transfers)
        .set({ objectDeletedAt: new Date() })
        .where(eq(transfers.id, id2));

      const rFreed = await cappedApp.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie },
        payload: { sizeBytes: 100, encryptedMeta: 'freed', expirySeconds: 600, maxDownloads: 1 },
      });
      expect(rFreed.statusCode).toBe(201);
    } finally {
      await cappedApp.close();
    }
  });

  it('enforces 1,000,000,000 byte per-user cap (409 user_storage_full) even across cancelled/deleted transfers, without blocking other users', async () => {
    const cookieA = await signupUser(app, 'heavyA@example.com');
    const cookieB = await signupUser(app, 'lightB@example.com');

    const chunk = 100_000_000; // 100 MB (under MAX_FILE_BYTES)
    // Create and cancel 10 transfers of 100,000,000 bytes = 1,000,000,000 bytes
    for (let i = 0; i < 10; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/transfers',
        headers: { cookie: cookieA },
        payload: { sizeBytes: chunk, encryptedMeta: `c-${i}`, expirySeconds: 600, maxDownloads: 1 },
      });
      expect(res.statusCode).toBe(201);
      const id = res.json().id as string;
      const del = await app.inject({
        method: 'DELETE',
        url: `/api/transfers/${id}`,
        headers: { cookie: cookieA },
      });
      expect(del.statusCode).toBe(204);
    }

    // 1 byte more for user A -> 409 user_storage_full
    const overRes = await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie: cookieA },
      payload: { sizeBytes: 1, encryptedMeta: 'over', expirySeconds: 600, maxDownloads: 1 },
    });
    expect(overRes.statusCode).toBe(409);
    expect(overRes.json()).toEqual({
      error: {
        code: 'user_storage_full',
        message: 'You have used your 1 GB of space. Deleted files can take up to 2 hours to free it.',
      },
    });

    // User B can still create a transfer
    const bRes = await app.inject({
      method: 'POST',
      url: '/api/transfers',
      headers: { cookie: cookieB },
      payload: { sizeBytes: chunk, encryptedMeta: 'b-ok', expirySeconds: 600, maxDownloads: 1 },
    });
    expect(bRes.statusCode).toBe(201);
  });
});
