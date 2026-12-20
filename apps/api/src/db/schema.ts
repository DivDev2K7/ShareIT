import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const transfers = pgTable(
  'transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    shareToken: text('share_token').notNull().unique(),
    storageKey: text('storage_key').notNull(),
    encryptedMeta: text('encrypted_meta').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    passkeyHash: text('passkey_hash'),
    expirySeconds: integer('expiry_seconds').notNull(),
    maxDownloads: integer('max_downloads').notNull(),
    downloadsLeft: integer('downloads_left').notNull(),
    status: text('status').notNull(),
    deletedReason: text('deleted_reason'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    lastGrantAt: timestamp('last_grant_at', { withTimezone: true, mode: 'date' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
    objectDeletedAt: timestamp('object_deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    index('transfers_user_created_idx').on(table.userId, table.createdAt),
    index('transfers_status_expires_idx').on(table.status, table.expiresAt),
    check('transfers_downloads_left_non_neg', sql`${table.downloadsLeft} >= 0`),
  ],
);

export const downloadEvents = pgTable(
  'download_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transferId: uuid('transfer_id')
      .notNull()
      .references(() => transfers.id),
    userId: uuid('user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('download_events_transfer_idx').on(table.transferId),
    index('download_events_user_created_idx').on(table.userId, table.createdAt),
  ],
);
