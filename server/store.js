import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.js';
import { openPostgres } from './postgres.js';

/**
 * Picks the storage engine from the environment, in this one place:
 * - DATABASE_URL set: PostgreSQL (e.g. a free Neon, Supabase or Render Postgres database), so data
 *   survives restarts and redeploys on hosts whose disk is wiped;
 * - otherwise: SQLite in the file DATABASE_FILE (default data/nextup.db).
 * The connection string is never logged.
 */
export async function openStore(env = process.env) {
  if (env.DATABASE_URL) {
    const store = await openPostgres(env.DATABASE_URL);
    console.log('Storage: PostgreSQL');
    return store;
  }
  const file = env.DATABASE_FILE ?? 'data/nextup.db';
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  console.log(`Storage: SQLite (${file})`);
  return openDatabase(file);
}
