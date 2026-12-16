import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { engines } from './engines.js';
import { computeAnalytics, dayKey } from '../server/queue.js';
import { ensureDemo, seedHistory } from '../server/simulator.js';

const T0 = Date.parse('2026-12-15T04:30:00Z'); // 10:00 in India
const MIN = 60_000;

for (const engine of engines) {
  describe(`storage on ${engine.name}`, () => {
    let db;
    let venue;
    let doc;
    let lab;
    let room1;
    let room2;
    let labDesk;
    const extra = [];

    const fresh = async () => {
      const d = await engine.open();
      extra.push(d);
      return d;
    };

    beforeEach(async () => {
      db = await fresh();
      ({ venue } = await db.createVenue({
        name: 'Test Clinic',
        slug: 'test-clinic',
        services: [{ name: 'Doctor', prefix: 'C' }, { name: 'Lab', prefix: 'L' }],
        counters: [{ name: 'Room 1', services: [0] }, { name: 'Room 2', services: [0] }, { name: 'Lab desk', services: [1] }],
      }));
      [doc, lab] = await db.services(venue.id);
      [room1, room2, labDesk] = await db.counters(venue.id);
    });
    afterEach(async () => {
      while (extra.length) await engine.close(extra.pop());
    });

    const join = (n, more = {}) => db.issueTicket(venue, { serviceId: doc.id, name: `P${n}`, now: T0 + n * MIN, ...more });

    test('each line numbers its own tokens and starts again the next day', async () => {
      assert.equal((await join(1)).number, 1);
      assert.equal((await join(2)).number, 2);
      assert.equal((await db.issueTicket(venue, { serviceId: lab.id, now: T0 + 3 * MIN })).number, 1);
      assert.equal((await join(24 * 60)).number, 1, 'next day');
    });

    test('two counters calling at once never get the same person', async () => {
      await join(1);
      await join(2);
      const [a, b] = await Promise.all([db.callNext(venue, room1.id, T0 + 10 * MIN), db.callNext(venue, room2.id, T0 + 10 * MIN)]);
      assert.deepEqual([a.called.number, b.called.number].sort(), [1, 2]);
      assert.equal((await db.callNext(venue, labDesk.id, T0 + 10 * MIN)).called, null, 'the lab desk does not call doctor tokens');
    });

    test('many counters pressing at once still call each person exactly once', async () => {
      const made = await db.createVenue({
        name: 'Busy',
        slug: 'busy',
        services: [{ name: 'Doctor', prefix: 'C' }],
        counters: Array.from({ length: 6 }, (_, i) => ({ name: `Room ${i + 1}` })),
      });
      const v = made.venue;
      const [line] = await db.services(v.id);
      const rooms = await db.counters(v.id);
      for (let n = 1; n <= 4; n++) await db.issueTicket(v, { serviceId: line.id, now: T0 + n * MIN });
      const results = await Promise.all(rooms.map((r) => db.callNext(v, r.id, T0 + 10 * MIN)));
      const called = results.map((r) => r.called?.number).filter(Boolean).sort();
      assert.deepEqual(called, [1, 2, 3, 4]);
    });

    test('calling next finishes the current visit', async () => {
      await join(1);
      await join(2);
      await db.callNext(venue, room1.id, T0 + 10 * MIN);
      const { finished, called } = await db.callNext(venue, room1.id, T0 + 15 * MIN);
      assert.equal(finished.status, 'done');
      assert.equal(finished.done_at, T0 + 15 * MIN);
      assert.equal(called.number, 2);
    });

    test('"not here yet" moves someone back three places, and the second time marks them missed', async () => {
      for (let n = 1; n <= 5; n++) await join(n);
      await db.callNext(venue, room1.id, T0 + 10 * MIN);
      const first = await db.hold(venue, room1.id, T0 + 11 * MIN);
      assert.equal(first.outcome, 'held');
      const order = [];
      for (let i = 0; i < 5; i++) order.push((await db.callNext(venue, room1.id, T0 + (12 + i) * MIN)).called.number);
      assert.deepEqual(order, [2, 3, 4, 1, 5]);

      const two = await fresh();
      const made = await two.createVenue({ name: 'Two', slug: 'two', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] });
      const [line] = await two.services(made.venue.id);
      const [room] = await two.counters(made.venue.id);
      await two.issueTicket(made.venue, { serviceId: line.id, now: T0 });
      await two.callNext(made.venue, room.id, T0 + 10 * MIN);
      await two.hold(made.venue, room.id, T0 + 11 * MIN);
      await two.callNext(made.venue, room.id, T0 + 12 * MIN);
      assert.equal((await two.hold(made.venue, room.id, T0 + 13 * MIN)).outcome, 'no_show');
    });

    test('moving someone to the lab gives a new lab token and keeps their name and priority', async () => {
      await join(1, { priority: 1, reason: 'Senior citizen' });
      await db.callNext(venue, room1.id, T0 + 5 * MIN);
      const { finished, created } = await db.transfer(venue, room1.id, lab.id, T0 + 9 * MIN);
      assert.equal(finished.transferred_to, created.id);
      assert.equal(created.prefix, 'L');
      assert.equal(created.name, 'P1');
      assert.equal(created.priority, 1);
      assert.equal(created.transferred_from, finished.id);
      assert.equal((await db.counter(venue.id, room1.id)).current_ticket_id, null);
      assert.equal((await db.callNext(venue, labDesk.id, T0 + 10 * MIN)).called.id, created.id);
      await assert.rejects(async () => db.transfer(venue, room1.id, lab.id), /Nobody/);
    });

    test('priority can be given and taken back only while waiting', async () => {
      await join(1);
      const t2 = await join(2);
      await db.setPriority(venue, t2.id, true, 'Pregnant');
      assert.equal((await db.callNext(venue, room1.id, T0 + 5 * MIN)).called.id, t2.id);
      await assert.rejects(async () => db.setPriority(venue, t2.id, false), /still waiting/);
    });

    test('a visit can be rated once, and only after it is complete', async () => {
      const t1 = await join(1);
      assert.equal(await db.rate(t1.id, 5), false);
      await db.callNext(venue, room1.id, T0 + 5 * MIN);
      await db.finishCurrent(venue, room1.id, 'done', T0 + 9 * MIN);
      assert.equal(await db.rate(t1.id, 4, 'Quick'), true);
      assert.equal(await db.rate(t1.id, 1), false);
    });

    test('staff keys work for the counter screen only; admin keys work for both', async () => {
      const made = await db.createVenue({ name: 'K', slug: 'keys', services: [{ name: 'A', prefix: 'A' }], counters: [{ name: 'One' }] });
      const v = made.venue;
      assert.equal(db.checkKey(v, made.staffKey, 'staff'), true);
      assert.equal(db.checkKey(v, made.adminKey, 'staff'), true);
      assert.equal(db.checkKey(v, made.staffKey, 'admin'), false);
      assert.equal(db.checkKey(v, 'nope', 'staff'), false);
      assert.equal(db.checkKey(v, undefined, 'staff'), false);
      const key = await db.rotateKey(v, 'staff');
      assert.equal(db.checkKey(await db.venue('keys'), made.staffKey, 'staff'), false, 'the old key stops working');
      assert.equal(db.checkKey(await db.venue('keys'), key, 'staff'), true);
      await assert.rejects(async () => db.createVenue({ name: 'K2', slug: 'keys', services: [{ name: 'A', prefix: 'A' }], counters: [{ name: 'One' }] }), /taken/);
    });

    test('lines and counters can be added and changed', async () => {
      const xray = await db.addService(venue, { name: 'X-ray', prefix: 'X' });
      await assert.rejects(async () => db.addService(venue, { name: 'Again', prefix: 'X' }), /already uses the letter X/);
      const room3 = await db.addCounter(venue, { name: 'Room 3', serviceIds: [doc.id, xray.id] });
      assert.deepEqual(room3.serviceIds.sort(), [doc.id, xray.id].sort());
      const renamed = await db.updateCounter(venue, room3.id, { name: 'X-ray room', serviceIds: [xray.id] });
      assert.equal(renamed.name, 'X-ray room');
      assert.deepEqual(renamed.serviceIds, [xray.id]);
      const off = await db.updateService(venue, xray.id, { active: false });
      assert.equal(off.active, 0);
      await assert.rejects(async () => db.issueTicket(venue, { serviceId: xray.id }), /Pick one of the lines/);
    });

    test('settings and push subscriptions are stored', async () => {
      await db.setSetting('vapid', 'one');
      await db.setSetting('vapid', 'two');
      assert.equal(await db.getSetting('vapid'), 'two');
      assert.equal(await db.getSetting('missing'), null);
      const t1 = await join(1);
      const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } };
      await db.addSubscription(t1.id, sub);
      await db.addSubscription(t1.id, sub);
      assert.deepEqual(await db.subscriptions(t1.id), [sub]);
      await db.removeSubscription(sub.endpoint);
      assert.deepEqual(await db.subscriptions(t1.id), []);
    });

    test('past visits feed the wait estimate and the count', async () => {
      const rows = [1, 2, 3].map((n) => ({
        id: `00000000-0000-4000-8000-00000000000${n}`,
        venue_id: venue.id,
        service_id: doc.id,
        day_key: '2026-12-14',
        number: n,
        name: null,
        lang: 'en',
        source: 'phone',
        status: 'done',
        priority: 0,
        priority_reason: null,
        counter_id: room1.id,
        transferred_from: null,
        transferred_to: null,
        rating: 5,
        created_at: T0 - 86_400_000 + n * MIN,
        queued_at: T0 - 86_400_000 + n * MIN,
        called_at: T0 - 86_400_000 + n * 10 * MIN,
        done_at: T0 - 86_400_000 + n * 10 * MIN + n * MIN,
      }));
      assert.equal(await db.insertHistory(rows), 3);
      assert.equal(await db.countTickets(venue.id), 3);
      assert.deepEqual((await db.historyByService(venue.id))[doc.id], [60, 120, 180]);
      assert.equal((await db.ticketsSince(venue, T0 - 2 * 86_400_000)).length, 3);
      assert.equal((await join(1)).number, 1, 'today starts at 1 even with history');
    });

    test('the demo clinic gets a month of history once, and today keeps numbering after it', async () => {
      const demo = await ensureDemo(db);
      const now = Date.now();
      const seeded = await seedHistory(db, demo, { now });
      assert.ok(seeded > 2000, `seeded ${seeded} visits`);
      assert.equal(await db.countTickets(demo.id), seeded);
      assert.equal(await seedHistory(db, demo, { now }), 0, 'never seeded twice');

      const since = await db.ticketsSince(demo, now - 31 * 86_400_000);
      assert.ok(since.length > 0 && since.length <= seeded);
      assert.ok(since.every((t, i) => i === 0 || since[i - 1].created_at <= t.created_at), 'oldest first');
      assert.equal(typeof since[0].created_at, 'number');
      const history = await db.historyByService(demo.id);
      for (const s of await db.services(demo.id)) assert.ok(history[s.id].every((x) => typeof x === 'number' && x > 0));

      const a = computeAnalytics(since, { days: 30, timeZone: demo.time_zone, services: await db.services(demo.id), counters: await db.counters(demo.id), now });
      assert.equal(a.daily.length, 30);
      assert.ok(a.totals.served > 1000);

      const [line] = await db.services(demo.id);
      const todays = (await db.todaysTickets(demo, now)).filter((t) => t.service_id === line.id);
      const added = await db.issueTicket(demo, { serviceId: line.id, now });
      assert.equal(added.number, Math.max(0, ...todays.map((t) => t.number)) + 1);
      assert.equal(added.day_key, dayKey(new Date(now), demo.time_zone));
    });

    test('every action lands in the activity log', async () => {
      await join(1);
      await db.callNext(venue, room1.id, T0 + 5 * MIN);
      await db.finishCurrent(venue, room1.id, 'no_show', T0 + 6 * MIN);
      assert.deepEqual((await db.events(venue.id)).map((e) => e.kind), ['no_show', 'called', 'joined']);
    });
  });
}
