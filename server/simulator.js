// The demo clinic: a month of believable history, then a line that keeps moving on its own,
// so visitors see every screen working without needing a second person.
import { randomUUID } from 'node:crypto';
import { dayKey, hourOf, weekdayOf } from './queue.js';

const NAMES = ['Priya', 'Arjun', 'Fatima', 'Rahul', 'Meera', 'Kabir', 'Ananya', 'Rohan', 'Sneha', 'Imran', 'Divya', 'Vikram', 'Sourav', 'Tanushree', 'Joseph', 'Lakshmi', 'Arnab', 'Ritika', null, null, null];
const LANGS = ['en', 'en', 'en', 'hi', 'bn'];
const MIN = 60_000;
const DAY = 86_400_000;
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
const between = (a, b) => a + Math.random() * (b - a);
const chance = (p) => Math.random() < p;

export const DEMO_SLUG = 'sunrise-clinic';

export async function ensureDemo(db) {
  let venue = await db.venue(DEMO_SLUG);
  if (!venue) {
    ({ venue } = await db.createVenue({
      name: 'Sunrise Family Clinic',
      slug: DEMO_SLUG,
      staffKey: 'demo',
      adminKey: 'demo-admin',
      locked: true,
      services: [
        { name: 'Doctor consultation', prefix: 'C' },
        { name: 'Lab tests', prefix: 'L' },
        { name: 'Pharmacy', prefix: 'P' },
      ],
      counters: [
        { name: 'Room 1', services: [0] },
        { name: 'Room 2', services: [0] },
        { name: 'Sample desk', services: [1] },
        { name: 'Pharmacy', services: [2] },
      ],
    }));
    await db.updateVenue(venue, { notice: 'Evening OPD runs from 5 to 8:30 PM. Fasting blood tests until 11 AM.' });
    venue = await db.venue(DEMO_SLUG);
  }
  return venue;
}

// Clinic hours: a morning and an evening session, Sunday morning only. Arrivals per hour by hour of day.
const RATE = { 9: 14, 10: 22, 11: 24, 12: 18, 13: 8, 17: 16, 18: 22, 19: 20, 20: 9 };
const SUNDAY_RATE = { 9: 10, 10: 14, 11: 12, 12: 6 };
const VISIT = { C: [5, 11], L: [2, 5], P: [2, 4] };

/** Patients who would have arrived on a given day, from opening until `until`. */
function arrivalsFor(dayStart, timeZone, until) {
  const out = [];
  const sunday = weekdayOf(new Date(dayStart + 12 * 3_600_000), timeZone) === 6;
  const rates = sunday ? SUNDAY_RATE : RATE;
  const busy = between(0.8, 1.2);
  for (let t = dayStart; t < Math.min(until, dayStart + DAY); ) {
    const h = hourOf(new Date(t), timeZone);
    const rate = (rates[h] ?? 0) * busy;
    if (!rate) {
      t += 10 * MIN;
      continue;
    }
    t += (-Math.log(1 - Math.random()) / rate) * 3_600_000;
    if (t >= until || hourOf(new Date(t), timeZone) !== h && !rates[hourOf(new Date(t), timeZone)]) continue;
    const r = Math.random();
    out.push({ at: t, line: r < 0.72 ? 'C' : r < 0.9 ? 'L' : 'P' });
  }
  return out;
}

/** Runs one line through its counters, first come first served, and returns finished visits. */
function runLine(arrivals, counterIds, line) {
  const freeAt = counterIds.map(() => 0);
  return arrivals
    .sort((a, b) => a.at - b.at)
    .map((a) => {
      const i = freeAt.indexOf(Math.min(...freeAt));
      const calledAt = Math.max(a.at + 20_000, freeAt[i]);
      const missed = chance(0.04);
      const doneAt = calledAt + (missed ? 1.5 * MIN : between(...VISIT[line]) * MIN);
      freeAt[i] = doneAt;
      return { ...a, counterId: counterIds[i], calledAt, doneAt, missed };
    });
}

/** Fills in the last `days` days (and today up to a few minutes ago) for the analytics screens. */
export async function seedHistory(db, venue, { days = 30, now = Date.now() } = {}) {
  if ((await db.countTickets(venue.id)) > 0) return 0;
  const tz = venue.time_zone;
  const services = Object.fromEntries((await db.services(venue.id)).map((s) => [s.prefix, s]));
  const counters = await db.counters(venue.id);
  const countersFor = (prefix) => counters.filter((c) => c.serviceIds.includes(services[prefix].id)).map((c) => c.id);
  const cutoff = now - 6 * MIN;
  const rows = [];

  for (let d = days; d >= 0; d--) {
    // Local midnight for that day.
    const key = dayKey(new Date(now - d * DAY), tz);
    const dayStart = Date.parse(`${key}T00:00:00+05:30`);
    const arrivals = arrivalsFor(dayStart, tz, d === 0 ? cutoff : dayStart + DAY).map((a) => ({
      ...a,
      id: randomUUID(),
      name: pick(NAMES),
      lang: pick(LANGS),
      source: chance(0.65) ? 'phone' : chance(0.55) ? 'desk' : 'kiosk',
      priority: chance(0.05),
    }));

    const doctor = runLine(arrivals.filter((a) => a.line === 'C'), countersFor('C'), 'C');
    // After seeing the doctor, many go on to the lab or the pharmacy.
    const onward = [];
    for (const v of doctor) {
      if (v.missed || v.doneAt > cutoff) continue;
      const r = Math.random();
      if (r < 0.45 || r < 0.6) {
        const next = r < 0.45 ? 'P' : 'L';
        const id = randomUUID();
        v.transferredTo = id;
        onward.push({ ...v, id, line: next, at: v.doneAt, from: v.id, missed: false });
      }
    }
    const lab = runLine([...arrivals.filter((a) => a.line === 'L'), ...onward.filter((a) => a.line === 'L')], countersFor('L'), 'L');
    const pharmacy = runLine([...arrivals.filter((a) => a.line === 'P'), ...onward.filter((a) => a.line === 'P')], countersFor('P'), 'P');

    for (const visits of [doctor, lab, pharmacy]) {
      let number = 0;
      for (const v of visits.sort((a, b) => a.at - b.at)) {
        if (v.doneAt > cutoff) continue; // leave the present to the live simulator
        number += 1;
        const wait = (v.calledAt - v.at) / MIN;
        const rating = !v.missed && !v.transferredTo && chance(0.35) ? Math.max(1, Math.min(5, Math.round((wait < 15 ? 4.6 : wait < 30 ? 3.9 : 3) + between(-1, 0.6)))) : null;
        rows.push({
          id: v.id,
          venue_id: venue.id,
          service_id: services[v.line].id,
          day_key: key,
          number,
          name: v.name,
          lang: v.lang,
          source: v.source,
          status: v.missed ? 'no_show' : 'done',
          priority: v.priority ? 1 : 0,
          priority_reason: v.priority ? pick(['Senior citizen', 'Pregnancy', 'Child under 2']) : null,
          counter_id: v.counterId,
          transferred_from: v.from ?? null,
          transferred_to: v.transferredTo ?? null,
          rating,
          created_at: Math.round(v.at),
          queued_at: Math.round(v.at),
          called_at: Math.round(v.calledAt),
          done_at: Math.round(v.doneAt),
        });
      }
    }
  }
  return db.insertHistory(rows);
}

/** Keeps today's line moving: new arrivals, calls, people who wander off, referrals to the pharmacy. */
export function startSimulator({ db, broadcast, announce, push, slug = DEMO_SLUG, speed = 1 }) {
  const timers = new Set();
  let stopped = false;
  const later = (ms, fn) => {
    const t = setTimeout(async () => {
      timers.delete(t);
      if (stopped) return;
      try {
        await fn();
      } catch (err) {
        console.error('demo simulator:', err.message);
      }
    }, ms / speed);
    timers.add(t);
  };
  const venue = () => db.venue(slug);
  const byPrefix = async (v) => Object.fromEntries((await db.services(v.id)).map((s) => [s.prefix, s]));
  const waitingCount = async (v) => (await db.todaysTickets(v)).filter((t) => t.status === 'waiting').length;

  const arrive = async () => {
    try {
      const v = await venue();
      const s = await byPrefix(v);
      if ((await waitingCount(v)) < 12 && v.intake_open) {
        const r = Math.random();
        const line = r < 0.7 ? 'C' : r < 0.88 ? 'L' : 'P';
        await db.issueTicket(v, {
          serviceId: s[line].id,
          name: pick(NAMES),
          lang: pick(LANGS),
          source: chance(0.6) ? 'phone' : chance(0.5) ? 'desk' : 'kiosk',
          priority: chance(0.06) ? 1 : 0,
          reason: 'Senior citizen',
        });
        await broadcast(v);
      }
    } finally {
      later(between(8_000, 20_000), arrive);
    }
  };

  const work = async (counterId) => {
    let isDoctor = false;
    try {
      const v = await venue();
      const counter = await db.counter(v.id, counterId);
      const s = await byPrefix(v);
      isDoctor = Boolean(counter?.serviceIds.includes(s.C.id));
      if (counter?.status === 'open') {
        const current = counter.current_ticket_id && (await db.ticket(counter.current_ticket_id));
        if (current && current.status === 'called' && current.prefix === 'C' && chance(0.4)) {
          const { finished, created } = await db.transfer(v, counterId, s[chance(0.75) ? 'P' : 'L'].id);
          await broadcast(v, [finished, created]);
          push.notify(created, 'moved', { line: created.service_name }).catch(() => {});
        } else if (current && current.status === 'called' && chance(0.07)) {
          const { ticket } = await db.hold(v, counterId);
          await broadcast(v, [ticket]);
        }
        const { finished, called } = await db.callNext(v, counterId);
        await broadcast(v, [finished, called]);
        if (called) {
          announce(v, called, counter);
          push.notify(called, 'called', { counter: counter.name }).catch(() => {});
        }
      }
    } finally {
      later(isDoctor ? between(30_000, 75_000) : between(20_000, 45_000), () => work(counterId));
    }
  };

  // Open on a busy morning rather than an empty room: a few people waiting and every counter busy.
  const warmUp = async () => {
    const v = await venue();
    const s = await byPrefix(v);
    const now = Date.now();
    if ((await waitingCount(v)) >= 4) return;
    const plan = ['C', 'C', 'L', 'C', 'P', 'C', 'C', 'L', 'C', 'C', 'P', 'C'];
    for (const [i, line] of plan.entries()) {
      await db.issueTicket(v, {
        serviceId: s[line].id,
        name: pick(NAMES),
        lang: pick(LANGS),
        source: i % 4 === 3 ? 'kiosk' : i % 5 === 4 ? 'desk' : 'phone',
        priority: i === 6 ? 1 : 0,
        reason: i === 6 ? 'Senior citizen' : null,
        now: now - (plan.length - i) * 70_000,
      });
    }
    for (const c of await db.counters(v.id)) if (!c.current_ticket_id) await db.callNext(v, c.id, now - Math.round(between(20_000, 200_000)));
    await broadcast(v);
  };

  later(0, async () => {
    await warmUp();
    later(1_500, arrive);
    const v = await venue();
    (await db.counters(v.id)).forEach((c, i) => later(6_000 + i * 5_000, () => work(c.id)));
  });
  return () => {
    stopped = true;
    timers.forEach(clearTimeout);
  };
}
