import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { hash } from '@node-rs/argon2';
import { and, desc, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CIPHER_OVERHEAD,
  DOWNLOADS_MAX,
  DOWNLOADS_MIN,
  EXPIRY_MAX,
  EXPIRY_MIN,
  MAX_FILE_BYTES,
  type Transfer,
  type TransferState,
} from '@shareit/shared';
import { transfers } from '../db/schema.ts';
import { requireUser } from '../auth/session.ts';
import { AppError } from '../app.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIVE_TRANSFERS = 20;
const MAX_USER_STORED_BYTES = 1_000_000_000;
const PAGE_SIZE = 20;

const createTransferSchema = z.object({
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .max(MAX_FILE_BYTES + CIPHER_OVERHEAD),
  encryptedMeta: z.string().min(1).max(4096),
  expirySeconds: z.number().int().min(EXPIRY_MIN).max(EXPIRY_MAX),
  maxDownloads: z.number().int().min(DOWNLOADS_MIN).max(DOWNLOADS_MAX),
  passkey: z.string().min(1).max(128).optional(),
});

export function toTransfer(row: typeof transfers.$inferSelect): Transfer {
  let state: TransferState;
  if (row.status === 'pending') {
    state = 'pending';
  } else if (row.status === 'deleted') {
    if (row.deletedReason === 'expired') {
      state = 'expired';
    } else if (row.deletedReason === 'exhausted') {
      state = 'exhausted';
    } else {
      state = 'deleted';
    }
  } else if (row.downloadsLeft === 0) {
    state = 'exhausted';
  } else if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
    state = 'expired';
  } else {
    state = 'active';
  }

  return {
    id: row.id,
    shareToken: row.shareToken,
    encryptedMeta: row.encryptedMeta,
    sizeBytes: row.sizeBytes,
    state,
    hasPasskey: row.passkeyHash !== null,
    maxDownloads: row.maxDownloads,
    downloadsLeft: row.downloadsLeft,
    createdAt: row.createdAt.toISOString(),
    expirySeconds: row.expirySeconds,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt.toISOString(), i: id }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      c?: unknown;
      i?: unknown;
    };
    if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string' || !UUID_RE.test(parsed.i)) {
      return null;
    }
    const createdAt = new Date(parsed.c);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id: parsed.i };
  } catch {
    return null;
  }
}

export async function transferRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/transfers', async (req, reply) => {
    const user = await requireUser(req);
    const parsed = createTransferSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(
        400,
        'invalid_input',
        parsed.error.issues[0]?.message ?? 'Invalid transfer parameters.',
      );
    }

    const { sizeBytes, encryptedMeta, expirySeconds, maxDownloads, passkey } = parsed.data;
    const shareToken = crypto.randomBytes(32).toString('base64url');
    const storageKey = crypto.randomUUID();
    const passkeyHash = passkey ? await hash(passkey) : null;

    const created = await app.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(1)`);

      const [storedRow] = await tx
        .select({ totalBytes: sql<string>`COALESCE(sum(size_bytes), 0)::bigint` })
        .from(transfers)
        .where(isNull(transfers.objectDeletedAt));

      if (Number(storedRow?.totalBytes ?? 0) + sizeBytes > app.config.MAX_STORED_BYTES) {
        throw new AppError(
          503,
          'storage_full',
          'ShareIt is full right now. Please try again later.',
        );
      }

      await tx.execute(sql`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`);

      const [userStoredRow] = await tx
        .select({ totalBytes: sql<string>`COALESCE(sum(size_bytes), 0)::bigint` })
        .from(transfers)
        .where(and(eq(transfers.userId, user.id), isNull(transfers.objectDeletedAt)));

      if (Number(userStoredRow?.totalBytes ?? 0) + sizeBytes > MAX_USER_STORED_BYTES) {
        throw new AppError(
          409,
          'user_storage_full',
          'You have used your 1 GB of space. Deleted files can take up to 2 hours to free it.',
        );
      }

      const [countRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(transfers)
        .where(
          and(
            eq(transfers.userId, user.id),
            or(
              eq(transfers.status, 'pending'),
              and(
                eq(transfers.status, 'active'),
                gt(transfers.downloadsLeft, 0),
                or(isNull(transfers.expiresAt), gt(transfers.expiresAt, sql`now()`)),
              ),
            ),
          ),
        );

      if ((countRow?.count ?? 0) >= MAX_LIVE_TRANSFERS) {
        throw new AppError(
          409,
          'too_many_transfers',
          `You can have at most ${MAX_LIVE_TRANSFERS} active or pending transfers.`,
        );
      }

      const [row] = await tx
        .insert(transfers)
        .values({
          userId: user.id,
          shareToken,
          storageKey,
          encryptedMeta,
          sizeBytes,
          passkeyHash,
          expirySeconds,
          maxDownloads,
          downloadsLeft: maxDownloads,
          status: 'pending',
        })
        .returning({
          id: transfers.id,
          shareToken: transfers.shareToken,
          storageKey: transfers.storageKey,
          sizeBytes: transfers.sizeBytes,
        });

      return row;
    });

    if (!created) {
      throw new AppError(500, 'internal_error', 'Failed to create transfer.');
    }

    const uploadUrl = await app.storage.signedPutUrl(created.storageKey, created.sizeBytes);
    return reply.status(201).send({
      id: created.id,
      shareToken: created.shareToken,
      uploadUrl,
    });
  });

  app.post<{ Params: { id: string } }>('/api/transfers/:id/complete', async (req) => {
    const user = await requireUser(req);
    const { id } = req.params;
    if (!UUID_RE.test(id)) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }

    const [existing] = await app.db
      .select()
      .from(transfers)
      .where(and(eq(transfers.id, id), eq(transfers.userId, user.id)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }

    if (existing.status === 'active') {
      return toTransfer(existing);
    }
    if (existing.status !== 'pending') {
      throw new AppError(409, 'invalid_state', 'Transfer cannot be completed.');
    }

    const actualSize = await app.storage.size(existing.storageKey);
    if (actualSize === null) {
      throw new AppError(409, 'not_uploaded', 'File has not been uploaded yet.');
    }
    if (actualSize !== existing.sizeBytes) {
      await app.storage.delete(existing.storageKey);
      throw new AppError(409, 'size_mismatch', 'Uploaded file size does not match.');
    }

    const [updated] = await app.db
      .update(transfers)
      .set({
        status: 'active',
        expiresAt: sql`now() + (${existing.expirySeconds} * interval '1 second')`,
      })
      .where(
        and(
          eq(transfers.id, id),
          eq(transfers.userId, user.id),
          eq(transfers.status, 'pending'),
          gt(transfers.createdAt, sql`now() - interval '1 hour'`),
        ),
      )
      .returning();

    if (updated) {
      return toTransfer(updated);
    }

    const [reread] = await app.db
      .select()
      .from(transfers)
      .where(and(eq(transfers.id, id), eq(transfers.userId, user.id)))
      .limit(1);
    if (reread && reread.status === 'active') {
      return toTransfer(reread);
    }
    throw new AppError(409, 'invalid_state', 'Transfer cannot be completed.');
  });

  app.get<{ Querystring: { cursor?: string } }>('/api/transfers', async (req) => {
    const user = await requireUser(req);
    const cursorParam = req.query.cursor;
    let cursor: { createdAt: Date; id: string } | null = null;
    if (cursorParam !== undefined && cursorParam !== '') {
      cursor = decodeCursor(cursorParam);
      if (!cursor) {
        throw new AppError(400, 'invalid_cursor', 'Invalid pagination cursor.');
      }
    }

    const whereClause = cursor
      ? and(
          eq(transfers.userId, user.id),
          or(
            lt(transfers.createdAt, cursor.createdAt),
            and(eq(transfers.createdAt, cursor.createdAt), lt(transfers.id, cursor.id)),
          ),
        )
      : eq(transfers.userId, user.id);

    const rows = await app.db
      .select()
      .from(transfers)
      .where(whereClause)
      .orderBy(desc(transfers.createdAt), desc(transfers.id))
      .limit(PAGE_SIZE + 1);

    const hasMore = rows.length > PAGE_SIZE;
    const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      items: pageRows.map(toTransfer),
      nextCursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
    };
  });

  app.delete<{ Params: { id: string } }>('/api/transfers/:id', async (req, reply) => {
    const user = await requireUser(req);
    const { id } = req.params;
    if (!UUID_RE.test(id)) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }

    const [deleted] = await app.db
      .update(transfers)
      .set({
        status: 'deleted',
        deletedReason: 'user',
        deletedAt: sql`now()`,
      })
      .where(
        and(
          eq(transfers.id, id),
          eq(transfers.userId, user.id),
          ne(transfers.status, 'deleted'),
        ),
      )
      .returning({ id: transfers.id, storageKey: transfers.storageKey });

    if (!deleted) {
      throw new AppError(404, 'not_found', 'Transfer not found.');
    }

    await app.storage.delete(deleted.storageKey);
    return reply.status(204).send();
  });
}
