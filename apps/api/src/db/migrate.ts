import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required to run migrations.');
  process.exit(1);
}

const { db, pool } = createDb(databaseUrl);
try {
  await migrate(db, {
    migrationsFolder: path.resolve(import.meta.dirname, '../../drizzle'),
  });
  console.log('Database migrations applied.');
} catch (err) {
  console.error('Database migration failed:', err);
  process.exit(1);
} finally {
  await pool.end();
}
