import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { verify } from '@node-rs/argon2';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { VaultInfo } from '@shareit/shared';
import { downloadEvents, transfers } from '../db/schema.ts';
import { optionalUser } from '../auth/session.ts';
import { AppError } from '../app.ts';

const ACCESS_TOKEN_TTL_SECONDS = 600; // 10 minutes
const PASSKEY_IP_MAX = 5;
const PASSKEY_IP_WINDOW_SECONDS = 15 * 60;
const PASSKEY_TOKEN_MAX = 100;
const PASSKEY_TOKEN_WINDOW_SECONDS = 60 * 60;

const PASSKEY_ACQUIRE_LUA = `
local ipCount = tonumber(redis.call('GET', KEYS[1]) or '0')
local tokenCount = tonumber(redis.call('GET', KEYS[2]) or '0')
if ipCount >= tonumber(ARGV[1]) or tokenCount >= tonumber(ARGV[3]) then
  return 0
end
local c1 = redis.call('INCR', KEYS[1])
if c1 == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
local c2 = redis.call('INCR', KEYS[2])
if c2 == 1 then
  redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4]))
end
return 1
`;

const PASSKEY_REFUND_LUA = `
for i = 1, #KEYS do
  if redis.call('EXISTS', KEYS[i]) == 1 then
    local v = redis.call('DECR', KEYS[i])
    if v < 0 then
      redis.call('SET', KEYS[i], 0, 'KEEPTTL')
    end
  end
end
return 1
`;

export async function vaultRoutes(app: FastifyInstance): Promise<void> {
  async function findLiveTransferByToken(token: string) {
    const [row] = await app.db
      .select()
      .from(transfers)
      .where(
        and(
          eq(transfers.shareToken, token),
          eq(transfers.status, 'active'),
          gt(transfers.downloadsLeft, 0),
          gt(transfers.expiresAt, sql`now()`),
        ),
      )
      .limit(1);

    if (!row) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }
    return row;
  }

  app.get<{ Params: { token: string } }>('/api/vault/:token', async (req) => {
    const row = await findLiveTransferByToken(req.params.token);
    return { requiresPasskey: row.passkeyHash !== null };
  });

  app.post<{ Params: { token: string } }>('/api/vault/:token/unlock', async (req) => {
    const token = req.params.token;
    const row = await findLiveTransferByToken(token);

    if (row.passkeyHash !== null) {
      const ipKey = `ratelimit:passkey_ip:${token}:${req.ip}`;
      const tokenKey = `ratelimit:passkey_token:${token}`;

      const acquired = Number(
        await app.redis.eval(
          PASSKEY_ACQUIRE_LUA,
          2,
          ipKey,
          tokenKey,
          PASSKEY_IP_MAX,
          PASSKEY_IP_WINDOW_SECONDS,
          PASSKEY_TOKEN_MAX,
          PASSKEY_TOKEN_WINDOW_SECONDS,
        ),
      );
      if (acquired !== 1) {
        throw new AppError(429, 'rate_limited', 'Too many failed passkey attempts.');
      }

      const body = req.body as { passkey?: unknown } | undefined;
      const passkey = typeof body?.passkey === 'string' ? body.passkey : '';

      const valid =
        passkey.length > 0 && passkey.length <= 128 && (await verify(row.passkeyHash, passkey));

      if (!valid) {
        throw new AppError(401, 'invalid_passkey', 'Invalid passkey.');
      }

      await app.redis.eval(PASSKEY_REFUND_LUA, 2, ipKey, tokenKey);
    }

    const accessToken = crypto.randomBytes(32).toString('base64url');
    await app.redis.set(`access:${accessToken}`, row.id, 'EX', ACCESS_TOKEN_TTL_SECONDS);

    const info: VaultInfo = {
      accessToken,
      transferId: row.id,
      encryptedMeta: row.encryptedMeta,
      sizeBytes: row.sizeBytes,
      downloadsLeft: row.downloadsLeft,
      expiresAt: row.expiresAt!.toISOString(),
    };
    return info;
  });

  app.post<{ Params: { token: string } }>('/api/vault/:token/download', async (req) => {
    const rawAccessToken = req.headers['x-access-token'];
    const accessToken = typeof rawAccessToken === 'string' ? rawAccessToken : '';
    if (!accessToken) {
      throw new AppError(401, 'unauthorized', 'Access token required.');
    }

    const authorizedTransferId = await app.redis.get(`access:${accessToken}`);
    if (!authorizedTransferId) {
      throw new AppError(401, 'unauthorized', 'Invalid or expired access token.');
    }

    const [target] = await app.db
      .select({ id: transfers.id })
      .from(transfers)
      .where(eq(transfers.shareToken, req.params.token))
      .limit(1);

    if (!target) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }
    if (target.id !== authorizedTransferId) {
      throw new AppError(401, 'unauthorized', 'Access token does not match this transfer.');
    }

    const user = await optionalUser(req);

    return app.db.transaction(async (tx) => {
      const result = await tx.execute<{ storage_key: string; downloads_left: number }>(sql`
        UPDATE transfers
        SET downloads_left = downloads_left - 1, last_grant_at = now()
        WHERE id = ${authorizedTransferId} AND status = 'active' AND expires_at > now() AND downloads_left > 0
        RETURNING storage_key, downloads_left
      `);

      const updated = result.rows[0];
      if (!updated) {
        throw new AppError(404, 'not_found', 'Transfer not found.');
      }

      await tx.insert(downloadEvents).values({
        transferId: authorizedTransferId,
        userId: user?.id ?? null,
      });

      const url = await app.storage.signedGetUrl(updated.storage_key);
      return { url, downloadsLeft: updated.downloads_left };
    });
  });
}
