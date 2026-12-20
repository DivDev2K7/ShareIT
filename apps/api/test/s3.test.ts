import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { S3Storage } from '../src/storage/s3.ts';

describe('Task 14: S3Storage', () => {
  const credentials = {
    accessKeyId: 'test-access-key',
    secretAccessKey: 'test-secret-key',
  };

  it('signs GET URL with X-Amz-Expires=60 and PUT URL with X-Amz-Expires=900, content-length, and if-none-match', async () => {
    const storage = new S3Storage({
      bucket: 'shareit-test-bucket',
      endpoint: 'https://fly.storage.tigris.dev',
      region: 'auto',
      credentials,
    });
    const key = crypto.randomUUID();

    const getUrl = new URL(await storage.signedGetUrl(key));
    expect(getUrl.searchParams.get('X-Amz-Expires')).toBe('60');

    const putUrl = new URL(await storage.signedPutUrl(key, 1234));
    expect(putUrl.searchParams.get('X-Amz-Expires')).toBe('900');
    const signedHeaders = (putUrl.searchParams.get('X-Amz-SignedHeaders') ?? '').split(';');
    expect(signedHeaders).toContain('content-length');
    expect(signedHeaders).toContain('if-none-match');
  });

  it('size() returns number when present, null on 404, and throws on other errors', async () => {
    const send = vi.fn();
    const fakeClient = { send } as unknown as ConstructorParameters<typeof S3Storage>[0]['client'];
    const storage = new S3Storage({
      bucket: 'shareit-test-bucket',
      endpoint: 'https://fly.storage.tigris.dev',
      region: 'auto',
      credentials,
      client: fakeClient,
    });
    const key = crypto.randomUUID();

    send.mockResolvedValueOnce({ ContentLength: 456 });
    expect(await storage.size(key)).toBe(456);

    send.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { $metadata: { httpStatusCode: 404 } }));
    expect(await storage.size(key)).toBeNull();

    send.mockRejectedValueOnce(Object.assign(new Error('Access Denied'), { $metadata: { httpStatusCode: 403 } }));
    await expect(storage.size(key)).rejects.toThrow('Access Denied');
  });
});
