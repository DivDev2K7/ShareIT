import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import type { User } from '@shareit/shared';
import { users } from '../db/schema.ts';
import { AppError } from '../app.ts';

export const SESSION_COOKIE = 'shareit_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export async function createSession(redis: Redis, userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await redis.set(`session:${token}`, userId, 'EX', SESSION_TTL_SECONDS);
  return token;
}

export async function deleteSession(redis: Redis, token: string): Promise<void> {
  await redis.del(`session:${token}`);
}

export function setSessionCookie(reply: FastifyReply, token: string, isProd: boolean): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply, isProd: boolean): void {
  reply.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
  });
}

export async function optionalUser(req: FastifyRequest): Promise<User | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;

  const userId = await req.server.redis.get(`session:${token}`);
  if (!userId) return null;

  const [row] = await req.server.db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return row ?? null;
}

export async function requireUser(req: FastifyRequest): Promise<User> {
  const user = await optionalUser(req);
  if (!user) {
    throw new AppError(401, 'unauthorized', 'Authentication required.');
  }
  return user;
}
