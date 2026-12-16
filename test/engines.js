// Every storage, API and socket test runs against SQLite, and against PostgreSQL too when
// PG_TEST_URL is set (CI starts a postgres:16 container for this). Each PostgreSQL store gets its
// own freshly created database named nextup_test_<random>, dropped again when the store closes.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { openDatabase } from '../server/db.js';
import { openPostgres } from '../server/postgres.js';

export const PG_TEST_URL = process.env.PG_TEST_URL;

/** The test server's URL with another database name in it. */
export const urlFor = (name) => {
  const u = new URL(PG_TEST_URL);
  u.pathname = `/${name}`;
  return u.toString();
};

const admin = async (sql) => {
  const client = new pg.Client({ connectionString: PG_TEST_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
};

/** Creates an empty, randomly named database on the test server and returns its name. */
export async function createTestDatabase() {
  const name = `nextup_test_${randomBytes(5).toString('hex')}`;
  await admin(`CREATE DATABASE ${name}`);
  return name;
}

export const dropTestDatabase = (name) => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);

export const engines = [{ name: 'SQLite', open: async () => openDatabase(':memory:'), close: async (db) => db.close() }];

if (PG_TEST_URL) {
  const names = new WeakMap();
  engines.push({
    name: 'PostgreSQL',
    open: async () => {
      const name = await createTestDatabase();
      const store = await openPostgres(urlFor(name));
      names.set(store, name);
      return store;
    },
    close: async (db) => {
      await db.close();
      await dropTestDatabase(names.get(db));
    },
  });
}
