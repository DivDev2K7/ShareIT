import path from 'node:path';
import type { Writable } from 'node:stream';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { Redis } from 'ioredis';
import type { ApiErrorBody } from '@shareit/shared';
import { loadConfig, type Config } from './config.ts';
import { createDb, type DbClient } from './db/client.ts';
import { authRoutes } from './auth/routes.ts';
import { transferRoutes } from './transfers/routes.ts';
import { vaultRoutes } from './vault/routes.ts';
import { statsRoutes } from './stats/routes.ts';
import { createStorage, type Storage } from './storage/index.ts';
import { LocalStorage, registerLocalBlobRoutes } from './storage/local.ts';

declare module 'fastify' {
  interface FastifyInstance {
    db: DbClient;
    redis: Redis;
    config: Config;
    storage: Storage;
  }
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type BuildAppOptions = {
  loggerStream?: Writable;
};

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function extractDbErrorInfo(err: unknown): { code?: string; message: string } | null {
  if (typeof err !== 'object' || err === null) return null;
  const isDrizzleOrPg = 'query' in err || 'params' in err || ('code' in err && 'severity' in err);
  if (!isDrizzleOrPg) return null;

  let current: unknown = err;
  while (
    typeof current === 'object' &&
    current !== null &&
    'cause' in current &&
    (current as { cause: unknown }).cause
  ) {
    current = (current as { cause: unknown }).cause;
  }

  if (typeof current === 'object' && current !== null) {
    const code =
      'code' in current && typeof (current as { code: unknown }).code === 'string'
        ? (current as { code: string }).code
        : undefined;
    const message =
      'message' in current && typeof (current as { message: unknown }).message === 'string'
        ? (current as { message: string }).message
        : 'Database error';
    return { code, message };
  }

  return { message: 'Database error' };
}

export async function buildApp(
  providedConfig?: Config,
  options?: BuildAppOptions,
): Promise<FastifyInstance> {
  const config = providedConfig ?? loadConfig();
  const { db, pool } = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL);

  const loggerOption = options?.loggerStream
    ? { stream: options.loggerStream }
    : config.NODE_ENV !== 'test';

  const app = Fastify({
    trustProxy:
      config.TRUST_PROXY_HOPS > 0
        ? (_address: string, hop: number) => hop < config.TRUST_PROXY_HOPS
        : false,
    disableRequestLogging: true,
    logger: loggerOption,
  });

  pool.on('error', (err) => {
    app.log.error({ err: { message: err.message } }, 'Postgres pool error');
  });

  redis.on('error', (err) => {
    app.log.error({ err: { message: err.message } }, 'Redis client error');
  });

  const storage = createStorage(config);

  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('redis', redis);
  app.decorate('storage', storage);

  app.addHook('onClose', async () => {
    await redis.quit();
    await pool.end();
  });

  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    redis,
  });

  app.addHook('onRequest', async (request) => {
    if (STATE_CHANGING_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      if (origin !== undefined && origin !== config.APP_ORIGIN) {
        throw new AppError(403, 'forbidden_origin', 'Invalid request origin.');
      }
    }
  });

  app.addHook('onResponse', (request, reply, done) => {
    if (config.NODE_ENV !== 'test') {
      request.log.info(
        {
          method: request.method,
          route: request.routeOptions.url ?? 'unmatched',
          statusCode: reply.statusCode,
        },
        'request completed',
      );
    }
    done();
  });

  app.addHook('onSend', (_request, reply, payload, done) => {
    if (config.NODE_ENV === 'production') {
      let connectSrc = "'self'";
      if (config.S3_ENDPOINT) {
        const u = new URL(config.S3_ENDPOINT);
        connectSrc = `'self' ${u.origin} https://*.${u.host}`;
      }
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      reply.header('Referrer-Policy', 'no-referrer');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header(
        'Content-Security-Policy',
        `default-src 'self'; connect-src ${connectSrc}; frame-ancestors 'none'`,
      );
    }
    done(null, payload);
  });

  app.setNotFoundHandler((request, reply) => {
    if (
      config.WEB_DIST &&
      request.method === 'GET' &&
      !request.url.startsWith('/api/') &&
      !request.url.startsWith('/assets/')
    ) {
      reply.header('Cache-Control', 'no-store');
      return reply.sendFile('index.html');
    }
    const body: ApiErrorBody = {
      error: { code: 'not_found', message: 'Route not found.' },
    };
    return reply.status(404).send(body);
  });

  app.setErrorHandler((err: FastifyError | AppError | Error, _request, reply) => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = {
        error: { code: err.code, message: err.message },
      };
      return reply.status(err.statusCode).send(body);
    }

    const statusCode =
      'statusCode' in err && typeof err.statusCode === 'number' ? err.statusCode : 500;

    if (statusCode === 429) {
      const body: ApiErrorBody = {
        error: { code: 'rate_limited', message: 'Too many requests. Please try again later.' },
      };
      return reply.status(429).send(body);
    }

    if (statusCode >= 400 && statusCode < 500) {
      const body: ApiErrorBody = {
        error: { code: 'bad_request', message: err.message },
      };
      return reply.status(statusCode).send(body);
    }

    const dbErr = extractDbErrorInfo(err);
    if (dbErr) {
      app.log.error({ dbError: dbErr }, 'Database error');
    } else {
      app.log.error({ err }, 'Unhandled error');
    }

    const body: ApiErrorBody = {
      error: { code: 'internal_error', message: 'Something went wrong.' },
    };
    return reply.status(500).send(body);
  });

  app.get('/api/health', async () => {
    return { ok: true };
  });

  await app.register(authRoutes);
  await app.register(transferRoutes);
  await app.register(vaultRoutes);
  await app.register(statsRoutes);
  if (config.STORAGE_DRIVER === 'local' && storage instanceof LocalStorage) {
    await registerLocalBlobRoutes(app, storage);
  }

  if (config.WEB_DIST) {
    await app.register(fastifyStatic, {
      root: config.WEB_DIST,
      wildcard: false,
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'no-store');
        }
      },
    });
  }

  return app;
}
