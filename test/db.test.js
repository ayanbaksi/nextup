import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db.js';

const T0 = Date.parse('2026-12-15T04:30:00Z'); // 10:00 in India
const MIN = 60_000;
let db;
let venue;
let doc;
let lab;
let room1;
let room2;
let labDesk;

beforeEach(() => {
  db = openDatabase(':memory:');
  ({ venue } = db.createVenue({
    name: 'Test Clinic',
    slug: 'test-clinic',
    services: [{ name: 'Doctor', prefix: 'C' }, { name: 'Lab', prefix: 'L' }],
    counters: [{ name: 'Room 1', services: [0] }, { name: 'Room 2', services: [0] }, { name: 'Lab desk', services: [1] }],
  }));
  [doc, lab] = db.services(venue.id);
  [room1, room2, labDesk] = db.counters(venue.id);
});
afterEach(() => db.close());

const join = (n, extra = {}) => db.issueTicket(venue, { serviceId: doc.id, name: `P${n}`, now: T0 + n * MIN, ...extra });

test('each line numbers its own tokens and starts again the next day', () => {
  assert.equal(join(1).number, 1);
  assert.equal(join(2).number, 2);
  assert.equal(db.issueTicket(venue, { serviceId: lab.id, now: T0 + 3 * MIN }).number, 1);
  assert.equal(join(24 * 60).number, 1, 'next day');
});

test('two counters calling at once never get the same person', () => {
  join(1);
  join(2);
  const a = db.callNext(venue, room1.id, T0 + 10 * MIN).called;
  const b = db.callNext(venue, room2.id, T0 + 10 * MIN).called;
  assert.equal(a.number, 1);
  assert.equal(b.number, 2);
  assert.equal(db.callNext(venue, labDesk.id, T0 + 10 * MIN).called, null, 'the lab desk does not call doctor tokens');
});

test('calling next finishes the current visit', () => {
  join(1);
  join(2);
  db.callNext(venue, room1.id, T0 + 10 * MIN);
  const { finished, called } = db.callNext(venue, room1.id, T0 + 15 * MIN);
  assert.equal(finished.status, 'done');
  assert.equal(finished.done_at, T0 + 15 * MIN);
  assert.equal(called.number, 2);
});

test('"not here yet" moves someone back three places, and the second time marks them missed', () => {
  for (let n = 1; n <= 5; n++) join(n);
  db.callNext(venue, room1.id, T0 + 10 * MIN);
  const first = db.hold(venue, room1.id, T0 + 11 * MIN);
  assert.equal(first.outcome, 'held');
  const order = [];
  for (let i = 0; i < 5; i++) order.push(db.callNext(venue, room1.id, T0 + (12 + i) * MIN).called.number);
  assert.deepEqual(order, [2, 3, 4, 1, 5]);

  db.close();
  db = openDatabase(':memory:');
  ({ venue } = db.createVenue({ name: 'Two', slug: 'two', services: [{ name: 'Doctor', prefix: 'C' }], counters: [{ name: 'Room 1' }] }));
  [doc] = db.services(venue.id);
  [room1] = db.counters(venue.id);
  join(1);
  db.callNext(venue, room1.id, T0 + 10 * MIN);
  db.hold(venue, room1.id, T0 + 11 * MIN);
  db.callNext(venue, room1.id, T0 + 12 * MIN);
  assert.equal(db.hold(venue, room1.id, T0 + 13 * MIN).outcome, 'no_show');
});

test('moving someone to the lab gives a new lab token and keeps their name and priority', () => {
  join(1, { priority: 1, reason: 'Senior citizen' });
  db.callNext(venue, room1.id, T0 + 5 * MIN);
  const { finished, created } = db.transfer(venue, room1.id, lab.id, T0 + 9 * MIN);
  assert.equal(finished.transferred_to, created.id);
  assert.equal(created.prefix, 'L');
  assert.equal(created.name, 'P1');
  assert.equal(created.priority, 1);
  assert.equal(created.transferred_from, finished.id);
  assert.equal(db.counter(venue.id, room1.id).current_ticket_id, null);
  assert.equal(db.callNext(venue, labDesk.id, T0 + 10 * MIN).called.id, created.id);
  assert.throws(() => db.transfer(venue, room1.id, lab.id), /Nobody/);
});

test('priority can be given and taken back only while waiting', () => {
  join(1);
  const t2 = join(2);
  db.setPriority(venue, t2.id, true, 'Pregnant');
  assert.equal(db.callNext(venue, room1.id, T0 + 5 * MIN).called.id, t2.id);
  assert.throws(() => db.setPriority(venue, t2.id, false), /still waiting/);
});

test('a visit can be rated once, and only after it is complete', () => {
  const t1 = join(1);
  assert.equal(db.rate(t1.id, 5), false);
  db.callNext(venue, room1.id, T0 + 5 * MIN);
  db.finishCurrent(venue, room1.id, 'done', T0 + 9 * MIN);
  assert.equal(db.rate(t1.id, 4, 'Quick'), true);
  assert.equal(db.rate(t1.id, 1), false);
});

test('staff keys work for the counter screen only; admin keys work for both', () => {
  db.close();
  db = openDatabase(':memory:');
  const made = db.createVenue({ name: 'K', slug: 'keys', services: [{ name: 'A', prefix: 'A' }], counters: [{ name: 'One' }] });
  const v = made.venue;
  assert.equal(db.checkKey(v, made.staffKey, 'staff'), true);
  assert.equal(db.checkKey(v, made.adminKey, 'staff'), true);
  assert.equal(db.checkKey(v, made.staffKey, 'admin'), false);
  assert.equal(db.checkKey(v, 'nope', 'staff'), false);
  assert.equal(db.checkKey(v, undefined, 'staff'), false);
  const fresh = db.rotateKey(v, 'staff');
  assert.equal(db.checkKey(db.venue('keys'), made.staffKey, 'staff'), false, 'the old key stops working');
  assert.equal(db.checkKey(db.venue('keys'), fresh, 'staff'), true);
});

test('every action lands in the activity log', () => {
  join(1);
  db.callNext(venue, room1.id, T0 + 5 * MIN);
  db.finishCurrent(venue, room1.id, 'no_show', T0 + 6 * MIN);
  assert.deepEqual(db.events(venue.id).map((e) => e.kind), ['no_show', 'called', 'joined']);
});
