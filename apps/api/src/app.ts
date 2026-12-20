import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { ApiErrorBody } from '@shareit/shared';
import { loadConfig, type Config } from './config.ts';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function buildApp(providedConfig?: Config): Promise<FastifyInstance> {
  const config = providedConfig ?? loadConfig();

  const app = Fastify({
    trustProxy:
      config.TRUST_PROXY_HOPS > 0
        ? (_address: string, hop: number) => hop < config.TRUST_PROXY_HOPS
        : false,
    disableRequestLogging: true,
    logger: config.NODE_ENV !== 'test',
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

    app.log.error({ err }, 'Unhandled error');
    const body: ApiErrorBody = {
      error: { code: 'internal_error', message: 'Something went wrong.' },
    };
    return reply.status(500).send(body);
  });

  app.get('/api/health', async () => {
    return { ok: true };
  });

  return app;
}
