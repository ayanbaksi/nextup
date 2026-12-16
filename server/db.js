import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { dayKey, DEFAULT_SERVICE_SECONDS, holdQueuedAt, labelOf, pickNext } from './queue.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS venues (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  staff_key_hash TEXT NOT NULL,
  admin_key_hash TEXT NOT NULL,
  intake_open INTEGER NOT NULL DEFAULT 1,
  notice TEXT,
  announce_lang TEXT NOT NULL DEFAULT 'en',
  locked INTEGER NOT NULL DEFAULT 0,
  default_service_seconds INTEGER NOT NULL DEFAULT ${DEFAULT_SERVICE_SECONDS},
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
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

CREATE TABLE IF NOT EXISTS counter_services (
  counter_id TEXT NOT NULL REFERENCES counters(id) ON DELETE CASCADE,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  PRIMARY KEY (counter_id, service_id)
);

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
  priority INTEGER NOT NULL DEFAULT 0,
  priority_reason TEXT,
  holds INTEGER NOT NULL DEFAULT 0,
  counter_id TEXT,
  transferred_from TEXT,
  transferred_to TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  called_at INTEGER,
  done_at INTEGER,
  UNIQUE (service_id, day_key, number)
);
CREATE INDEX IF NOT EXISTS tickets_day ON tickets (venue_id, day_key);
CREATE INDEX IF NOT EXISTS tickets_created ON tickets (venue_id, created_at);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  token TEXT,
  counter TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_venue ON events (venue_id, at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  subscription TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

export const hashKey = (key) => createHash('sha256').update(key).digest('hex');
export const newKey = () => randomBytes(18).toString('base64url');

export const fail = (status, message) => Object.assign(new Error(message), { status });

/** Staff screens accept the staff key or the admin key; settings need the admin key. */
export function checkVenueKey(venue, key, role = 'staff') {
  if (!venue || typeof key !== 'string' || !key) return false;
  const given = Buffer.from(hashKey(key), 'hex');
  const match = (hash) => {
    const h = Buffer.from(hash, 'hex');
    return h.length === given.length && timingSafeEqual(h, given);
  };
  return role === 'admin' ? match(venue.admin_key_hash) : match(venue.staff_key_hash) || match(venue.admin_key_hash);
}

const TICKET_COLUMNS = 't.*, s.prefix AS prefix, s.name AS service_name';

/** Columns of a seeded past visit, shared by both storage engines. */
export const HISTORY_COLUMNS = [
  'id', 'venue_id', 'service_id', 'day_key', 'number', 'name', 'lang', 'source', 'status', 'priority', 'priority_reason',
  'counter_id', 'transferred_from', 'transferred_to', 'rating', 'created_at', 'queued_at', 'called_at', 'done_at',
];

/**
 * SQLite storage, built into Node 22. Used for local runs, the tests and single-server deploys.
 * Methods return plain values; callers `await` them so the PostgreSQL store (async, postgres.js) is a drop-in swap.
 */
export function openDatabase(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  const q = {
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    venueBySlug: db.prepare('SELECT * FROM venues WHERE slug = ?'),
    venueById: db.prepare('SELECT * FROM venues WHERE id = ?'),
    insertVenue: db.prepare(
      `INSERT INTO venues (id, slug, name, time_zone, staff_key_hash, admin_key_hash, default_service_seconds, locked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertService: db.prepare('INSERT INTO services (id, venue_id, name, prefix, position) VALUES (?, ?, ?, ?, ?)'),
    services: db.prepare('SELECT * FROM services WHERE venue_id = ? ORDER BY position'),
    service: db.prepare('SELECT * FROM services WHERE id = ? AND venue_id = ?'),
    insertCounter: db.prepare('INSERT INTO counters (id, venue_id, name, position) VALUES (?, ?, ?, ?)'),
    linkCounter: db.prepare('INSERT OR IGNORE INTO counter_services (counter_id, service_id) VALUES (?, ?)'),
    unlinkCounter: db.prepare('DELETE FROM counter_services WHERE counter_id = ?'),
    counters: db.prepare('SELECT * FROM counters WHERE venue_id = ? ORDER BY position'),
    counter: db.prepare('SELECT * FROM counters WHERE id = ? AND venue_id = ?'),
    counterLinks: db.prepare(
      'SELECT cs.counter_id, cs.service_id FROM counter_services cs JOIN counters c ON c.id = cs.counter_id WHERE c.venue_id = ?',
    ),
    setCounterTicket: db.prepare('UPDATE counters SET current_ticket_id = ? WHERE id = ?'),
    setCounterStatus: db.prepare('UPDATE counters SET status = ? WHERE id = ?'),
    ticket: db.prepare(`SELECT ${TICKET_COLUMNS} FROM tickets t JOIN services s ON s.id = t.service_id WHERE t.id = ?`),
    todaysTickets: db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM tickets t JOIN services s ON s.id = t.service_id
       WHERE t.venue_id = ? AND t.day_key = ? ORDER BY t.created_at`,
    ),
    ticketsSince: db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM tickets t JOIN services s ON s.id = t.service_id
       WHERE t.venue_id = ? AND t.created_at >= ? ORDER BY t.created_at`,
    ),
    maxNumber: db.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM tickets WHERE service_id = ? AND day_key = ?'),
    insertTicket: db.prepare(
      `INSERT INTO tickets (id, venue_id, service_id, day_key, number, name, lang, source, status, priority, priority_reason, transferred_from, created_at, queued_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
    ),
    callTicket: db.prepare("UPDATE tickets SET status = 'called', counter_id = ?, called_at = ? WHERE id = ?"),
    finishTicket: db.prepare('UPDATE tickets SET status = ?, done_at = ? WHERE id = ?'),
    requeue: db.prepare("UPDATE tickets SET status = 'waiting', holds = holds + 1, queued_at = ?, counter_id = NULL, called_at = NULL WHERE id = ?"),
    markTransferred: db.prepare("UPDATE tickets SET status = 'done', done_at = ?, transferred_to = ? WHERE id = ?"),
    leaveTicket: db.prepare("UPDATE tickets SET status = 'left', done_at = ? WHERE id = ? AND status = 'waiting'"),
    setPriority: db.prepare("UPDATE tickets SET priority = ?, priority_reason = ? WHERE id = ? AND venue_id = ? AND status = 'waiting'"),
    rate: db.prepare("UPDATE tickets SET rating = ?, comment = ? WHERE id = ? AND status = 'done' AND rating IS NULL"),
    history: db.prepare(
      `SELECT service_id, (done_at - called_at) / 1000.0 AS s FROM tickets
       WHERE venue_id = ? AND status = 'done' AND transferred_to IS NULL AND called_at IS NOT NULL AND done_at IS NOT NULL
       ORDER BY done_at DESC LIMIT 400`,
    ),
    insertEvent: db.prepare('INSERT INTO events (venue_id, at, kind, token, counter, detail) VALUES (?, ?, ?, ?, ?, ?)'),
    events: db.prepare('SELECT at, kind, token, counter, detail FROM events WHERE venue_id = ? ORDER BY id DESC LIMIT ?'),
    insertSub: db.prepare(
      `INSERT INTO push_subscriptions (endpoint, ticket_id, subscription, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET ticket_id = excluded.ticket_id, subscription = excluded.subscription`,
    ),
    subs: db.prepare('SELECT endpoint, subscription FROM push_subscriptions WHERE ticket_id = ?'),
    removeSub: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
  };

  const servicesOf = (venueId) => q.services.all(venueId);
  const countersOf = (venueId) => {
    const links = q.counterLinks.all(venueId);
    return q.counters.all(venueId).map((c) => ({
      ...c,
      serviceIds: links.filter((l) => l.counter_id === c.id).map((l) => l.service_id),
    }));
  };
  const counterOf = (venueId, counterId) => countersOf(venueId).find((c) => c.id === counterId) ?? null;
  const today = (venue, now) => q.todaysTickets.all(venue.id, dayKey(new Date(now), venue.time_zone));

  const requireCounter = (venue, counterId) => {
    const c = counterOf(venue.id, counterId);
    if (!c) throw fail(404, 'No such counter.');
    return c;
  };

  const requireService = (venue, serviceId) => {
    const s = q.service.get(serviceId, venue.id);
    if (!s || !s.active) throw fail(400, 'Pick one of the lines this place runs.');
    return s;
  };

  const log = (venueId, kind, { token = null, counter = null, detail = null, at = Date.now() } = {}) =>
    q.insertEvent.run(venueId, at, kind, token, counter, detail);

  function insertTicket(venue, { serviceId, name, lang, source, priority = 0, reason = null, transferredFrom = null, now }) {
    const day = dayKey(new Date(now), venue.time_zone);
    const number = q.maxNumber.get(serviceId, day).n + 1;
    const id = randomUUID();
    q.insertTicket.run(id, venue.id, serviceId, day, number, name, lang, source, priority ? 1 : 0, reason, transferredFrom, now, now);
    return q.ticket.get(id);
  }

  function closeCurrent(counter, outcome, now) {
    if (!counter.current_ticket_id) return null;
    const current = q.ticket.get(counter.current_ticket_id);
    q.setCounterTicket.run(null, counter.id);
    if (current && current.status === 'called') {
      q.finishTicket.run(outcome, now, current.id);
      return q.ticket.get(current.id);
    }
    return null;
  }

  return {
    kind: 'sqlite',
    raw: db,
    close: () => db.close(),
    tx,

    getSetting: (key) => q.getSetting.get(key)?.value ?? null,
    setSetting: (key, value) => q.setSetting.run(key, value),

    createVenue({ name, slug, services, counters, timeZone = 'Asia/Kolkata', staffKey, adminKey, defaultServiceSeconds, locked = false }) {
      const keys = { staffKey: staffKey ?? newKey(), adminKey: adminKey ?? newKey() };
      return tx(() => {
        if (q.venueBySlug.get(slug)) throw fail(409, 'That link name is taken.');
        const id = randomUUID();
        q.insertVenue.run(id, slug, name, timeZone, hashKey(keys.staffKey), hashKey(keys.adminKey), defaultServiceSeconds ?? DEFAULT_SERVICE_SECONDS, locked ? 1 : 0, Date.now());
        const serviceIds = services.map((s, i) => {
          const sid = randomUUID();
          q.insertService.run(sid, id, s.name, s.prefix, i);
          return sid;
        });
        counters.forEach((c, i) => {
          const cid = randomUUID();
          q.insertCounter.run(cid, id, c.name, i);
          for (const idx of c.services ?? services.map((_, j) => j)) q.linkCounter.run(cid, serviceIds[idx]);
        });
        return { venue: q.venueBySlug.get(slug), ...keys };
      });
    },

    venue: (slug) => q.venueBySlug.get(slug),
    venueById: (id) => q.venueById.get(id),
    slugTaken: (slug) => Boolean(q.venueBySlug.get(slug)),

    checkKey: checkVenueKey,

    services: servicesOf,
    counters: countersOf,
    counter: counterOf,
    ticket: (id) => q.ticket.get(id),
    todaysTickets: (venue, now = Date.now()) => today(venue, now),
    ticketsSince: (venue, since) => q.ticketsSince.all(venue.id, since),

    /** Recent visit lengths (seconds) per line, oldest first, for the rolling average. */
    historyByService(venueId) {
      const out = {};
      for (const r of q.history.all(venueId)) (out[r.service_id] ??= []).push(r.s);
      for (const k of Object.keys(out)) out[k] = out[k].slice(0, 20).reverse();
      return out;
    },

    issueTicket(venue, { serviceId, name = null, lang = 'en', source = 'phone', priority = 0, reason = null, now = Date.now() }) {
      return tx(() => {
        requireService(venue, serviceId);
        const ticket = insertTicket(venue, { serviceId, name, lang, source, priority, reason, now });
        log(venue.id, source === 'phone' ? 'joined' : `joined_${source}`, { token: labelOf(ticket), at: now, detail: ticket.service_name });
        return ticket;
      });
    },

    leave(ticketId, now = Date.now()) {
      const t = q.ticket.get(ticketId);
      const ok = q.leaveTicket.run(now, ticketId).changes > 0;
      if (ok) log(t.venue_id, 'left', { token: labelOf(t), at: now });
      return ok;
    },

    /** Closes the counter's current visit (as done) and calls the next person in its lines. */
    callNext(venue, counterId, now = Date.now()) {
      return tx(() => {
        const counter = requireCounter(venue, counterId);
        const finished = closeCurrent(counter, 'done', now);
        const next = pickNext(today(venue, now), counter.serviceIds);
        if (next) {
          q.callTicket.run(counter.id, now, next.id);
          q.setCounterTicket.run(next.id, counter.id);
          log(venue.id, 'called', { token: labelOf(next), counter: counter.name, at: now });
        }
        return { counter, finished, called: next ? q.ticket.get(next.id) : null };
      });
    },

    callAgain(venue, counterId, now = Date.now()) {
      const counter = requireCounter(venue, counterId);
      if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter to call again.');
      const t = q.ticket.get(counter.current_ticket_id);
      log(venue.id, 'recalled', { token: labelOf(t), counter: counter.name, at: now });
      return { counter, ticket: t };
    },

    /** Ends the current visit without calling anyone: 'done' or 'no_show'. */
    finishCurrent(venue, counterId, outcome, now = Date.now()) {
      return tx(() => {
        const counter = requireCounter(venue, counterId);
        const finished = closeCurrent(counter, outcome, now);
        if (!finished) throw fail(409, 'Nobody is at this counter.');
        log(venue.id, outcome === 'done' ? 'done' : 'no_show', { token: labelOf(finished), counter: counter.name, at: now });
        return { counter, finished };
      });
    },

    /**
     * "Not here yet": the first time, the person goes back a few places in the same line;
     * the second time it counts as missed.
     */
    hold(venue, counterId, now = Date.now()) {
      return tx(() => {
        const counter = requireCounter(venue, counterId);
        if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter.');
        const current = q.ticket.get(counter.current_ticket_id);
        q.setCounterTicket.run(null, counter.id);
        if (current.holds >= 1) {
          q.finishTicket.run('no_show', now, current.id);
          log(venue.id, 'no_show', { token: labelOf(current), counter: counter.name, at: now, detail: 'second time away' });
          return { counter, ticket: q.ticket.get(current.id), outcome: 'no_show' };
        }
        const line = today(venue, now).filter((t) => t.service_id === current.service_id);
        q.requeue.run(holdQueuedAt(line, current, now), current.id);
        log(venue.id, 'held', { token: labelOf(current), counter: counter.name, at: now });
        return { counter, ticket: q.ticket.get(current.id), outcome: 'held' };
      });
    },

    /** Sends the person at a counter on to another line, e.g. from the doctor to the pharmacy. */
    transfer(venue, counterId, serviceId, now = Date.now()) {
      return tx(() => {
        const counter = requireCounter(venue, counterId);
        const service = requireService(venue, serviceId);
        if (!counter.current_ticket_id) throw fail(409, 'Nobody is at this counter.');
        const current = q.ticket.get(counter.current_ticket_id);
        if (current.service_id === service.id) throw fail(400, 'They are already in that line.');
        const created = insertTicket(venue, {
          serviceId: service.id,
          name: current.name,
          lang: current.lang,
          source: current.source,
          priority: current.priority,
          reason: current.priority_reason,
          transferredFrom: current.id,
          now,
        });
        q.markTransferred.run(now, created.id, current.id);
        q.setCounterTicket.run(null, counter.id);
        log(venue.id, 'transferred', { token: labelOf(current), counter: counter.name, at: now, detail: `${service.name} as ${labelOf(created)}` });
        return { counter, finished: q.ticket.get(current.id), created };
      });
    },

    setPriority(venue, ticketId, priority, reason = null) {
      const changed = q.setPriority.run(priority ? 1 : 0, priority ? reason : null, ticketId, venue.id).changes > 0;
      if (!changed) throw fail(409, 'Only someone still waiting can be moved up.');
      const t = q.ticket.get(ticketId);
      log(venue.id, priority ? 'priority' : 'priority_off', { token: labelOf(t), detail: reason });
      return t;
    },

    setCounterStatus(venue, counterId, status) {
      const counter = requireCounter(venue, counterId);
      q.setCounterStatus.run(status, counter.id);
      log(venue.id, status === 'open' ? 'opened' : 'paused', { counter: counter.name });
      return counterOf(venue.id, counterId);
    },

    rate(ticketId, rating, comment = null) {
      return q.rate.run(rating, comment, ticketId).changes > 0;
    },

    // ---------- settings ----------
    updateVenue(venue, patch) {
      const fields = { name: 'name', notice: 'notice', intakeOpen: 'intake_open', announceLang: 'announce_lang' };
      const sets = [];
      const values = [];
      for (const [k, col] of Object.entries(fields)) {
        if (k in patch) {
          sets.push(`${col} = ?`);
          values.push(k === 'intakeOpen' ? (patch[k] ? 1 : 0) : patch[k]);
        }
      }
      if (sets.length) db.prepare(`UPDATE venues SET ${sets.join(', ')} WHERE id = ?`).run(...values, venue.id);
      if ('intakeOpen' in patch) log(venue.id, patch.intakeOpen ? 'intake_open' : 'intake_closed');
      return q.venueById.get(venue.id);
    },

    addService(venue, { name, prefix }) {
      const id = randomUUID();
      try {
        q.insertService.run(id, venue.id, name, prefix, servicesOf(venue.id).length);
      } catch {
        throw fail(409, `Another line already uses the letter ${prefix}.`);
      }
      return q.service.get(id, venue.id);
    },

    updateService(venue, serviceId, { name, active }) {
      const s = q.service.get(serviceId, venue.id);
      if (!s) throw fail(404, 'No such line.');
      if (active === false && servicesOf(venue.id).filter((x) => x.active).length === 1 && s.active) {
        throw fail(409, 'Keep at least one line open.');
      }
      db.prepare('UPDATE services SET name = ?, active = ? WHERE id = ?').run(name ?? s.name, active === undefined ? s.active : active ? 1 : 0, s.id);
      return q.service.get(serviceId, venue.id);
    },

    addCounter(venue, { name, serviceIds }) {
      return tx(() => {
        const id = randomUUID();
        q.insertCounter.run(id, venue.id, name, countersOf(venue.id).length);
        for (const sid of serviceIds) q.linkCounter.run(id, requireService(venue, sid).id);
        return counterOf(venue.id, id);
      });
    },

    updateCounter(venue, counterId, { name, serviceIds }) {
      return tx(() => {
        const c = requireCounter(venue, counterId);
        if (name) db.prepare('UPDATE counters SET name = ? WHERE id = ?').run(name, c.id);
        if (serviceIds) {
          q.unlinkCounter.run(c.id);
          for (const sid of serviceIds) q.linkCounter.run(c.id, requireService(venue, sid).id);
        }
        return counterOf(venue.id, counterId);
      });
    },

    rotateKey(venue, role) {
      const key = newKey();
      db.prepare(`UPDATE venues SET ${role === 'admin' ? 'admin_key_hash' : 'staff_key_hash'} = ? WHERE id = ?`).run(hashKey(key), venue.id);
      log(venue.id, 'key_rotated', { detail: role });
      return key;
    },

    // ---------- demo history ----------
    countTickets: (venueId) => db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE venue_id = ?').get(venueId).n,

    /** Bulk insert of finished past visits, used to seed the demo clinic. */
    insertHistory(rows) {
      const cols = HISTORY_COLUMNS;
      const insert = db.prepare(`INSERT INTO tickets (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
      tx(() => {
        for (const r of rows) insert.run(...cols.map((c) => r[c] ?? null));
      });
      return rows.length;
    },

    // ---------- activity and push ----------
    log,
    events: (venueId, limit = 30) => q.events.all(venueId, limit),
    addSubscription: (ticketId, sub) => q.insertSub.run(sub.endpoint, ticketId, JSON.stringify(sub), Date.now()),
    subscriptions: (ticketId) => q.subs.all(ticketId).map((r) => JSON.parse(r.subscription)),
    removeSubscription: (endpoint) => q.removeSub.run(endpoint),
  };
}
