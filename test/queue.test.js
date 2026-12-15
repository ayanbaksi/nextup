import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAnalytics,
  computeStats,
  dayKey,
  estimateWaitSeconds,
  formatToken,
  holdQueuedAt,
  humanWait,
  orderWaiting,
  percentile,
  pickNext,
  publicSnapshot,
  rollingAverage,
  ticketView,
  weekdayOf,
} from '../server/queue.js';

const T0 = Date.parse('2026-12-15T04:30:00Z'); // Tuesday 10:00 in India
const MIN = 60_000;
const ticket = (n, extra = {}) => ({
  id: `t${n}`,
  number: n,
  prefix: 'C',
  service_id: 'doc',
  day_key: '2026-12-15',
  status: 'waiting',
  priority: 0,
  holds: 0,
  created_at: T0 + n * MIN,
  queued_at: T0 + n * MIN,
  ...extra,
});

test('day key and weekday follow the clinic time zone, not UTC', () => {
  const instant = new Date('2026-12-14T20:00:00Z'); // already 15 Dec, 01:30 in India
  assert.equal(dayKey(instant, 'Asia/Kolkata'), '2026-12-15');
  assert.equal(dayKey(instant, 'Europe/London'), '2026-12-14');
  assert.equal(weekdayOf(instant, 'Asia/Kolkata'), 1, 'Tuesday, with Monday as 0');
});

test('tokens carry their line letter and are padded to three digits', () => {
  assert.equal(formatToken('C', 7), 'C007');
  assert.equal(formatToken('LB', 42), 'LB042');
  assert.equal(formatToken('P', 1234), 'P1234');
});

test('rolling average uses the last 20 visits and ignores bad values', () => {
  assert.equal(rollingAverage([], 300), 300);
  assert.equal(rollingAverage([100, 200, 300]), 200);
  assert.equal(rollingAverage([...Array(30).fill(1000), ...Array(20).fill(60)]), 60);
  assert.equal(rollingAverage([NaN, -5, 120]), 120);
});

test('wait estimate splits the line across the open counters for that line', () => {
  assert.equal(estimateWaitSeconds({ ahead: 0, openCounters: 1, avgServiceSeconds: 300 }), 150);
  assert.equal(estimateWaitSeconds({ ahead: 4, openCounters: 1, avgServiceSeconds: 300 }), 1350);
  assert.equal(estimateWaitSeconds({ ahead: 4, openCounters: 2, avgServiceSeconds: 300 }), 750);
  assert.equal(estimateWaitSeconds({ ahead: 4, openCounters: 0, avgServiceSeconds: 300 }), null);
});

test('human wait labels', () => {
  assert.equal(humanWait(null), 'paused');
  assert.equal(humanWait(30), 'under a minute');
  assert.equal(humanWait(4 * 60 + 10), 'about 4 min');
  assert.equal(humanWait(70 * 60), 'about 1 h 10 min');
});

test('priority patients go first, then first come, first served', () => {
  const list = [ticket(3), ticket(1), ticket(4, { priority: 1 }), ticket(2, { status: 'done' }), ticket(5, { priority: 1 })];
  assert.deepEqual(orderWaiting(list).map((t) => t.number), [4, 5, 1, 3]);
});

test('a counter only calls from the lines it serves', () => {
  const list = [ticket(1, { service_id: 'lab' }), ticket(2), ticket(3, { service_id: 'pharmacy', priority: 1 })];
  assert.equal(pickNext(list, ['doc']).number, 2);
  assert.equal(pickNext(list, ['doc', 'pharmacy']).number, 3);
  assert.equal(pickNext(list, ['xray']), null);
});

test('"not here yet" sends someone back three places, behind people of the same priority', () => {
  const line = [1, 2, 3, 4, 5].map((n) => ticket(n));
  const me = ticket(0, { status: 'called' });
  const at = holdQueuedAt(line, me, T0 + 30 * MIN);
  const reordered = orderWaiting([...line, { ...me, status: 'waiting', queued_at: at }]);
  assert.deepEqual(reordered.map((t) => t.number), [1, 2, 3, 0, 4, 5]);
  assert.equal(holdQueuedAt([ticket(1)], me, 999), ticket(1).queued_at + 1, 'with fewer people, goes to the end');
  assert.equal(holdQueuedAt([], me, 999), 999, 'with nobody waiting, keeps the spot');
});

test('percentile uses nearest rank', () => {
  assert.equal(percentile([], 90), null);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile(Array.from({ length: 10 }, (_, i) => i + 1), 90), 9);
});

test("today's stats count waits from joining the line, not from the first line", () => {
  const list = [
    ticket(1, { status: 'done', called_at: T0 + 6 * MIN, done_at: T0 + 11 * MIN, rating: 5 }),
    ticket(2, { status: 'done', called_at: T0 + 12 * MIN, done_at: T0 + 15 * MIN, rating: 4 }),
    ticket(3, { status: 'no_show', called_at: T0 + 16 * MIN, done_at: T0 + 17 * MIN }),
    ticket(4),
    ticket(9, { day_key: '2026-12-14' }),
  ];
  const s = computeStats(list, { now: T0 + 20 * MIN });
  assert.equal(s.joined, 4);
  assert.equal(s.served, 2);
  assert.equal(s.waiting, 1);
  assert.equal(s.noShowRate, 1 / 3);
  assert.equal(s.avgWaitSeconds, Math.round(((5 + 10 + 13) * 60) / 3));
  assert.equal(s.avgServiceSeconds, 240);
  assert.equal(s.rating, 4.5);
  assert.equal(s.arrivalsByHour[10], 4);
});

test('analytics: daily rows, heat map, wait spread, lines and counters', () => {
  const now = T0 + 60 * MIN;
  const list = [
    ticket(1, { status: 'done', counter_id: 'r1', called_at: T0 + 3 * MIN, done_at: T0 + 8 * MIN, rating: 5, source: 'phone' }),
    ticket(2, { status: 'done', counter_id: 'r1', called_at: T0 + 40 * MIN, done_at: T0 + 45 * MIN, rating: 3, source: 'kiosk', priority: 1 }),
    ticket(3, { status: 'no_show', counter_id: 'r1', called_at: T0 + 50 * MIN, done_at: T0 + 51 * MIN, source: 'desk' }),
    ticket(4, { service_id: 'ph', prefix: 'P', transferred_from: 't1', source: 'phone' }),
    ticket(5, { day_key: '2026-11-01' }),
  ];
  const a = computeAnalytics(list, {
    days: 7,
    now,
    services: [{ id: 'doc', name: 'Doctor', prefix: 'C' }, { id: 'ph', name: 'Pharmacy', prefix: 'P' }],
    counters: [{ id: 'r1', name: 'Room 1' }],
  });
  assert.equal(a.daily.length, 7);
  assert.equal(a.daily.at(-1).day, '2026-12-15');
  assert.equal(a.totals.joined, 4, 'old tickets are out of range');
  assert.equal(a.totals.transfers, 1);
  assert.equal(a.totals.priority, 1);
  assert.equal(a.totals.rating, 4);
  assert.equal(a.heatmap[1][10] + a.heatmap[1][11], 4, 'Tuesday morning');
  assert.equal(a.waitHistogram.reduce((n, b) => n + b.count, 0), 3);
  assert.equal(a.waitHistogram[0].count, 1, 'one wait under 5 minutes');
  assert.deepEqual(a.byCounter[0], { id: 'r1', name: 'Room 1', served: 2, noShows: 1, avgServiceSeconds: 300 });
  assert.equal(a.byService.find((s) => s.id === 'ph').joined, 1);
  assert.deepEqual(a.ratingCounts, [0, 0, 1, 0, 1]);
  assert.deepEqual(a.sources, { phone: 1, desk: 1, kiosk: 1 }, 'a move to another line is not a new arrival');
});

const venue = { slug: 'x', name: 'X Clinic', time_zone: 'Asia/Kolkata', intake_open: 1, announce_lang: 'hi' };
const services = [
  { id: 'doc', name: 'Doctor', prefix: 'C', active: 1 },
  { id: 'ph', name: 'Pharmacy', prefix: 'P', active: 1 },
  { id: 'old', name: 'Old line', prefix: 'O', active: 0 },
];
const counters = [
  { id: 'r1', name: 'Room 1', status: 'open', serviceIds: ['doc'], current_ticket_id: 't1' },
  { id: 'r2', name: 'Room 2', status: 'paused', serviceIds: ['doc'], current_ticket_id: null },
  { id: 'p1', name: 'Pharmacy', status: 'open', serviceIds: ['ph'], current_ticket_id: null },
];

test('the public snapshot has per-line queues and never shows names', () => {
  const list = [ticket(1, { status: 'called', counter_id: 'r1', name: 'Asha' }), ticket(2, { name: 'Ravi' }), ticket(3, { priority: 1 }), ticket(4, { service_id: 'ph', prefix: 'P' })];
  const snap = publicSnapshot({ venue, services, counters, tickets: list, historyByService: { doc: [600, 600] } });
  assert.deepEqual(snap.services.map((s) => s.name), ['Doctor', 'Pharmacy'], 'switched-off lines are hidden');
  const doc = snap.services[0];
  assert.deepEqual(doc.waiting, ['C003', 'C002']);
  assert.deepEqual(doc.priority, ['C003']);
  assert.equal(doc.openCounters, 1, 'paused counters do not count');
  assert.equal(doc.nextWaitSeconds, 1500);
  assert.equal(snap.counters[0].nowServing, 'C001');
  assert.equal(snap.waitingTotal, 3);
  assert.equal(snap.venue.announceLang, 'hi');
  assert.doesNotMatch(JSON.stringify(snap), /Asha|Ravi/);
});

test('ticket view shows the place in its own line', () => {
  const list = [ticket(1), ticket(2), ticket(3, { service_id: 'ph', prefix: 'P' })];
  const snap = publicSnapshot({ venue, services, counters, tickets: list });
  const v = ticketView(list[1], snap);
  assert.equal(v.token, 'C002');
  assert.equal(v.ahead, 1);
  assert.equal(v.service, 'Doctor');
  assert.equal(ticketView(list[2], snap).ahead, 0, 'the pharmacy line is separate');
  assert.equal(ticketView({ ...list[0], status: 'called', counter_id: 'r1' }, snap).counter, 'Room 1');
});
