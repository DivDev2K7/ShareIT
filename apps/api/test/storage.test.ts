import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from './helpers.ts';

describe('Task 3: storage with signed URLs', () => {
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

  it('PUT then GET returns the same bytes', async () => {
    const key = crypto.randomUUID();
    const payload = Buffer.from('hello encrypted bytes');
    const putUrl = await app.storage.signedPutUrl(key, payload.length);

    const putRes = await app.inject({
      method: 'PUT',
      url: putUrl,
      headers: { 'content-type': 'application/octet-stream' },
      payload,
    });
    expect(putRes.statusCode).toBe(200);
    expect(await app.storage.size(key)).toBe(payload.length);

    const getUrl = await app.storage.signedGetUrl(key);
    const getRes = await app.inject({ method: 'GET', url: getUrl });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.rawPayload).toEqual(payload);

    await app.storage.delete(key);
    expect(await app.storage.size(key)).toBeNull();
    // Deleting missing file should not throw
    await expect(app.storage.delete(key)).resolves.toBeUndefined();
  });

  it('returns 403 when sig, key, or exp is changed', async () => {
    const key = crypto.randomUUID();
    const getUrl = await app.storage.signedGetUrl(key);
    const parsed = new URL(getUrl, 'http://localhost');

    // Changed sig
    const badSig = new URL(parsed);
    badSig.searchParams.set('sig', 'tampered-signature');
    const resSig = await app.inject({ method: 'GET', url: badSig.pathname + badSig.search });
    expect(resSig.statusCode).toBe(403);

    // Changed key
    const otherKey = crypto.randomUUID();
    const resKey = await app.inject({
      method: 'GET',
      url: `/api/blobs/${otherKey}${parsed.search}`,
    });
    expect(resKey.statusCode).toBe(403);

    // Changed exp
    const badExp = new URL(parsed);
    badExp.searchParams.set('exp', String(Number(parsed.searchParams.get('exp')) + 10));
    const resExp = await app.inject({ method: 'GET', url: badExp.pathname + badExp.search });
    expect(resExp.statusCode).toBe(403);
  });

  it('returns 403 for an expired URL', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const key = crypto.randomUUID();
      const getUrl = await app.storage.signedGetUrl(key);

      vi.setSystemTime(new Date('2026-01-01T00:02:00Z'));
      const res = await app.inject({ method: 'GET', url: getUrl });
      expect(res.statusCode).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a PUT URL when used for GET', async () => {
    const key = crypto.randomUUID();
    const putUrl = await app.storage.signedPutUrl(key, 10);
    const res = await app.inject({ method: 'GET', url: putUrl });
    expect(res.statusCode).toBe(403);
  });

  it('refuses a body larger than size and leaves no file', async () => {
    const key = crypto.randomUUID();
    const putUrl = await app.storage.signedPutUrl(key, 5);
    const oversized = Buffer.from('1234567890');

    const res = await app.inject({
      method: 'PUT',
      url: putUrl,
      headers: { 'content-type': 'application/octet-stream' },
      payload: oversized,
    });
    expect(res.statusCode).toBe(413);
    expect(await app.storage.size(key)).toBeNull();
  });

  it('refuses ..%2F in the key', async () => {
    const putUrl = await app.storage.signedPutUrl(crypto.randomUUID(), 5);
    const query = putUrl.split('?')[1]!;
    const res = await app.inject({
      method: 'GET',
      url: `/api/blobs/..%2Fsecret?${query}`,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
  });

  it('second PUT gets 409 already_uploaded, leaves stored bytes unchanged, and leaves no .tmp file', async () => {
    const key = crypto.randomUUID();
    const firstPayload = Buffer.from('first-bytes');
    const secondPayload = Buffer.from('second-byte');
    const putUrl = await app.storage.signedPutUrl(key, firstPayload.length);

    const put1 = await app.inject({
      method: 'PUT',
      url: putUrl,
      headers: { 'content-type': 'application/octet-stream' },
      payload: firstPayload,
    });
    expect(put1.statusCode).toBe(200);

    const put2 = await app.inject({
      method: 'PUT',
      url: putUrl,
      headers: { 'content-type': 'application/octet-stream' },
      payload: secondPayload,
    });
    expect(put2.statusCode).toBe(409);
    expect(put2.json().error.code).toBe('already_uploaded');

    const getUrl = await app.storage.signedGetUrl(key);
    const getRes = await app.inject({ method: 'GET', url: getUrl });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.rawPayload).toEqual(firstPayload);

    const files = await fs.readdir(storageDir);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
  });
});
