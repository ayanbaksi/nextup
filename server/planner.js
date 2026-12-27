// Planning maths: what a clinic's coming week looks like, and what changes if rooms open or close.
// Pure functions with no I/O, shared by the server (forecast) and the browser (what-if).
import { dayKey, hourOf, percentile, weekdayOf } from './queue.js';

const DAY_MS = 86_400_000;
const BUCKET_MIN = 30;
const isWeekend = (weekday) => weekday >= 5;

/**
 * Expected arrivals per line and hour for the next `days` days. Each past day counts, the same
 * weekday six times as much. Today is left out because it is not over.
 */
export function weekForecast(tickets, { services, timeZone = 'Asia/Kolkata', now = Date.now(), days = 7 }) {
  const today = dayKey(new Date(now), timeZone);
  const history = new Map();
  const visits = Object.fromEntries(services.map((s) => [s.id, []]));
  for (const t of tickets) {
    if (t.day_key === today || !visits[t.service_id] || t.status === 'left') continue;
    const at = new Date(t.created_at);
    if (!history.has(t.day_key)) history.set(t.day_key, { weekday: weekdayOf(at, timeZone), lines: Object.fromEntries(services.map((s) => [s.id, Array(24).fill(0)])) });
    history.get(t.day_key).lines[t.service_id][hourOf(at, timeZone)] += 1;
    if (t.status === 'done' && t.called_at && t.done_at) visits[t.service_id].push((t.done_at - t.called_at) / 1000);
  }
  const past = [...history.values()];
  const out = [];
  for (let d = 1; d <= days; d++) {
    const at = new Date(now + d * DAY_MS);
    const weekday = weekdayOf(at, timeZone);
    const weights = past.map((h) => (h.weekday === weekday ? 6 : isWeekend(h.weekday) === isWeekend(weekday) ? 1 : 0));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    const lines = Object.fromEntries(
      services.map((s) => [
        s.id,
        Array.from({ length: 24 }, (_, hour) => Math.round((past.reduce((sum, h, i) => sum + h.lines[s.id][hour] * weights[i], 0) / total) * 10) / 10),
      ]),
    );
    out.push({ day: dayKey(at, timeZone), weekday, lines, patients: Math.round(Object.values(lines).flat().reduce((a, b) => a + b, 0)) });
  }
  const visitSeconds = Object.fromEntries(services.map((s) => [s.id, visits[s.id].length ? Math.round(percentile(visits[s.id], 50)) : null]));
  return { basedOnDays: past.length, visitSeconds, days: out };
}

/** Erlang C: the chance that someone arriving has to wait at all, with `rooms` rooms and `load` erlangs of work. */
export function chanceOfWaiting(rooms, load) {
  if (load <= 0) return 0;
  if (rooms <= load) return 1;
  let term = 1;
  let sum = 1;
  for (let k = 1; k < rooms; k++) {
    term *= load / k;
    sum += term;
  }
  const top = (term * load) / rooms / (1 - load / rooms);
  return top / (sum + top);
}

/** The fewest rooms that keep 9 in 10 people waiting no longer than `targetSeconds`. */
export function roomsNeeded({ perHour, visitSeconds, targetSeconds, share = 0.9 }) {
  if (perHour < 0.5) return 0;
  const load = (perHour * visitSeconds) / 3600;
  for (let rooms = Math.max(1, Math.floor(load)); rooms < 60; rooms++) {
    if (rooms <= load) continue;
    const late = chanceOfWaiting(rooms, load) * Math.exp((-(rooms - load) * targetSeconds) / visitSeconds);
    if (late <= 1 - share) return rooms;
  }
  return 60;
}

/** Small seeded generator, so the same plan always gives the same answer. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plays one day `runs` times with random arrivals and visit lengths, and reports how long people
 * waited depending on when they came.
 * `lines`: [{ id, visitSeconds, arrivals: 24 numbers }], `rooms`: [{ serviceIds }].
 * Returns per line: `waits[i]` = { at (hour of day), p50, p90 } in minutes, plus the day's figures.
 */
export function simulateDay({ lines, rooms, extra = 0, runs = 40, seed = 7 }) {
  const open = lines.filter((l) => rooms.some((r) => r.serviceIds.includes(l.id)));
  const stats = new Map(open.map((l) => [l.id, { buckets: new Map(), all: [], ends: [] }]));
  for (let run = 0; run < runs; run++) {
    const queues = new Map();
    open.forEach((l, li) => {
      // Each line has its own stream, so changing the rooms never changes who turns up.
      const random = seeded(seed + run * 101 + li * 7919);
      const list = [];
      l.arrivals.forEach((n, hour) => {
        const rate = n * (1 + extra);
        if (rate <= 0) return;
        for (let m = (-Math.log(1 - random()) / rate) * 60; m < 60; m += (-Math.log(1 - random()) / rate) * 60) {
          list.push({ at: hour * 60 + m, visit: (l.visitSeconds / 60) * (0.6 + random() * 0.8) });
        }
      });
      queues.set(l.id, { list, next: 0 });
    });
    const free = rooms.map((r) => ({ at: 0, lines: r.serviceIds.filter((id) => queues.has(id)) }));
    for (;;) {
      // The room that is free first takes whoever has waited longest in the lines it serves.
      let room = null;
      let head = null;
      for (const r of [...free].sort((a, b) => a.at - b.at)) {
        for (const id of r.lines) {
          const q = queues.get(id);
          const p = q.list[q.next];
          if (p && (!head || p.at < head.p.at)) head = { id, p, q };
        }
        if (head) {
          room = r;
          break;
        }
      }
      if (!room) break;
      const start = Math.max(room.at, head.p.at);
      room.at = start + head.p.visit;
      head.q.next += 1;
      const s = stats.get(head.id);
      const wait = start - head.p.at;
      const bucket = Math.floor(head.p.at / BUCKET_MIN);
      if (!s.buckets.has(bucket)) s.buckets.set(bucket, []);
      s.buckets.get(bucket).push(wait);
      s.all.push(wait);
      s.ends[run] = Math.max(s.ends[run] ?? 0, room.at);
    }
  }
  return Object.fromEntries(
    lines.map((l) => {
      const s = stats.get(l.id);
      if (!s) return [l.id, { closed: true, waits: [], p50: null, p90: null, worst: null, lastDone: null }];
      const waits = [...s.buckets]
        .sort((a, b) => a[0] - b[0])
        .map(([b, xs]) => ({ at: ((b + 0.5) * BUCKET_MIN) / 60, p50: percentile(xs, 50), p90: percentile(xs, 90), n: xs.length / runs }));
      const worst = waits.reduce((a, w) => (!a || w.p90 > a.p90 ? w : a), null);
      return [l.id, { closed: false, waits, p50: percentile(s.all, 50), p90: percentile(s.all, 90), worst, lastDone: percentile(s.ends.filter(Boolean), 50) }];
    }),
  );
}
