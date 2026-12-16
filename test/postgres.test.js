// PostgreSQL-only checks: SSL settings from the connection string, migrations that run twice,
// and many requests (or several server instances) hitting one clinic at the same moment.
// The database tests run only when PG_TEST_URL is set; see test/engines.js.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, dropTestDatabase, PG_TEST_URL, urlFor } from './engines.js';
import { migrate, MIGRATIONS, openPostgres, poolConfig } from '../server/postgres.js';

const T0 = Date.parse('2026-12-15T04:30:00Z');
const MIN = 60_000;

describe('PostgreSQL connection settings', () => {
  test('SSL only when the URL or PGSSLMODE asks for it', () => {
    const local = poolConfig('postgres://u:p@localhost:5432/app', {});
    assert.equal(local.ssl, false);
    assert.equal(local.connectionString, 'postgres://u:p@localhost:5432/app');

    const hosted = poolConfig('postgresql://u:p%40ss@ep-x.neon.tech/app?sslmode=require&channel_binding=require', {});
    assert.deepEqual(hosted.ssl, { rejectUnauthorized: false });
    assert.doesNotMatch(hosted.connectionString, /sslmode/, 'node-postgres must not re-read sslmode from the URL');
    assert.match(hosted.connectionString, /u:p%40ss@/, 'the password stays encoded');

    assert.deepEqual(poolConfig('postgres://u:p@h/app', { PGSSLMODE: 'require' }).ssl, { rejectUnauthorized: false });
    assert.deepEqual(poolConfig('postgres://u:p@h/app?sslmode=verify-full', {}).ssl, { rejectUnauthorized: true });
    assert.equal(poolConfig('postgres://u:p@h/app?sslmode=disable', { PGSSLMODE: 'require' }).ssl, false, 'the URL wins over the environment');
  });
});

describe('PostgreSQL store', { skip: !PG_TEST_URL && 'set PG_TEST_URL to run' }, () => {
  let name;
  const open = [];
  const store = async () => {
    const s = await openPostgres(urlFor(name));
    open.push(s);
    return s;
  };

  before(async () => {
    name = await createTestDatabase();
  });
  after(async () => {
    for (const s of open) await s.close();
    if (name) await dropTestDatabase(name);
  });

  test('migrations are recorded once and are safe to run again, even by two servers at once', async () => {
    const [a, b] = await Promise.all([store(), store()]);
    const { rows } = await a.pool.query('SELECT version, name FROM schema_migrations ORDER BY version');
    assert.deepEqual(
      rows.map((r) => r.version),
      MIGRATIONS.map((m) => m.version),
    );
    assert.deepEqual(await a.migrate(), [], 'nothing left to apply');
    assert.deepEqual(await migrate(b.pool), []);

    const { venue } = await a.createVenue({ name: 'Kept', slug: 'kept', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] });
    const again = await store();
    assert.equal((await again.venue('kept')).id, venue.id, 'restarting keeps the data');
    assert.equal((await again.pool.query('SELECT COUNT(*) AS n FROM schema_migrations')).rows[0].n, MIGRATIONS.length);
  });

  test('rows have the same shapes as SQLite: numbers for times, counts and flags', async () => {
    const db = await store();
    const { venue } = await db.createVenue({ name: 'Shapes', slug: 'shapes', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] });
    assert.equal(venue.intake_open, 1);
    assert.equal(venue.locked, 0);
    assert.equal(typeof venue.created_at, 'number');
    const [line] = await db.services(venue.id);
    assert.equal(line.active, 1);
    const t = await db.issueTicket(venue, { serviceId: line.id, priority: 1, reason: 'Senior citizen', now: T0 });
    assert.equal(t.priority, 1);
    assert.equal(t.created_at, T0);
    assert.equal(t.called_at, null);
    assert.equal(await db.countTickets(venue.id), 1);
  });

  test('20 people joining one line at once get 20 different numbers', async () => {
    const db = await store();
    const { venue } = await db.createVenue({ name: 'Rush', slug: 'rush', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] });
    const [line] = await db.services(venue.id);
    const tickets = await Promise.all(Array.from({ length: 20 }, (_, i) => db.issueTicket(venue, { serviceId: line.id, now: T0 + i })));
    assert.deepEqual(
      tickets.map((t) => t.number).sort((a, b) => a - b),
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  test('two server instances numbering and calling at once never collide', async () => {
    const [one, two] = await Promise.all([store(), store()]);
    const { venue } = await one.createVenue({
      name: 'Twin',
      slug: 'twin',
      services: [{ name: 'Doctor', prefix: 'C' }],
      counters: Array.from({ length: 20 }, (_, i) => ({ name: `Room ${i + 1}` })),
    });
    const [line] = await one.services(venue.id);
    const issued = await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? one : two).issueTicket(venue, { serviceId: line.id, now: T0 + i * MIN })),
    );
    assert.equal(new Set(issued.map((t) => t.number)).size, 20);

    // 20 counters press "next" at the same moment, split across both instances: 20 people, each called once.
    const rooms = await one.counters(venue.id);
    const results = await Promise.all(rooms.map((r, i) => (i % 2 ? one : two).callNext(venue, r.id, T0 + 30 * MIN)));
    const called = results.map((r) => r.called?.id).filter(Boolean);
    assert.equal(called.length, 20);
    assert.equal(new Set(called).size, 20, 'nobody is called by two counters');
    const atCounters = (await one.counters(venue.id)).map((c) => c.current_ticket_id);
    assert.equal(new Set(atCounters).size, 20);

    // More counters than people: the extra presses call nobody.
    await one.issueTicket(venue, { serviceId: line.id, now: T0 + 40 * MIN });
    const second = await Promise.all(rooms.map((r, i) => (i % 2 ? one : two).callNext(venue, r.id, T0 + 45 * MIN)));
    assert.equal(second.filter((r) => r.called).length, 1);
    assert.equal(second.filter((r) => r.finished).length, 20, 'every earlier visit was closed exactly once');
  });

  test('someone leaving while counters call is never called', async () => {
    const db = await store();
    const { venue } = await db.createVenue({ name: 'Leave', slug: 'leave', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'A' }, { name: 'B' }] });
    const [line] = await db.services(venue.id);
    const first = await db.issueTicket(venue, { serviceId: line.id, now: T0 });
    await db.issueTicket(venue, { serviceId: line.id, now: T0 + MIN });
    const [a, b] = await db.counters(venue.id);
    const [left, r1, r2] = await Promise.all([db.leave(first.id, T0 + 2 * MIN), db.callNext(venue, a.id, T0 + 2 * MIN), db.callNext(venue, b.id, T0 + 2 * MIN)]);
    const called = [r1.called, r2.called].filter(Boolean);
    if (left) assert.ok(called.every((t) => t.id !== first.id));
    assert.equal(new Set(called.map((t) => t.id)).size, called.length);
    const after = await db.ticket(first.id);
    assert.ok(left ? after.status === 'left' : after.status === 'called');
  });

  test('two clinics signing up with the same link name: one gets it, the other a clear error', async () => {
    const db = await store();
    const make = () => db.createVenue({ name: 'Same', slug: 'same-name', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] });
    const results = await Promise.allSettled([make(), make(), make()]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of results.filter((x) => x.status === 'rejected')) assert.equal(r.reason.status, 409);
  });
});
