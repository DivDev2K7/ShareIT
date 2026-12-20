import type { FastifyInstance } from 'fastify';
import { hash, verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { authBodySchema } from '@shareit/shared';
import { users } from '../db/schema.ts';
import { AppError } from '../app.ts';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  requireUser,
  SESSION_COOKIE,
  setSessionCookie,
} from './session.ts';

// Precomputed dummy argon2id hash so unknown-email logins spend the same time verifying.
const DUMMY_PASSWORD_HASH = await hash('dummy-password-for-constant-timing');

function isUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  while (typeof current === 'object' && current !== null) {
    if ('code' in current && (current as { code: unknown }).code === '23505') {
      return true;
    }
    current = 'cause' in current ? (current as { cause: unknown }).cause : null;
  }
  return false;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const isProd = app.config.NODE_ENV === 'production';

  app.post(
    '/api/auth/signup',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 hour',
          keyGenerator: (req) => `signup:${req.ip}`,
        },
      },
    },
    async (req, reply) => {
      const parsed = authBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          400,
          'invalid_input',
          parsed.error.issues[0]?.message ?? 'Invalid input.',
        );
      }

      const { email, password } = parsed.data;
      const passwordHash = await hash(password);

      let created: { id: string; email: string } | undefined;
      try {
        const rows = await app.db
          .insert(users)
          .values({ email, passwordHash })
          .returning({ id: users.id, email: users.email });
        created = rows[0];
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          throw new AppError(409, 'email_taken', 'An account with this email already exists.');
        }
        throw err;
      }

      if (!created) {
        throw new AppError(500, 'internal_error', 'Failed to create account.');
      }

      const token = await createSession(app.redis, created.id);
      setSessionCookie(reply, token, isProd);
      return reply.status(201).send(created);
    },
  );

const LOGIN_IP_WINDOW_SECONDS = 15 * 60;
const LOGIN_IP_MAX = 100;
const INCR_WITH_EXPIRE_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
`;

  app.post(
    '/api/auth/login',
    {
      onRequest: async (req) => {
        const key = `ratelimit:login_ip:${req.ip}`;
        const count = Number(
          await app.redis.eval(INCR_WITH_EXPIRE_LUA, 1, key, LOGIN_IP_WINDOW_SECONDS),
        );
        if (count > LOGIN_IP_MAX) {
          throw new AppError(429, 'rate_limited', 'Too many requests. Please try again later.');
        }
      },
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '15 minutes',
          hook: 'preHandler',
          keyGenerator: (req) => {
            const body = req.body as { email?: unknown } | undefined;
            const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
            return `login:${req.ip}:${email}`;
          },
        },
      },
    },
    async (req, reply) => {
      const parsed = authBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(401, 'invalid_credentials', 'Invalid email or password.');
      }

      const { email, password } = parsed.data;
      const [user] = await app.db
        .select({ id: users.id, email: users.email, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!user) {
        await verify(DUMMY_PASSWORD_HASH, password);
        throw new AppError(401, 'invalid_credentials', 'Invalid email or password.');
      }

      const valid = await verify(user.passwordHash, password);
      if (!valid) {
        throw new AppError(401, 'invalid_credentials', 'Invalid email or password.');
      }

      const token = await createSession(app.redis, user.id);
      setSessionCookie(reply, token, isProd);
      return reply.status(200).send({ id: user.id, email: user.email });
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    await requireUser(req);
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) {
      await deleteSession(app.redis, token);
    }
    clearSessionCookie(reply, isProd);
    return reply.status(204).send();
  });

  app.get('/api/auth/me', async (req) => {
    return requireUser(req);
  });
}
