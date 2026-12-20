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

const INCR_WITH_EXPIRE_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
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

      const [ipCountRaw, tokenCountRaw] = await Promise.all([
        app.redis.get(ipKey),
        app.redis.get(tokenKey),
      ]);
      if (Number(ipCountRaw ?? 0) >= PASSKEY_IP_MAX || Number(tokenCountRaw ?? 0) >= PASSKEY_TOKEN_MAX) {
        throw new AppError(429, 'rate_limited', 'Too many failed passkey attempts.');
      }

      const body = req.body as { passkey?: unknown } | undefined;
      const passkey = typeof body?.passkey === 'string' ? body.passkey : '';

      const valid =
        passkey.length > 0 && passkey.length <= 128 && (await verify(row.passkeyHash, passkey));

      if (!valid) {
        await Promise.all([
          app.redis.eval(INCR_WITH_EXPIRE_LUA, 1, ipKey, PASSKEY_IP_WINDOW_SECONDS),
          app.redis.eval(INCR_WITH_EXPIRE_LUA, 1, tokenKey, PASSKEY_TOKEN_WINDOW_SECONDS),
        ]);
        throw new AppError(401, 'invalid_passkey', 'Invalid passkey.');
      }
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
