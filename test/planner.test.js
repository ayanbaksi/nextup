import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chanceOfWaiting, roomsNeeded, simulateDay, weekForecast } from '../server/planner.js';

const hours = (map) => Array.from({ length: 24 }, (_, h) => map[h] ?? 0);

test('Erlang C matches published values', () => {
  assert.equal(chanceOfWaiting(1, 0.5), 0.5); // one server: the chance of waiting is the load
  assert.ok(Math.abs(chanceOfWaiting(2, 1) - 1 / 3) < 1e-9);
  assert.equal(chanceOfWaiting(2, 2), 1, 'at full load everyone waits');
  assert.equal(chanceOfWaiting(3, 0), 0);
});

test('rooms needed grow with demand and shrink with patience', () => {
  const need = (perHour, min) => roomsNeeded({ perHour, visitSeconds: 480, targetSeconds: min * 60 });
  assert.equal(need(0, 20), 0);
  assert.equal(need(1, 20), 1);
  assert.ok(need(24, 20) > 3, '24 people of 8 minutes are 3.2 rooms of work, so 3 can never keep up');
  assert.ok(need(24, 5) >= need(24, 20));
});

test('another room shortens the wait, the same people turn up, and repeats agree', () => {
  const line = { id: 'c', visitSeconds: 480, arrivals: hours({ 10: 20, 11: 20, 12: 15 }) };
  const run = (n) => simulateDay({ lines: [line], rooms: Array.from({ length: n }, () => ({ serviceIds: ['c'] })) }).c;
  const two = run(2);
  const three = run(3);
  assert.ok(three.p90 < two.p90 / 1.5, `${three.p90} should be well under ${two.p90}`);
  assert.deepEqual(three.waits.map((w) => w.n), two.waits.map((w) => w.n));
  assert.deepEqual(run(2), two);
  assert.ok(two.lastDone >= 12 * 60);
});

test('a line with no room is closed, and a shared room helps both its lines', () => {
  const lines = [
    { id: 'a', visitSeconds: 300, arrivals: hours({ 9: 10 }) },
    { id: 'b', visitSeconds: 300, arrivals: hours({ 9: 10 }) },
  ];
  const res = simulateDay({ lines, rooms: [{ serviceIds: ['a'] }] });
  assert.equal(res.b.closed, true);
  assert.equal(res.b.p90, null);
  const shared = simulateDay({ lines, rooms: [{ serviceIds: ['a'] }, { serviceIds: ['a', 'b'] }] });
  assert.equal(shared.b.closed, false);
  assert.ok(shared.a.p90 <= res.a.p90);
});

test('the forecast learns the weekday, skips today and measures visits', () => {
  const now = Date.parse('2026-12-16T12:00:00+05:30'); // a Wednesday
  const tickets = [];
  const add = (day, n, service_id = 'c') => {
    for (let i = 0; i < n; i++) {
      const at = Date.parse(`${day}T10:${String(i).padStart(2, '0')}:00+05:30`);
      tickets.push({ day_key: day, service_id, status: 'done', created_at: at, called_at: at + 60_000, done_at: at + 360_000 });
    }
  };
  add('2026-12-10', 20); // Thursday
  add('2026-12-14', 4); // Monday
  add('2026-12-15', 4);
  add('2026-12-16', 50); // today, not counted
  const f = weekForecast(tickets, { services: [{ id: 'c' }, { id: 'p' }], now });
  assert.equal(f.basedOnDays, 3);
  assert.equal(f.visitSeconds.c, 300);
  assert.equal(f.visitSeconds.p, null);
  assert.equal(f.days.length, 7);
  assert.equal(f.days[0].day, '2026-12-17');
  assert.equal(f.days[0].lines.c[10], 16, 'Thursday leans on last Thursday: (20*6 + 4 + 4) / 8');
  assert.ok(f.days[1].lines.c[10] < 10, 'Friday has no Friday to lean on');
  assert.equal(f.days[0].lines.c[9], 0);
});
