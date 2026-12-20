import type { FastifyInstance } from 'fastify';
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import type { Analytics, DownloadRecord } from '@shareit/shared';
import { downloadEvents, transfers } from '../db/schema.ts';
import { requireUser } from '../auth/session.ts';
import { AppError } from '../app.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 20;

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

export async function statsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { cursor?: string } }>('/api/downloads', async (req) => {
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
          eq(downloadEvents.userId, user.id),
          or(
            lt(downloadEvents.createdAt, cursor.createdAt),
            and(eq(downloadEvents.createdAt, cursor.createdAt), lt(downloadEvents.id, cursor.id)),
          ),
        )
      : eq(downloadEvents.userId, user.id);

    const rows = await app.db
      .select({
        id: downloadEvents.id,
        transferId: downloadEvents.transferId,
        sizeBytes: transfers.sizeBytes,
        downloadedAt: downloadEvents.createdAt,
      })
      .from(downloadEvents)
      .innerJoin(transfers, eq(downloadEvents.transferId, transfers.id))
      .where(whereClause)
      .orderBy(desc(downloadEvents.createdAt), desc(downloadEvents.id))
      .limit(PAGE_SIZE + 1);

    const hasMore = rows.length > PAGE_SIZE;
    const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    const items: DownloadRecord[] = pageRows.map((r) => ({
      id: r.id,
      transferId: r.transferId,
      sizeBytes: r.sizeBytes,
      downloadedAt: r.downloadedAt.toISOString(),
    }));

    return {
      items,
      nextCursor: hasMore && lastRow ? encodeCursor(lastRow.downloadedAt, lastRow.id) : null,
    };
  });

  app.get<{ Querystring: { days?: string; tz?: string } }>('/api/analytics', async (req) => {
    const user = await requireUser(req);

    const daysParam = req.query.days ?? '7';
    if (daysParam !== '7' && daysParam !== '30') {
      throw new AppError(400, 'invalid_days', 'days must be 7 or 30.');
    }
    const days = Number(daysParam);

    const tz = req.query.tz ?? 'UTC';
    if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) {
      throw new AppError(400, 'invalid_timezone', 'Invalid time zone.');
    }

    const tzCheck = await app.db.execute<{ name: string }>(
      sql`SELECT name FROM pg_timezone_names WHERE name = ${tz} LIMIT 1`,
    );
    if (tzCheck.rows.length === 0) {
      throw new AppError(400, 'invalid_timezone', 'Invalid time zone.');
    }

    const totalsRes = await app.db.execute<{
      uploads: number;
      bytes_uploaded: string | number;
      active_transfers: number;
    }>(sql`
      SELECT
        count(*) FILTER (WHERE expires_at IS NOT NULL)::int AS uploads,
        COALESCE(sum(size_bytes) FILTER (WHERE expires_at IS NOT NULL), 0)::bigint AS bytes_uploaded,
        count(*) FILTER (
          WHERE status = 'active' AND downloads_left > 0 AND expires_at > now()
        )::int AS active_transfers
      FROM transfers
      WHERE user_id = ${user.id}
    `);

    const downloadsReceivedRes = await app.db.execute<{ downloads_received: number }>(sql`
      SELECT count(*)::int AS downloads_received
      FROM download_events de
      JOIN transfers t ON t.id = de.transfer_id
      WHERE t.user_id = ${user.id}
    `);

    const dailyRes = await app.db.execute<{
      date: string;
      uploads: number;
      downloads: number;
    }>(sql`
      WITH bounds AS (
        SELECT (now() AT TIME ZONE ${tz})::date AS today
      ),
      days_series AS (
        SELECT generate_series(
          (SELECT today - (${days} - 1) FROM bounds),
          (SELECT today FROM bounds),
          interval '1 day'
        )::date AS day
      ),
      upload_counts AS (
        SELECT (created_at AT TIME ZONE ${tz})::date AS day, count(*)::int AS cnt
        FROM transfers
        WHERE user_id = ${user.id}
          AND expires_at IS NOT NULL
          AND (created_at AT TIME ZONE ${tz})::date >= (SELECT today - (${days} - 1) FROM bounds)
        GROUP BY 1
      ),
      download_counts AS (
        SELECT (de.created_at AT TIME ZONE ${tz})::date AS day, count(*)::int AS cnt
        FROM download_events de
        JOIN transfers t ON t.id = de.transfer_id
        WHERE t.user_id = ${user.id}
          AND (de.created_at AT TIME ZONE ${tz})::date >= (SELECT today - (${days} - 1) FROM bounds)
        GROUP BY 1
      )
      SELECT
        to_char(ds.day, 'YYYY-MM-DD') AS date,
        COALESCE(uc.cnt, 0)::int AS uploads,
        COALESCE(dc.cnt, 0)::int AS downloads
      FROM days_series ds
      LEFT JOIN upload_counts uc ON uc.day = ds.day
      LEFT JOIN download_counts dc ON dc.day = ds.day
      ORDER BY ds.day ASC
    `);

    const tRow = totalsRes.rows[0];
    const dRow = downloadsReceivedRes.rows[0];

    const analytics: Analytics = {
      totals: {
        uploads: Number(tRow?.uploads ?? 0),
        bytesUploaded: Number(tRow?.bytes_uploaded ?? 0),
        downloadsReceived: Number(dRow?.downloads_received ?? 0),
        activeTransfers: Number(tRow?.active_transfers ?? 0),
      },
      daily: dailyRes.rows.map((r) => ({
        date: r.date,
        uploads: Number(r.uploads),
        downloads: Number(r.downloads),
      })),
    };

    return analytics;
  });
}
