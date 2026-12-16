import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { checkVenueKey, fail, hashKey, HISTORY_COLUMNS, newKey } from './db.js';
import { dayKey, DEFAULT_SERVICE_SECONDS, holdQueuedAt, labelOf, pickNext } from './queue.js';

/**
 * PostgreSQL storage (for example a free Neon, Supabase or Render Postgres database), used when
 * DATABASE_URL is set. Same methods and the same row shapes as the SQLite store in db.js, so the
 * queue logic, the API and the tests run unchanged on either one.
 *
 * SQLite runs one writer at a time. Here every write that reads before it writes (numbering a
 * token, calling the next person, moving someone to another line...) runs in a transaction that
 * first locks the clinic's row (SELECT ... FOR NO KEY UPDATE). Writes to one clinic therefore take
 * turns, even across several server instances, while different clinics never wait for each other.
 * On top of that, token numbers are unique per line and day in the schema, and a person is only
 * called if they are still waiting (UPDATE ... WHERE status = 'waiting').
 */

// ---------- schema ----------

/** Numbered schema changes. Append new ones; never edit one that has shipped. */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS venues (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  staff_key_hash TEXT NOT NULL,
  admin_key_hash TEXT NOT NULL,
  intake_open BOOLEAN NOT NULL DEFAULT TRUE,
  notice TEXT,
  announce_lang TEXT NOT NULL DEFAULT 'en',
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  default_service_seconds INTEGER NOT NULL DEFAULT 300,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  position INTEGER NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (venue_id, prefix)
);

CREATE TABLE IF NOT EXISTS counters (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paused')),
  current_ticket_id TEXT
);
CREATE INDEX IF NOT EXISTS counters_venue ON counters (venue_id, position);

CREATE TABLE IF NOT EXISTS counter_services (
  counter_id TEXT NOT NULL REFERENCES counters(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  PRIMARY KEY (counter_id, service_id)
);
CREATE INDEX IF NOT EXISTS counter_services_service ON counter_services (service_id);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES services(id),
  day_key TEXT NOT NULL,
  number INTEGER NOT NULL,
  name TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  source TEXT NOT NULL DEFAULT 'phone' CHECK (source IN ('phone', 'desk', 'kiosk')),
  status TEXT NOT NULL CHECK (status IN ('waiting', 'called', 'done', 'no_show', 'left')),
  priority BOOLEAN NOT NULL DEFAULT FALSE,
  priority_reason TEXT,
  holds INTEGER NOT NULL DEFAULT 0,
  counter_id TEXT,
  transferred_from TEXT,
  transferred_to TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at BIGINT NOT NULL,
  queued_at BIGINT NOT NULL,
  called_at BIGINT,
  done_at BIGINT,
  UNIQUE (service_id, day_key, number)
);
CREATE INDEX IF NOT EXISTS tickets_day ON tickets (venue_id, day_key);
CREATE INDEX IF NOT EXISTS tickets_created ON tickets (venue_id, created_at);
CREATE INDEX IF NOT EXISTS tickets_done ON tickets (venue_id, done_at DESC) WHERE status = 'done';

CREATE TABLE IF NOT EXISTS events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  at BIGINT NOT NULL,
  kind TEXT NOT NULL,
  token TEXT,
  counter TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_venue ON events (venue_id, id DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  subscription JSONB NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_ticket ON push_subscriptions (ticket_id);
`,
  },
];

/** Any fixed number: makes two servers starting at once apply the migrations one after the other. */
const MIGRATION_LOCK = 7_250_419_001;

/** Applies the migrations not yet recorded in schema_migrations. Safe to run any number of times. */
export async function migrate(pool) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)',
    );
    const done = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    const applied = [];
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)', [m.version, m.name, Date.now()]);
      applied.push(m.version);
    }
    await client.query('COMMIT');
    return applied;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => (broken = e));
    throw err;
  } finally {
    client.release(broken);
  }
}

// ---------- connection ----------

/**
 * Pool settings for a connection string. SSL is used only when the URL (?sslmode=...) or the
 * PGSSLMODE variable asks for it:
 * - require / no-verify: encrypted, without checking the server's certificate (what hosted
 *   Postgres such as Neon, Supabase and Render needs; their certificates are not in Node's store
 *   on every platform);
 * - verify-ca / verify-full: encrypted and the certificate must check out;
 * - anything else (unset, disable, allow, prefer): no SSL, as for a local server.
 */
export function poolConfig(url, env = process.env) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { connectionString: url };
  }
  const mode = (u.searchParams.get('sslmode') ?? env.PGSSLMODE ?? '').toLowerCase();
  const flag = (u.searchParams.get('ssl') ?? '').toLowerCase();
  // node-postgres would otherwise read these from the URL and override the choice made here.
  for (const key of ['sslmode', 'ssl', 'uselibpqcompat']) u.searchParams.delete(key);
  let ssl = false;
  if (mode === 'verify-ca' || mode === 'verify-full') ssl = { rejectUnauthorized: true };
  else if (mode === 'require' || mode === 'no-verify' || flag === 'true' || flag === '1') ssl = { rejectUnauthorized: false };
  return { connectionString: u.toString(), ssl };
}

// BIGINT (epoch milliseconds, counts) comes back as a JS number, as it does from SQLite.
const types = {
  getTypeParser(oid, format) {
    if (oid === pg.types.builtins.INT8 && format !== 'binary') return Number;
    return pg.types.getTypeParser(oid, format);
  },
};

/** Booleans come back as 1/0, the way SQLite returns them. */
const row = (r) => {
  if (!r) return null;
  for (const k of Object.keys(r)) if (typeof r[k] === 'boolean') r[k] = r[k] ? 1 : 0;
  return r;
};
const one = async (x, sql, params) => row((await x.query(sql, params)).rows[0]);
const all = async (x, sql, params) => (await x.query(sql, params)).rows.map(row);
const run = async (x, sql, params) => (await x.query(sql, params)).rowCount;

const UNIQUE_VIOLATION = '23505';
const TICKET_SELECT = 'SELECT t.*, s.prefix AS prefix, s.name AS service_name FROM tickets t JOIN services s ON s.id = t.service_id';
const HISTORY_BATCH = 500;

/** Opens a pool, applies any pending migrations and returns the store. */
export async function openPostgres(url, { max = 10 } = {}) {
  const pool = new pg.Pool({ ...poolConfig(url), max, types, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  // A dropped idle connection must not crash the server; the pool replaces it.
  // (Connections still closing after close() may report the server ending them: not worth a log line.)
  let closing = false;
  pool.on('error', (err) => closing || console.error('PostgreSQL connection error:', err.message));
  try {
    await migrate(pool);
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }

  async function tx(fn) {
    const client = await pool.connect();
    let broken;
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch((e) => (broken = e));
      throw err;
    } finally {
      client.release(broken);
    }
  }

  /** Writes to one clinic take turns: the lock is held until the transaction ends. */
  const lockVenue = (c, venueId) => c.query('SELECT id FROM venues WHERE id = $1 FOR NO KEY UPDATE', [venueId]);
  const venueTx = (venue, fn) => tx(async (c) => {
    await lockVenue(c, venue.id);
    return fn(c);
  });

  // ---------- reads ----------
  const venueBy = (x, column, value) => one(x, `SELECT * FROM venues WHERE ${column} = $1`, [value]);
  const servicesOf = (x, venueId) => all(x, 'SELECT * FROM services WHERE venue_id = $1 ORDER BY position', [venueId]);
  const serviceOf = (x, venue, serviceId) => one(x, 'SELECT * FROM services WHERE id = $1 AND venue_id = $2', [serviceId, venue.id]);
  const COUNTER_SELECT = `
    SELECT c.*, COALESCE(array_agg(cs.service_id ORDER BY cs.service_id COLLATE "C") FILTER (WHERE cs.service_id IS NOT NULL), '{}') AS "serviceIds"
    FROM counters c LEFT JOIN counter_services cs ON cs.counter_id = c.id`;
  const countersOf = (x, venueId) => all(x, `${COUNTER_SELECT} WHERE c.venue_id = $1 GROUP BY c.id ORDER BY c.position`, [venueId]);
  const counterOf = (x, venueId, counterId) =>
    one(x, `${COUNTER_SELECT} WHERE c.venue_id = $1 AND c.id = $2 GROUP BY c.id`, [venueId, counterId]);
  const ticketOf = (x, id) => one(x, `${TICKET_SELECT} WHERE t.id = $1`, [id]);
  const today = (x, venue, now) =>
    all(x, `${TICKET_SELECT} WHERE t.venue_id = $1 AND t.day_key = $2 ORDER BY t.created_at, t.number, t.id`, [
      venue.id,
      dayKey(new Date(now), venue.time_zone),
    ]);

  const requireCounter = async (x, venue, counterId) => {
    const c = await counterOf(x, venue.id, counterId);
    if (!c) throw fail(404, 'No such counter.');
    return c;
  };
  const requireService = async (x, venue, serviceId) => {
    const s = await serviceOf(x, venue, serviceId);
    if (!s || !s.active) throw fail(400, 'Pick one of the lines this place runs.');
    return s;
  };

  const logTo = (x, venueId, kind, { token = null, counter = null, detail = null, at = Date.now() } = {}) =>
    x.query('INSERT INTO events (venue_id, at, kind, token, counter, detail) VALUES ($1, $2, $3, $4, $5, $6)', [
      venueId,
      at,
      kind,
      token,
      counter,
      detail,
    ]);

  const linkCounter = (x, counterId, serviceId) =>
    x.query('INSERT INTO counter_services (counter_id, service_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [counterId, serviceId]);
  const setCounterTicket = (x, counterId, ticketId) => x.query('UPDATE counters SET current_ticket_id = $1 WHERE id = $2', [ticketId, counterId]);

  // ---------- writes (called inside venueTx, so the clinic is locked) ----------
  async function insertTicket(c, venue, { serviceId, name, lang, source, priority = 0, reason = null, transferredFrom = null, now }) {
    const day = dayKey(new Date(now), venue.time_zone);
    const { n } = await one(c, 'SELECT COALESCE(MAX(number), 0)::int + 1 AS n FROM tickets WHERE service_id = $1 AND day_key = $2', [serviceId, day]);
    const id = randomUUID();
    await c.query(
      `INSERT INTO tickets (id, venue_id, service_id, day_key, number, name, lang, source, status, priority, priority_reason, transferred_from, created_at, queued_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'waiting', $9, $10, $11, $12, $12)`,
      [id, venue.id, serviceId, day, n, name, lang, source, Boolean(priority), reason, transferredFrom, now],
    );
    return ticketOf(c, id);
  }

  async function closeCurrent(c, counter, outcome, now) {
    if (!counter.current_ticket_id) return null;
    const id = counter.current_ticket_id;
    await setCounterTicket(c, counter.id, null);
    const closed = await run(c, "UPDATE tickets SET status = $1, done_at = $2 WHERE id = $3 AND status = 'called'", [outcome, now, id]);
    return closed ? ticketOf(c, id) : null;
  }

  return {
    kind: 'postgres',
    pool,
    close: () => {
      closing = true;
      return pool.end();
    },
    tx,
    migrate: () => migrate(pool),

    getSetting: async (key) => (await one(pool, 'SELECT value FROM settings WHERE key = $1', [key]))?.value ?? null,
    setSetting: (key, value) =>
      pool.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]),

    async createVenue({ name, slug, services, counters, timeZone = 'Asia/Kolkata', staffKey, adminKey, defaultServiceSeconds, locked = false }) {
      const keys = { staffKey: staffKey ?? newKey(), adminKey: adminKey ?? newKey() };
      try {
        return await tx(async (c) => {
          if (await venueBy(c, 'slug', slug)) throw fail(409, 'That link name is taken.');
          const id = randomUUID();
          await c.query(
            `INSERT INTO venues (id, slug, name, time_zone, staff_key_hash, admin_key_hash, default_service_seconds, locked, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [id, slug, name, timeZone, hashKey(keys.staffKey), hashKey(keys.adminKey), defaultServiceSeconds ?? DEFAULT_SERVICE_SECONDS, Boolean(locked), Date.now()],
          );
          const serviceIds = [];
          for (const [i, s] of services.entries()) {
            const sid = randomUUID();
            await c.query('INSERT INTO services (id, venue_id, name, prefix, position) VALUES ($1, $2, $3, $4, $5)', [sid, id, s.name, s.prefix, i]);
            serviceIds.push(sid);
          }
          for (const [i, ct] of counters.entries()) {
            const cid = randomUUID();
            await c.query('INSERT INTO counters (id, venue_id, name, position) VALUES ($1, $2, $3, $4)', [cid, id, ct.name, i]);
            for (const idx of ct.services ?? services.map((_, j) => j)) await linkCounter(c, cid, serviceIds[idx]);
          }
          return { venue: await venueBy(c, 'id', id), ...keys };
        });
      } catch (err) {
        // Two clinics signing up with the same link name at the same moment.
        if (err?.code === UNIQUE_VIOLATION && err.constraint === 'venues_slug_key') throw fail(409, 'That link name is taken.');
        throw err;
      }
    },

    venue: (slug) => venueBy(pool, 'slug', slug),
    venueById: (id) => venueBy(pool, 'id', id),
    slugTaken: async (slug) => Boolean(await one(pool, 'SELECT 1 AS x FROM venues WHERE slug = $1', [slug])),

    checkKey: checkVenueKey,

    services: (venueId) => servicesOf(pool, venueId),
    counters: (venueId) => countersOf(pool, venueId),
    counter: (venueId, counterId) => counterOf(pool, venueId, counterId),
    ticket: (id) => ticketOf(pool, id),
    todaysTickets: (venue, now = Date.now()) => today(pool, venue, now),
    ticketsSince: (venue, since) =>
      all(pool, `${TICKET_SELECT} WHERE t.venue_id = $1 AND t.created_at >= $2 ORDER BY t.created_at, t.number, t.id`, [venue.id, since]),

    /** Recent visit lengths (seconds) per line, oldest first, for the rolling average. */
    async historyByService(venueId) {
      const rows = await all(
        pool,
        `SELECT service_id, (done_at - called_at) / 1000.0::float8 AS s FROM tickets
         WHERE venue_id = $1 AND status = 'done' AND transferred_to IS NULL AND called_at IS NOT NULL AND done_at IS NOT NULL
         ORDER BY done_at DESC LIMIT 400`,
        [venueId],
      );
      const out = {};
      for (const r of rows) (out[r.service_id] ??= []).push(r.s);
      for (const k of Object.keys(out)) out[k] = out[k].slice(0, 20).reverse();
      return out;
    },

    issueTicket(venue, { serviceId, name = null, lang = 'en', source = 'phone', priority = 0, reason = null, now = Date.now() }) {
      return venueTx(venue, async (c) => {
        await requireService(c, venue, serviceId);
        const ticket = await insertTicket(c, venue, { serviceId, name, lang, source, priority, reason, now });
        await logTo(c, venue.id, source === 'phone' ? 'joined' : `joined_${source}`, { token: labelOf(ticket), at: now, detail: ticket.service_name });
        return ticket;
      });
    },

    async leave(ticketId, now = Date.now()) {
      const t = await ticketOf(pool, ticketId);
      if (!t) return false;
      const ok = (await run(pool, "UPDATE tickets SET status = 'left', done_at = $1 WHERE id = $2 AND status = 'waiting'", [now, ticketId])) > 0;
      if (ok) await logTo(pool, t.venue_id, 'left', { token: labelOf(t), at: now });
      return ok;
    },

    /** Closes the counter's current visit (as done) and calls the next person in its lines. */
    callNext(venue, counterId, now = Date.now()) {
      return venueTx(venue, async (c) => {
        const counter = await requireCounter(c, venue, counterId);
        const finished = await closeCurrent(c, counter, 'done', now);
        let called = null;
        // The clinic is locked, but someone may leave the line on their phone meanwhile:
        // only a person still waiting can be called, otherwise take the next one.
        for (let attempt = 0; attempt < 5 && !called; attempt++) {
          const next = pickNext(await today(c, venue, now), counter.serviceIds);
          if (!next) break;
          const claimed = await run(
            c,
            "UPDATE tickets SET status = 'called', counter_id = $1, called_at = $2 WHERE id = $3 AND status = 'waiting'",
            [counter.id, now, next.id],
          );
          if (claimed) called = next;
        }
        if (called) {
          await setCounterTicket(c, counter.id, called.id);
          await logTo(c, venue.id, 'called', { token: labelOf(called), counter: counter.name, at: now });
        }
        return { counter, finished, called: called ? await ticketOf(c, called.id) : null };
      });
    },

    async callAgain(venue, counterId, now = Date.now()) {
      const counter = await requireCounter(pool, venue, counterId);
      if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter to call again.');
      const t = await ticketOf(pool, counter.current_ticket_id);
      await logTo(pool, venue.id, 'recalled', { token: labelOf(t), counter: counter.name, at: now });
      return { counter, ticket: t };
    },

    /** Ends the current visit without calling anyone: 'done' or 'no_show'. */
    finishCurrent(venue, counterId, outcome, now = Date.now()) {
      return venueTx(venue, async (c) => {
        const counter = await requireCounter(c, venue, counterId);
        const finished = await closeCurrent(c, counter, outcome, now);
        if (!finished) throw fail(409, 'Nobody is at this counter.');
        await logTo(c, venue.id, outcome === 'done' ? 'done' : 'no_show', { token: labelOf(finished), counter: counter.name, at: now });
        return { counter, finished };
      });
    },

    /** "Not here yet": back a few places the first time, missed the second time. */
    hold(venue, counterId, now = Date.now()) {
      return venueTx(venue, async (c) => {
        const counter = await requireCounter(c, venue, counterId);
        if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter.');
        const current = await ticketOf(c, counter.current_ticket_id);
        await setCounterTicket(c, counter.id, null);
        if (current.holds >= 1) {
          await c.query('UPDATE tickets SET status = $1, done_at = $2 WHERE id = $3', ['no_show', now, current.id]);
          await logTo(c, venue.id, 'no_show', { token: labelOf(current), counter: counter.name, at: now, detail: 'second time away' });
          return { counter, ticket: await ticketOf(c, current.id), outcome: 'no_show' };
        }
        const line = (await today(c, venue, now)).filter((t) => t.service_id === current.service_id);
        await c.query(
          "UPDATE tickets SET status = 'waiting', holds = holds + 1, queued_at = $1, counter_id = NULL, called_at = NULL WHERE id = $2",
          [holdQueuedAt(line, current, now), current.id],
        );
        await logTo(c, venue.id, 'held', { token: labelOf(current), counter: counter.name, at: now });
        return { counter, ticket: await ticketOf(c, current.id), outcome: 'held' };
      });
    },

    /** Sends the person at a counter on to another line, e.g. from the doctor to the pharmacy. */
    transfer(venue, counterId, serviceId, now = Date.now()) {
      return venueTx(venue, async (c) => {
        const counter = await requireCounter(c, venue, counterId);
        const service = await requireService(c, venue, serviceId);
        if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter.');
        const current = await ticketOf(c, counter.current_ticket_id);
        if (current.service_id === service.id) throw fail(400, 'They are already in that line.');
        const created = await insertTicket(c, venue, {
          serviceId: service.id,
          name: current.name,
          lang: current.lang,
          source: current.source,
          priority: current.priority,
          reason: current.priority_reason,
          transferredFrom: current.id,
          now,
        });
        await c.query("UPDATE tickets SET status = 'done', done_at = $1, transferred_to = $2 WHERE id = $3", [now, created.id, current.id]);
        await setCounterTicket(c, counter.id, null);
        await logTo(c, venue.id, 'transferred', { token: labelOf(current), counter: counter.name, at: now, detail: `${service.name} as ${labelOf(created)}` });
        return { counter, finished: await ticketOf(c, current.id), created };
      });
    },

    async setPriority(venue, ticketId, priority, reason = null) {
      const changed = await run(
        pool,
        "UPDATE tickets SET priority = $1, priority_reason = $2 WHERE id = $3 AND venue_id = $4 AND status = 'waiting'",
        [Boolean(priority), priority ? reason : null, ticketId, venue.id],
      );
      if (!changed) throw fail(409, 'Only someone still waiting can be moved up.');
      const t = await ticketOf(pool, ticketId);
      await logTo(pool, venue.id, priority ? 'priority' : 'priority_off', { token: labelOf(t), detail: reason });
      return t;
    },

    async setCounterStatus(venue, counterId, status) {
      const counter = await requireCounter(pool, venue, counterId);
      await pool.query('UPDATE counters SET status = $1 WHERE id = $2', [status, counter.id]);
      await logTo(pool, venue.id, status === 'open' ? 'opened' : 'paused', { counter: counter.name });
      return counterOf(pool, venue.id, counterId);
    },

    async rate(ticketId, rating, comment = null) {
      return (await run(pool, "UPDATE tickets SET rating = $1, comment = $2 WHERE id = $3 AND status = 'done' AND rating IS NULL", [rating, comment, ticketId])) > 0;
    },

    // ---------- settings ----------
    async updateVenue(venue, patch) {
      const fields = { name: 'name', notice: 'notice', intakeOpen: 'intake_open', announceLang: 'announce_lang' };
      const sets = [];
      const values = [];
      for (const [k, col] of Object.entries(fields)) {
        if (k in patch) {
          values.push(k === 'intakeOpen' ? Boolean(patch[k]) : patch[k]);
          sets.push(`${col} = $${values.length}`);
        }
      }
      if (sets.length) await pool.query(`UPDATE venues SET ${sets.join(', ')} WHERE id = $${values.length + 1}`, [...values, venue.id]);
      if ('intakeOpen' in patch) await logTo(pool, venue.id, patch.intakeOpen ? 'intake_open' : 'intake_closed');
      return venueBy(pool, 'id', venue.id);
    },

    async addService(venue, { name, prefix }) {
      const id = randomUUID();
      try {
        await pool.query(
          'INSERT INTO services (id, venue_id, name, prefix, position) VALUES ($1, $2, $3, $4, (SELECT COUNT(*) FROM services WHERE venue_id = $2))',
          [id, venue.id, name, prefix],
        );
      } catch (err) {
        if (err?.code === UNIQUE_VIOLATION) throw fail(409, `Another line already uses the letter ${prefix}.`);
        throw err;
      }
      return serviceOf(pool, venue, id);
    },

    async updateService(venue, serviceId, { name, active }) {
      const s = await serviceOf(pool, venue, serviceId);
      if (!s) throw fail(404, 'No such line.');
      if (active === false && s.active && (await servicesOf(pool, venue.id)).filter((x) => x.active).length === 1) {
        throw fail(409, 'Keep at least one line open.');
      }
      await pool.query('UPDATE services SET name = $1, active = $2 WHERE id = $3', [name ?? s.name, Boolean(active === undefined ? s.active : active), s.id]);
      return serviceOf(pool, venue, serviceId);
    },

    addCounter(venue, { name, serviceIds }) {
      return venueTx(venue, async (c) => {
        const id = randomUUID();
        await c.query('INSERT INTO counters (id, venue_id, name, position) VALUES ($1, $2, $3, (SELECT COUNT(*) FROM counters WHERE venue_id = $2))', [
          id,
          venue.id,
          name,
        ]);
        for (const sid of serviceIds) await linkCounter(c, id, (await requireService(c, venue, sid)).id);
        return counterOf(c, venue.id, id);
      });
    },

    updateCounter(venue, counterId, { name, serviceIds }) {
      return venueTx(venue, async (c) => {
        const counter = await requireCounter(c, venue, counterId);
        if (name) await c.query('UPDATE counters SET name = $1 WHERE id = $2', [name, counter.id]);
        if (serviceIds) {
          await c.query('DELETE FROM counter_services WHERE counter_id = $1', [counter.id]);
          for (const sid of serviceIds) await linkCounter(c, counter.id, (await requireService(c, venue, sid)).id);
        }
        return counterOf(c, venue.id, counterId);
      });
    },

    async rotateKey(venue, role) {
      const key = newKey();
      await pool.query(`UPDATE venues SET ${role === 'admin' ? 'admin_key_hash' : 'staff_key_hash'} = $1 WHERE id = $2`, [hashKey(key), venue.id]);
      await logTo(pool, venue.id, 'key_rotated', { detail: role });
      return key;
    },

    // ---------- demo history ----------
    countTickets: async (venueId) => (await one(pool, 'SELECT COUNT(*) AS n FROM tickets WHERE venue_id = $1', [venueId])).n,

    /** Bulk insert of finished past visits (the demo clinic's month), a few hundred rows per statement. */
    async insertHistory(rows) {
      const cols = HISTORY_COLUMNS;
      await tx(async (c) => {
        for (let i = 0; i < rows.length; i += HISTORY_BATCH) {
          const batch = rows.slice(i, i + HISTORY_BATCH);
          const values = [];
          const tuples = batch.map((r) => {
            const start = values.length;
            for (const col of cols) values.push(col === 'priority' ? Boolean(r.priority) : (r[col] ?? null));
            return `(${cols.map((_, j) => `$${start + j + 1}`).join(', ')})`;
          });
          await c.query(`INSERT INTO tickets (${cols.join(', ')}) VALUES ${tuples.join(', ')}`, values);
        }
      });
      return rows.length;
    },

    // ---------- activity and push ----------
    log: (venueId, kind, opts) => logTo(pool, venueId, kind, opts),
    events: (venueId, limit = 30) =>
      all(pool, 'SELECT at, kind, token, counter, detail FROM events WHERE venue_id = $1 ORDER BY id DESC LIMIT $2', [venueId, limit]),
    addSubscription: (ticketId, sub) =>
      pool.query(
        `INSERT INTO push_subscriptions (endpoint, ticket_id, subscription, created_at) VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (endpoint) DO UPDATE SET ticket_id = excluded.ticket_id, subscription = excluded.subscription`,
        [sub.endpoint, ticketId, JSON.stringify(sub), Date.now()],
      ),
    subscriptions: async (ticketId) => (await all(pool, 'SELECT subscription FROM push_subscriptions WHERE ticket_id = $1', [ticketId])).map((r) => r.subscription),
    removeSubscription: (endpoint) => pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]),
  };
}
