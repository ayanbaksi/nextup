import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { computeAnalytics, computeStats, labelOf, orderWaiting, publicSnapshot, ticketView } from './queue.js';
import { weekForecast } from './planner.js';
import { isLang } from './i18n.js';
import { createPush } from './push.js';

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const PREFIX_RE = /^[A-Z]{1,2}$/;
const DAY_MS = 86_400_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const cleanText = (value, max, label = 'Text') => {
  if (value == null) return null;
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text.`);
  const v = value.replace(/\s+/g, ' ').trim();
  if (v.length > max) throw new HttpError(400, `${label} must be under ${max} characters.`);
  return v || null;
};

const cleanPrefix = (value) => {
  const p = String(value ?? '').trim().toUpperCase();
  if (!PREFIX_RE.test(p)) throw new HttpError(400, 'A line letter is one or two letters, like C or LB.');
  return p;
};

export const slugify = (name) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'venue';

/** A tiny fixed-window limiter, enough to stop one phone flooding a queue. */
export function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, _res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || now - entry.start > windowMs) {
      if (hits.size > 10_000) hits.clear();
      hits.set(req.ip, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) return next(new HttpError(429, 'Too many requests from this device. Try again in a minute.'));
    return next();
  };
}

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  // Guard against formula injection when the file is opened in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function createApp({ db, publicUrl, joinLimit = { windowMs: 60_000, max: 6 }, venueLimit = { windowMs: 60 * 60_000, max: 10 }, pushSend } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'SAMEORIGIN',
    });
    next();
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: false } });
  const push = createPush({ db, send: pushSend });
  const warned = new Set(); // tickets already told "almost your turn"

  // ---------- views ----------
  const snapshotFor = async (venue, tickets) => {
    const [all, services, counters, historyByService] = await Promise.all([
      tickets ?? db.todaysTickets(venue),
      db.services(venue.id),
      db.counters(venue.id),
      db.historyByService(venue.id),
    ]);
    return publicSnapshot({ venue, services, counters, tickets: all, historyByService });
  };

  const staffViewFor = async (venue) => {
    const tickets = await db.todaysTickets(venue);
    const snapshot = await snapshotFor(venue, tickets);
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const [services, counters, activity] = await Promise.all([db.services(venue.id), db.counters(venue.id), db.events(venue.id, 25)]);
    return {
      ...snapshot,
      allServices: services.map((s, i) => ({ id: s.id, name: s.name, prefix: s.prefix, tone: i % 8, active: Boolean(s.active) })),
      counters: counters.map((c) => {
        const t = c.current_ticket_id ? byId.get(c.current_ticket_id) : null;
        return {
          id: c.id,
          name: c.name,
          status: c.status,
          serviceIds: c.serviceIds,
          current: t
            ? { id: t.id, token: labelOf(t), name: t.name, calledAt: t.called_at, serviceId: t.service_id, held: t.holds > 0, priority: Boolean(t.priority) }
            : null,
        };
      }),
      queue: orderWaiting(tickets).map((t) => ({
        id: t.id,
        token: labelOf(t),
        name: t.name,
        serviceId: t.service_id,
        priority: Boolean(t.priority),
        reason: t.priority_reason,
        held: t.holds > 0,
        source: t.source,
        transferred: Boolean(t.transferred_from),
        joinedAt: t.created_at,
        queuedAt: t.queued_at,
      })),
      recent: tickets
        .filter((t) => ['done', 'no_show', 'left'].includes(t.status))
        .sort((a, b) => b.done_at - a.done_at)
        .slice(0, 8)
        .map((t) => ({ id: t.id, token: labelOf(t), name: t.name, status: t.transferred_to ? 'moved' : t.status, at: t.done_at })),
      activity,
      stats: computeStats(tickets, { timeZone: venue.time_zone }),
    };
  };

  /** Pushes fresh views to every screen watching this venue, and phone alerts where due. */
  const broadcast = async (venue, changed = []) => {
    const tickets = await db.todaysTickets(venue);
    const snapshot = await snapshotFor(venue, tickets);
    io.to(`v:${venue.slug}`).emit('snapshot', snapshot);
    if (io.sockets.adapter.rooms.get(`s:${venue.slug}`)?.size) io.to(`s:${venue.slug}`).emit('staff', await staffViewFor(venue));
    for (const t of changed.filter(Boolean)) io.to(`t:${t.id}`).emit('ticket', ticketView(await db.ticket(t.id), snapshot));

    // "Almost your turn": one push to whoever is now second in each line.
    for (const line of snapshot.services) {
      const second = orderWaiting(tickets.filter((t) => t.service_id === line.id))[1];
      if (second && !warned.has(second.id)) {
        warned.add(second.id);
        push.notify(second, 'soon').catch(() => {});
      }
    }
    if (warned.size > 5000) warned.clear();
    return snapshot;
  };

  const announce = (venue, ticket, counter, again = false) =>
    io.to(`v:${venue.slug}`).emit('announce', { token: labelOf(ticket), counter: counter.name, again });

  // ---------- helpers ----------
  const loadVenue = async (req, _res, next) => {
    const venue = await db.venue(req.params.slug);
    if (!venue) return next(new HttpError(404, 'No queue with that link.'));
    req.venue = venue;
    next();
  };

  const requireRole = (role) => (req, _res, next) => {
    const key = req.get(role === 'admin' ? 'x-admin-key' : 'x-staff-key') ?? req.get('x-admin-key');
    if (!db.checkKey(req.venue, key, role)) {
      return next(new HttpError(401, role === 'admin' ? 'That admin key does not match this queue.' : 'That staff key does not match this queue.'));
    }
    next();
  };

  const notLocked = (req, _res, next) =>
    req.venue.locked ? next(new HttpError(403, 'The demo clinic’s settings are read-only. Set up your own queue to try them.')) : next();

  const originOf = (req) => publicUrl ?? `${req.protocol}://${req.get('host')}`;
  const ticketOr404 = async (id) => {
    const t = await db.ticket(id);
    if (!t) throw new HttpError(404, 'This token is no longer in the system.');
    return t;
  };

  // ---------- public routes ----------
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/push/public-key', async (_req, res) => res.json({ publicKey: await push.publicKey() }));

  app.post('/api/venues', rateLimit(venueLimit), async (req, res) => {
    const name = cleanText(req.body?.name, 60, 'The name');
    if (!name) throw new HttpError(400, 'Give the place a name.');

    const services = Array.isArray(req.body?.services) && req.body.services.length
      ? req.body.services.map((s) => ({ name: cleanText(s?.name, 30, 'A line name'), prefix: cleanPrefix(s?.prefix) }))
      : [{ name: 'General', prefix: 'A' }];
    if (services.some((s) => !s.name) || services.length > 8) throw new HttpError(400, 'Add between 1 and 8 lines, each with a name.');
    if (new Set(services.map((s) => s.prefix)).size !== services.length) throw new HttpError(400, 'Each line needs its own letter.');

    const counters = Array.isArray(req.body?.counters) ? req.body.counters : [];
    if (counters.length < 1 || counters.length > 16) throw new HttpError(400, 'Add between 1 and 16 counters.');
    const cleanCounters = counters.map((c) => {
      const cname = cleanText(typeof c === 'string' ? c : c?.name, 24, 'A counter name');
      if (!cname) throw new HttpError(400, 'Every counter needs a name.');
      const idx = typeof c === 'object' && Array.isArray(c.services) ? c.services.filter((i) => Number.isInteger(i) && i >= 0 && i < services.length) : null;
      return { name: cname, services: idx?.length ? idx : undefined };
    });

    let slug = req.body?.slug ? String(req.body.slug).toLowerCase() : null;
    if (slug && !SLUG_RE.test(slug)) throw new HttpError(400, 'Links use 3 to 40 lowercase letters, numbers and dashes.');
    if (!slug) {
      slug = slugify(name);
      if (slug.length < 3 || (await db.slugTaken(slug))) slug = `${slug}-${randomBytes(2).toString('hex')}`;
    }
    const { venue, staffKey, adminKey } = await db.createVenue({ name, slug, services, counters: cleanCounters });
    res.status(201).json({ slug: venue.slug, name: venue.name, staffKey, adminKey });
  });

  app.get('/api/venues/:slug', loadVenue, async (req, res) => res.json(await snapshotFor(req.venue)));

  app.get('/api/venues/:slug/qr.svg', loadVenue, async (req, res) => {
    const target = req.query.t && typeof req.query.t === 'string' && /^[0-9a-f-]{36}$/.test(req.query.t) ? `/t/${req.query.t}` : `/v/${req.venue.slug}`;
    const svg = await QRCode.toString(`${originOf(req)}${target}`, { type: 'svg', margin: 1, color: { dark: '#121A2B', light: '#0000' } });
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
  });

  app.post('/api/venues/:slug/tickets', rateLimit(joinLimit), loadVenue, async (req, res) => {
    if (!req.venue.intake_open) throw new HttpError(409, req.venue.notice || 'This place is not giving out new tokens right now.');
    const lang = isLang(req.body?.lang) ? req.body.lang : 'en';
    const source = 'phone';
    const ticket = await db.issueTicket(req.venue, {
      serviceId: String(req.body?.serviceId ?? ''),
      name: cleanText(req.body?.name, 40, 'Your name'),
      lang,
      source,
    });
    const snapshot = await broadcast(req.venue);
    res.status(201).json(ticketView(ticket, snapshot));
  });

  app.get('/api/tickets/:id', async (req, res) => {
    const ticket = await ticketOr404(req.params.id);
    const venue = await db.venueById(ticket.venue_id);
    res.json({ venue: { slug: venue.slug, name: venue.name }, ticket: ticketView(ticket, await snapshotFor(venue)) });
  });

  app.delete('/api/tickets/:id', async (req, res) => {
    const ticket = await ticketOr404(req.params.id);
    if (!(await db.leave(ticket.id))) throw new HttpError(409, 'Only a waiting token can leave the line.');
    await broadcast(await db.venueById(ticket.venue_id), [ticket]);
    res.status(204).end();
  });

  app.post('/api/tickets/:id/feedback', async (req, res) => {
    const ticket = await ticketOr404(req.params.id);
    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, 'A rating is a whole number from 1 to 5.');
    if (!(await db.rate(ticket.id, rating, cleanText(req.body?.comment, 280, 'Your comment')))) {
      throw new HttpError(409, 'You can rate a visit once, after it is complete.');
    }
    res.status(204).end();
  });

  app.post('/api/tickets/:id/push', async (req, res) => {
    const ticket = await ticketOr404(req.params.id);
    const sub = req.body?.subscription;
    const endpoint = sub?.endpoint;
    if (typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      throw new HttpError(400, 'That is not a push subscription.');
    }
    if (!['waiting', 'called'].includes(ticket.status)) throw new HttpError(409, 'This token is no longer waiting.');
    await db.addSubscription(ticket.id, { endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } });
    warned.delete(ticket.id); // so a phone that turns alerts on late still hears "almost your turn"
    res.status(204).end();
  });

  // ---------- staff routes ----------
  const staff = express.Router({ mergeParams: true });
  staff.use(loadVenue, requireRole('staff'));

  staff.get('/', async (req, res) => res.json(await staffViewFor(req.venue)));

  staff.post('/counters/:counterId/next', async (req, res) => {
    const { counter, finished, called } = await db.callNext(req.venue, req.params.counterId);
    await broadcast(req.venue, [finished, called]);
    if (called) {
      announce(req.venue, called, counter);
      push.notify(called, 'called', { counter: counter.name }).catch(() => {});
    }
    res.json({ called: called ? labelOf(called) : null });
  });

  staff.post('/counters/:counterId/recall', async (req, res) => {
    const { counter, ticket } = await db.callAgain(req.venue, req.params.counterId);
    announce(req.venue, ticket, counter, true);
    io.to(`t:${ticket.id}`).emit('recall', { counter: counter.name });
    push.notify(ticket, 'recalled', { counter: counter.name }).catch(() => {});
    await broadcast(req.venue);
    res.json({ recalled: labelOf(ticket) });
  });

  for (const [route, outcome] of [['done', 'done'], ['no-show', 'no_show']]) {
    staff.post(`/counters/:counterId/${route}`, async (req, res) => {
      const { finished } = await db.finishCurrent(req.venue, req.params.counterId, outcome);
      await broadcast(req.venue, [finished]);
      res.json({ finished: labelOf(finished) });
    });
  }

  staff.post('/counters/:counterId/hold', async (req, res) => {
    const { ticket, outcome } = await db.hold(req.venue, req.params.counterId);
    warned.delete(ticket.id);
    await broadcast(req.venue, [ticket]);
    res.json({ token: labelOf(ticket), outcome });
  });

  staff.post('/counters/:counterId/transfer', async (req, res) => {
    const { finished, created } = await db.transfer(req.venue, req.params.counterId, String(req.body?.serviceId ?? ''));
    for (const sub of await db.subscriptions(finished.id)) await db.addSubscription(created.id, sub);
    await broadcast(req.venue, [finished, created]);
    push.notify(created, 'moved', { line: created.service_name }).catch(() => {});
    res.json({ from: labelOf(finished), to: labelOf(created), ticketId: created.id });
  });

  staff.post('/counters/:counterId/status', async (req, res) => {
    const status = req.body?.status;
    if (!['open', 'paused'].includes(status)) throw new HttpError(400, 'Status is open or paused.');
    await db.setCounterStatus(req.venue, req.params.counterId, status);
    await broadcast(req.venue);
    res.json({ status });
  });

  // A walk-in added at the front desk, for people without a smartphone.
  staff.post('/tickets', async (req, res) => {
    const ticket = await db.issueTicket(req.venue, {
      serviceId: String(req.body?.serviceId ?? ''),
      name: cleanText(req.body?.name, 40, 'The name'),
      lang: isLang(req.body?.lang) ? req.body.lang : req.venue.announce_lang,
      source: req.body?.source === 'kiosk' ? 'kiosk' : 'desk', // the kiosk tablet signs in with the staff key
      priority: req.body?.priority ? 1 : 0,
      reason: req.body?.priority ? cleanText(req.body?.reason, 40, 'The reason') : null,
    });
    const snapshot = await broadcast(req.venue);
    res.status(201).json(ticketView(ticket, snapshot));
  });

  staff.post('/tickets/:ticketId/priority', async (req, res) => {
    const t = await db.setPriority(req.venue, req.params.ticketId, Boolean(req.body?.priority), cleanText(req.body?.reason, 40, 'The reason'));
    await broadcast(req.venue, [t]);
    res.json({ token: labelOf(t), priority: Boolean(t.priority) });
  });

  staff.get('/analytics', async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    const [tickets, services, counters] = await Promise.all([
      db.ticketsSince(req.venue, Date.now() - (days + 1) * DAY_MS),
      db.services(req.venue.id),
      db.counters(req.venue.id),
    ]);
    res.json(computeAnalytics(tickets, { days, timeZone: req.venue.time_zone, services, counters }));
  });

  /** The coming week, hour by hour, from the last four. The browser does the what-if maths on top. */
  staff.get('/plan', async (req, res) => {
    const [tickets, services, counters] = await Promise.all([
      db.ticketsSince(req.venue, Date.now() - 29 * DAY_MS),
      db.services(req.venue.id),
      db.counters(req.venue.id),
    ]);
    const forecast = weekForecast(tickets, { services, timeZone: req.venue.time_zone });
    const fallback = req.venue.default_service_seconds;
    res.json({
      ...forecast,
      lines: services
        .map((s, i) => ({ id: s.id, name: s.name, prefix: s.prefix, tone: i % 8, active: Boolean(s.active), visitSeconds: forecast.visitSeconds[s.id] ?? fallback }))
        .filter((s) => s.active),
      rooms: counters.map((c) => ({ id: c.id, name: c.name, serviceIds: c.serviceIds })),
    });
  });

  staff.get('/export.csv', async (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const tickets = await db.ticketsSince(req.venue, Date.now() - days * DAY_MS);
    const counters = new Map((await db.counters(req.venue.id)).map((c) => [c.id, c.name]));
    const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
    const header = ['day', 'token', 'line', 'source', 'priority', 'status', 'counter', 'joined_at', 'called_at', 'finished_at', 'wait_minutes', 'visit_minutes', 'rating'];
    const lines = tickets.map((t) =>
      [
        t.day_key,
        labelOf(t),
        t.service_name,
        t.source,
        t.priority ? 'yes' : '',
        t.transferred_to ? 'moved' : t.status,
        counters.get(t.counter_id) ?? '',
        iso(t.created_at),
        iso(t.called_at),
        iso(t.done_at),
        t.called_at ? ((t.called_at - t.queued_at) / 60000).toFixed(1) : '',
        t.called_at && t.done_at ? ((t.done_at - t.called_at) / 60000).toFixed(1) : '',
        t.rating ?? '',
      ]
        .map(csvCell)
        .join(','),
    );
    res
      .type('text/csv')
      .set('Content-Disposition', `attachment; filename="${req.venue.slug}-last-${days}-days.csv"`)
      .send([header.join(','), ...lines].join('\n'));
  });

  app.use('/api/venues/:slug/staff', staff);

  // ---------- admin routes ----------
  const admin = express.Router({ mergeParams: true });
  admin.use(loadVenue, requireRole('admin'));

  const adminView = async (venue) => ({
    name: venue.name,
    slug: venue.slug,
    notice: venue.notice,
    intakeOpen: Boolean(venue.intake_open),
    announceLang: venue.announce_lang,
    locked: Boolean(venue.locked),
    services: (await db.services(venue.id)).map((s, i) => ({ id: s.id, name: s.name, prefix: s.prefix, tone: i % 8, active: Boolean(s.active) })),
    counters: (await db.counters(venue.id)).map((c) => ({ id: c.id, name: c.name, serviceIds: c.serviceIds })),
  });

  admin.get('/', async (req, res) => res.json(await adminView(req.venue)));

  admin.patch('/', notLocked, async (req, res) => {
    const patch = {};
    if ('name' in req.body) {
      patch.name = cleanText(req.body.name, 60, 'The name');
      if (!patch.name) throw new HttpError(400, 'Give the place a name.');
    }
    if ('notice' in req.body) patch.notice = cleanText(req.body.notice, 140, 'The notice');
    if ('intakeOpen' in req.body) patch.intakeOpen = Boolean(req.body.intakeOpen);
    if ('announceLang' in req.body) {
      if (!isLang(req.body.announceLang)) throw new HttpError(400, 'Announcements can be in en, hi or bn.');
      patch.announceLang = req.body.announceLang;
    }
    const venue = await db.updateVenue(req.venue, patch);
    await broadcast(venue);
    res.json(await adminView(venue));
  });

  admin.post('/services', notLocked, async (req, res) => {
    const name = cleanText(req.body?.name, 30, 'The line name');
    if (!name) throw new HttpError(400, 'Give the line a name.');
    if ((await db.services(req.venue.id)).length >= 8) throw new HttpError(409, 'A place can run up to 8 lines.');
    await db.addService(req.venue, { name, prefix: cleanPrefix(req.body?.prefix) });
    await broadcast(req.venue);
    res.status(201).json(await adminView(req.venue));
  });

  admin.patch('/services/:serviceId', notLocked, async (req, res) => {
    await db.updateService(req.venue, req.params.serviceId, {
      name: 'name' in req.body ? cleanText(req.body.name, 30, 'The line name') || undefined : undefined,
      active: 'active' in req.body ? Boolean(req.body.active) : undefined,
    });
    await broadcast(req.venue);
    res.json(await adminView(req.venue));
  });

  const cleanServiceIds = (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) throw new HttpError(400, 'A counter needs at least one line to call from.');
    return ids.map(String);
  };

  admin.post('/counters', notLocked, async (req, res) => {
    const name = cleanText(req.body?.name, 24, 'The counter name');
    if (!name) throw new HttpError(400, 'Give the counter a name.');
    if ((await db.counters(req.venue.id)).length >= 16) throw new HttpError(409, 'A place can have up to 16 counters.');
    await db.addCounter(req.venue, { name, serviceIds: cleanServiceIds(req.body?.serviceIds) });
    await broadcast(req.venue);
    res.status(201).json(await adminView(req.venue));
  });

  admin.patch('/counters/:counterId', notLocked, async (req, res) => {
    await db.updateCounter(req.venue, req.params.counterId, {
      name: 'name' in req.body ? cleanText(req.body.name, 24, 'The counter name') || undefined : undefined,
      serviceIds: 'serviceIds' in req.body ? cleanServiceIds(req.body.serviceIds) : undefined,
    });
    await broadcast(req.venue);
    res.json(await adminView(req.venue));
  });

  admin.post('/keys/:role', notLocked, async (req, res) => {
    const role = req.params.role;
    if (!['staff', 'admin'].includes(role)) throw new HttpError(404, 'Not found.');
    const key = await db.rotateKey(req.venue, role);
    // Anyone still signed in with the old staff key is dropped from live updates.
    if (role === 'staff') io.in(`s:${req.venue.slug}`).socketsLeave(`s:${req.venue.slug}`);
    res.json({ role, key });
  });

  app.use('/api/venues/:slug/admin', admin);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

  // ---------- built client ----------
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');
  if (existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, file) => file.endsWith('sw.js') && res.set('Cache-Control', 'no-cache') }));
    app.get(/^(?!\/api|\/socket\.io).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status ?? (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
  });

  // ---------- sockets ----------
  io.on('connection', (socket) => {
    const safely = (fn) => (...args) => fn(...args).catch((err) => console.error('socket:', err.message));

    socket.on('watch', safely(async ({ slug } = {}, ack) => {
      const venue = typeof slug === 'string' && (await db.venue(slug));
      if (!venue) return ack?.({ error: 'No queue with that link.' });
      socket.join(`v:${venue.slug}`);
      ack?.({ snapshot: await snapshotFor(venue) });
    }));

    socket.on('watch-ticket', safely(async ({ id } = {}, ack) => {
      const ticket = typeof id === 'string' && (await db.ticket(id));
      if (!ticket) return ack?.({ error: 'This token is no longer in the system.' });
      socket.join(`t:${ticket.id}`);
      ack?.({ ok: true });
    }));

    socket.on('watch-staff', safely(async ({ slug, key } = {}, ack) => {
      const venue = typeof slug === 'string' && (await db.venue(slug));
      if (!venue || !db.checkKey(venue, key, 'staff')) return ack?.({ error: 'That staff key does not match this queue.' });
      socket.join(`s:${venue.slug}`);
      ack?.({ staff: await staffViewFor(venue) });
    }));
  });

  return { app, httpServer, io, broadcast, push, announce };
}
