import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { CIPHER_OVERHEAD, MAX_FILE_BYTES } from '@shareit/shared';
import type { Storage } from './index.ts';
import { AppError } from '../app.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUT_TTL_SECONDS = 900; // 15 minutes
const GET_TTL_SECONDS = 60; // 60 seconds
const MAX_BLOB_BYTES = MAX_FILE_BYTES + CIPHER_OVERHEAD;

function signBlob(
  secret: string,
  method: 'PUT' | 'GET',
  key: string,
  exp: number,
  size: number,
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${method}:${key}:${exp}:${size}`)
    .digest('base64url');
}

function verifyBlobSignature(
  secret: string,
  method: 'PUT' | 'GET',
  key: string,
  exp: number,
  size: number,
  sig: string,
): boolean {
  const expected = Buffer.from(signBlob(secret, method, key, exp, size), 'utf8');
  const actual = Buffer.from(sig, 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export class LocalStorage implements Storage {
  readonly rootDir: string;
  private readonly secret: string;

  constructor(rootDir: string, secret: string) {
    this.rootDir = path.resolve(rootDir);
    this.secret = secret;
  }

  filePath(key: string): string {
    if (!UUID_RE.test(key)) {
      throw new AppError(400, 'invalid_key', 'Invalid storage key.');
    }
    return path.join(this.rootDir, key);
  }

  async signedPutUrl(key: string, sizeBytes: number): Promise<string> {
    this.filePath(key);
    const exp = Math.floor(Date.now() / 1000) + PUT_TTL_SECONDS;
    const sig = signBlob(this.secret, 'PUT', key, exp, sizeBytes);
    return `/api/blobs/${key}?exp=${exp}&size=${sizeBytes}&sig=${sig}`;
  }

  async signedGetUrl(key: string): Promise<string> {
    this.filePath(key);
    const exp = Math.floor(Date.now() / 1000) + GET_TTL_SECONDS;
    const sig = signBlob(this.secret, 'GET', key, exp, 0);
    return `/api/blobs/${key}?exp=${exp}&size=0&sig=${sig}`;
  }

  async size(key: string): Promise<number | null> {
    const target = this.filePath(key);
    try {
      const stat = await fsp.stat(target);
      return stat.size;
    } catch (err: unknown) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 'ENOENT'
      ) {
        return null;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.filePath(key);
    await fsp.rm(target, { force: true });
  }

  verifyRequest(
    method: 'PUT' | 'GET',
    key: string,
    query: { exp?: string; size?: string; sig?: string },
  ): { filePath: string; size: number } {
    const target = this.filePath(key);
    const exp = Number(query.exp);
    const size = Number(query.size);
    const sig = query.sig;

    if (
      !Number.isInteger(exp) ||
      !Number.isInteger(size) ||
      size < 0 ||
      size > MAX_BLOB_BYTES ||
      typeof sig !== 'string' ||
      sig.length === 0
    ) {
      throw new AppError(403, 'invalid_signature', 'Invalid or expired URL.');
    }

    if (exp <= Math.floor(Date.now() / 1000)) {
      throw new AppError(403, 'expired_url', 'Invalid or expired URL.');
    }

    if (!verifyBlobSignature(this.secret, method, key, exp, size, sig)) {
      throw new AppError(403, 'invalid_signature', 'Invalid or expired URL.');
    }

    return { filePath: target, size };
  }
}

export async function registerLocalBlobRoutes(
  app: FastifyInstance,
  storage: LocalStorage,
): Promise<void> {
  await app.register(async (scoped) => {
    scoped.addContentTypeParser('*', (_req, payload, done) => {
      done(null, payload);
    });

    scoped.put<{
      Params: { key: string };
      Querystring: { exp?: string; size?: string; sig?: string };
    }>('/api/blobs/:key', async (req, reply) => {
      const { filePath, size } = storage.verifyRequest('PUT', req.params.key, req.query);

      const contentLength = req.headers['content-length'];
      if (contentLength !== undefined) {
        const declared = Number(contentLength);
        if (Number.isFinite(declared) && declared > size) {
          throw new AppError(413, 'payload_too_large', 'Upload exceeds allowed size.');
        }
      }

      await fsp.mkdir(storage.rootDir, { recursive: true });
      const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
      const bodyStream = req.body as Readable;

      let written = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          written += chunk.length;
          if (written > size) {
            callback(new AppError(413, 'payload_too_large', 'Upload exceeds allowed size.'));
            return;
          }
          callback(null, chunk);
        },
      });

      try {
        await pipeline(bodyStream, limiter, fs.createWriteStream(tmpPath));
        try {
          await fsp.link(tmpPath, filePath);
        } catch (err: unknown) {
          if (
            typeof err === 'object' &&
            err !== null &&
            'code' in err &&
            (err as { code: unknown }).code === 'EEXIST'
          ) {
            throw new AppError(409, 'already_uploaded', 'File has already been uploaded.');
          }
          throw err;
        }
        return reply.status(200).send({ ok: true });
      } finally {
        await fsp.rm(tmpPath, { force: true });
      }
    });

    scoped.get<{
      Params: { key: string };
      Querystring: { exp?: string; size?: string; sig?: string };
    }>('/api/blobs/:key', async (req, reply) => {
      const { filePath } = storage.verifyRequest('GET', req.params.key, req.query);

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(filePath);
      } catch (err: unknown) {
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code: unknown }).code === 'ENOENT'
        ) {
          throw new AppError(404, 'not_found', 'File not found.');
        }
        throw err;
      }

      reply.header('content-type', 'application/octet-stream');
      reply.header('content-length', stat.size);
      return reply.send(fs.createReadStream(filePath));
    });
  });
}
