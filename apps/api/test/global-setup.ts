import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from '../src/db/client.ts';
import { TEST_ENV } from './helpers.ts';

export async function setup() {
  const { db, pool } = createDb(TEST_ENV.DATABASE_URL!);
  try {
    await migrate(db, {
      migrationsFolder: path.resolve(import.meta.dirname, '../drizzle'),
    });
  } finally {
    await pool.end();
  }
}
