import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { engines } from './engines.js';
import { createApp } from '../server/app.js';
import { ensureDemo } from '../server/simulator.js';

for (const engine of engines) {
  describe(`API on ${engine.name}`, () => {
    let server;
    let base;
    let db;
    let created;
    const pushed = []; // what would have gone to phones

    before(async () => {
      db = await engine.open();
      created = createApp({
        db,
        joinLimit: { windowMs: 60_000, max: 1000 },
        venueLimit: { windowMs: 60_000, max: 1000 },
        pushSend: async (sub, payload) => {
          if (sub.endpoint.includes('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
          pushed.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
        },
      });
      server = created.httpServer;
      await new Promise((resolve) => server.listen(0, resolve));
      base = `http://localhost:${server.address().port}`;
    });

    after(async () => {
      created?.io?.close?.();
      server.closeAllConnections?.();
      server.close();
      await engine.close(db);
    });

    const api = async (method, path, { body, key, admin } = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...(key ? { 'x-staff-key': key } : {}), ...(admin ? { 'x-admin-key': admin } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let parsed = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {}
      return { status: res.status, body: parsed, headers: res.headers };
    };

    const makeClinic = async () => {
      const res = await api('POST', '/api/venues', {
        body: {
          name: 'Test Clinic',
          services: [{ name: 'Doctor', prefix: 'c' }, { name: 'Pharmacy', prefix: 'P' }],
          counters: [{ name: 'Room 1', services: [0] }, { name: 'Room 2', services: [0] }, { name: 'Pharmacy', services: [1] }],
        },
      });
      assert.equal(res.status, 201);
      const v = res.body;
      const staffView = (await api('GET', `/api/venues/${v.slug}/staff`, { key: v.staffKey })).body;
      const [doc, pharmacy] = staffView.services;
      const [room1, room2, counter] = staffView.counters;
      return { ...v, doc, pharmacy, room1, room2, counter };
    };

    const join = (c, extra = {}) => api('POST', `/api/venues/${c.slug}/tickets`, { body: { serviceId: c.doc.id, ...extra } });
    const staff = (c, path, body) => api('POST', `/api/venues/${c.slug}/staff${path}`, { key: c.staffKey, body });
    const nextEvent = (socket, event, match = () => true) =>
      new Promise((resolve) => {
        const on = (data) => {
          if (match(data)) {
            socket.off(event, on);
            resolve(data);
          }
        };
        socket.on(event, on);
      });

    test('setting up a clinic returns a link, a staff key and a separate admin key', async () => {
      const c = await makeClinic();
      assert.match(c.slug, /^test-clinic/);
      assert.ok(c.staffKey.length >= 20 && c.adminKey.length >= 20);
      assert.notEqual(c.staffKey, c.adminKey);
      assert.deepEqual([c.doc.prefix, c.pharmacy.prefix], ['C', 'P'], 'letters are upper-cased');
      assert.notEqual((await makeClinic()).slug, c.slug, 'a taken link gets a suffix');
    });

    test('rejects bad setup with a clear message', async () => {
      const bad = (body) => api('POST', '/api/venues', { body });
      assert.equal((await bad({ name: '', counters: ['A'] })).status, 400);
      assert.equal((await bad({ name: 'X', counters: [] })).status, 400);
      assert.match((await bad({ name: 'X', counters: ['A'], slug: 'Not OK!' })).body.error, /lowercase/);
      assert.match((await bad({ name: 'X', counters: ['A'], services: [{ name: 'A', prefix: 'A' }, { name: 'B', prefix: 'A' }] })).body.error, /own letter/);
      assert.match((await bad({ name: 'X', counters: ['A'], services: [{ name: 'A', prefix: '7' }] })).body.error, /letter/);
    });

    test('a patient joins, watches their place live, and is called to a counter', async () => {
      const c = await makeClinic();
      const first = await join(c, { name: 'Asha', lang: 'hi' });
      assert.equal(first.status, 201);
      assert.equal(first.body.token, 'C001');
      assert.equal(first.body.lang, 'hi');
      const second = (await join(c, { name: 'Ravi' })).body;
      assert.equal(second.ahead, 1);

      const socket = connect(base, { transports: ['websocket'] });
      try {
        const watched = await new Promise((resolve) => socket.emit('watch-ticket', { id: second.id }, resolve));
        assert.equal(watched.ok, true);
        const board = await new Promise((resolve) => socket.emit('watch', { slug: c.slug }, resolve));
        assert.deepEqual(board.snapshot.services[0].waiting, ['C001', 'C002']);
        assert.doesNotMatch(JSON.stringify(board.snapshot), /Asha|Ravi/, 'the public board never shows names');

        const announced = nextEvent(socket, 'announce');
        const moved = nextEvent(socket, 'snapshot', (snap) => snap.counters[0].nowServing === 'C001');
        assert.equal((await staff(c, `/counters/${c.room1.id}/next`)).body.called, 'C001');
        assert.deepEqual(await announced, { token: 'C001', counter: 'Room 1', again: false });
        assert.deepEqual((await moved).services[0].waiting, ['C002'], 'everyone watching sees the line move up');

        const called = nextEvent(socket, 'ticket', (t) => t.status === 'called');
        await staff(c, `/counters/${c.room2.id}/next`);
        assert.equal((await called).counter, 'Room 2');
      } finally {
        socket.close();
      }
    });

    test('joining needs a real line and an open front door', async () => {
      const c = await makeClinic();
      assert.match((await join(c, { serviceId: 'nope' })).body.error, /Pick one of the lines/);
      assert.equal((await join(c, { name: 'x'.repeat(41) })).status, 400);
      await api('PATCH', `/api/venues/${c.slug}/admin`, { admin: c.adminKey, body: { intakeOpen: false, notice: 'Doctor is on a break until 5 PM' } });
      const closed = await join(c);
      assert.equal(closed.status, 409);
      assert.match(closed.body.error, /break/);
    });

    test('staff and admin screens need the right key', async () => {
      const c = await makeClinic();
      assert.equal((await api('GET', `/api/venues/${c.slug}/staff`)).status, 401);
      assert.equal((await api('GET', `/api/venues/${c.slug}/staff`, { key: 'wrong' })).status, 401);
      assert.equal((await api('GET', `/api/venues/${c.slug}/staff`, { admin: c.adminKey })).status, 200, 'the admin key opens the counter screen too');
      assert.equal((await api('GET', `/api/venues/${c.slug}/admin`, { admin: c.staffKey })).status, 401, 'a staff key is not an admin key');
      assert.equal((await api('GET', `/api/venues/${c.slug}/admin`, { admin: c.adminKey })).status, 200);
    });

    test('a new staff key locks out the old one', async () => {
      const c = await makeClinic();
      const rotated = await api('POST', `/api/venues/${c.slug}/admin/keys/staff`, { admin: c.adminKey });
      assert.equal(rotated.status, 200);
      assert.equal((await api('GET', `/api/venues/${c.slug}/staff`, { key: c.staffKey })).status, 401);
      assert.equal((await api('GET', `/api/venues/${c.slug}/staff`, { key: rotated.body.key })).status, 200);
    });

    test('the front desk adds a walk-in with priority, and they go first', async () => {
      const c = await makeClinic();
      await join(c);
      const walkIn = await staff(c, '/tickets', { serviceId: c.doc.id, name: 'Mr Das', priority: true, reason: 'Senior citizen' });
      assert.equal(walkIn.status, 201);
      assert.equal(walkIn.body.priority, true);
      assert.equal((await staff(c, `/counters/${c.room1.id}/next`)).body.called, walkIn.body.token);
      const view = (await api('GET', `/api/venues/${c.slug}/staff`, { key: c.staffKey })).body;
      assert.equal(view.counters[0].current.name, 'Mr Das');
      assert.equal(view.stats.joined, 2);
      assert.equal(view.activity[0].kind, 'called');
    });

    test('the doctor sends a patient to the pharmacy, and their phone follows', async () => {
      const c = await makeClinic();
      const t = (await join(c, { lang: 'bn' })).body;
      await api('POST', `/api/tickets/${t.id}/push`, { body: { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } } } });
      await staff(c, `/counters/${c.room1.id}/next`);
      const moved = await staff(c, `/counters/${c.room1.id}/transfer`, { serviceId: c.pharmacy.id });
      assert.equal(moved.status, 200);
      assert.deepEqual([moved.body.from, moved.body.to], ['C001', 'P001']);

      const old = (await api('GET', `/api/tickets/${t.id}`)).body.ticket;
      assert.equal(old.transferredTo, moved.body.ticketId, 'the old page knows where to go');
      const fresh = (await api('GET', `/api/tickets/${moved.body.ticketId}`)).body.ticket;
      assert.equal(fresh.service, 'Pharmacy');
      assert.equal(fresh.lang, 'bn');

      await new Promise((r) => setTimeout(r, 20));
      const kinds = pushed.filter((p) => p.endpoint === 'https://push.example/abc').map((p) => p.kind);
      assert.deepEqual(kinds, ['called', 'moved']);
      assert.match(pushed.at(-1).url, new RegExp(moved.body.ticketId), 'the alert opens the new token');
      assert.equal((await staff(c, `/counters/${c.counter.id}/next`)).body.called, 'P001');
    });

    test('phone alerts: almost-your-turn once, called with the counter, dead subscriptions dropped', async () => {
      const c = await makeClinic();
      const a = (await join(c)).body;
      const b = (await join(c, { lang: 'hi' })).body;
      const subscribe = (id, endpoint) => api('POST', `/api/tickets/${id}/push`, { body: { subscription: { endpoint, keys: { p256dh: 'k', auth: 'a' } } } });
      assert.equal((await subscribe(a.id, 'http://insecure')).status, 400);
      assert.equal((await subscribe(a.id, 'https://push.example/gone')).status, 204);
      assert.equal((await subscribe(b.id, 'https://push.example/b')).status, 204);

      await join(c); // b is already second; this broadcast gives the "soon" alert
      await join(c);
      await staff(c, `/counters/${c.room1.id}/next`);
      await staff(c, `/counters/${c.room2.id}/next`);
      await new Promise((r) => setTimeout(r, 20));
      const forB = pushed.filter((p) => p.endpoint === 'https://push.example/b');
      assert.deepEqual(forB.map((p) => p.kind), ['soon', 'called']);
      assert.match(forB[1].body, /Room 2/);
      assert.match(forB[1].title, /टोकन|C002/, 'in Hindi');
      assert.equal((await db.subscriptions(a.id)).length, 0, 'a 410 from the browser removes the subscription');
    });

    test('"not here yet" and missed tokens', async () => {
      const c = await makeClinic();
      const t = (await join(c)).body;
      await join(c);
      await staff(c, `/counters/${c.room1.id}/next`);
      assert.equal((await staff(c, `/counters/${c.room1.id}/hold`)).body.outcome, 'held');
      const held = (await api('GET', `/api/tickets/${t.id}`)).body.ticket;
      assert.equal(held.status, 'waiting');
      assert.equal(held.held, true);
      await staff(c, `/counters/${c.room1.id}/next`); // C002
      await staff(c, `/counters/${c.room1.id}/next`); // C001 again
      assert.equal((await staff(c, `/counters/${c.room1.id}/hold`)).body.outcome, 'no_show');
      assert.equal((await staff(c, `/counters/${c.room1.id}/hold`)).status, 409, 'nobody left at the counter');
    });

    test('patients can leave the line and rate a finished visit once', async () => {
      const c = await makeClinic();
      const gone = (await join(c)).body;
      assert.equal((await api('DELETE', `/api/tickets/${gone.id}`)).status, 204);
      assert.equal((await api('DELETE', `/api/tickets/${gone.id}`)).status, 409);

      const t = (await join(c)).body;
      assert.equal((await api('POST', `/api/tickets/${t.id}/feedback`, { body: { rating: 5 } })).status, 409, 'not before the visit');
      await staff(c, `/counters/${c.room1.id}/next`);
      await staff(c, `/counters/${c.room1.id}/done`);
      assert.equal((await api('POST', `/api/tickets/${t.id}/feedback`, { body: { rating: 9 } })).status, 400);
      assert.equal((await api('POST', `/api/tickets/${t.id}/feedback`, { body: { rating: 4, comment: 'Quick' } })).status, 204);
      assert.equal((await api('POST', `/api/tickets/${t.id}/feedback`, { body: { rating: 1 } })).status, 409);
    });

    test('analytics and the CSV export cover the range and are safe to open in a spreadsheet', async () => {
      const c = await makeClinic();
      await join(c, { name: '=HYPERLINK("http://evil")' });
      await staff(c, `/counters/${c.room1.id}/next`);
      await staff(c, `/counters/${c.room1.id}/done`);
      const a = (await api('GET', `/api/venues/${c.slug}/staff/analytics?days=7`, { key: c.staffKey })).body;
      assert.equal(a.daily.length, 7);
      assert.equal(a.totals.served, 1);
      assert.equal(a.heatmap.length, 7);
      const csv = await api('GET', `/api/venues/${c.slug}/staff/export.csv?days=7`, { key: c.staffKey });
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      const [header, row] = csv.body.split('\n');
      assert.match(header, /^day,token,line/);
      assert.match(row, /C001,Doctor,phone,,done,Room 1/);
      assert.doesNotMatch(csv.body, /HYPERLINK/, 'names are not exported');
    });

    test('admins edit lines and counters; the demo clinic is read-only', async () => {
      const c = await makeClinic();
      const added = await api('POST', `/api/venues/${c.slug}/admin/services`, { admin: c.adminKey, body: { name: 'X-ray', prefix: 'x' } });
      assert.equal(added.status, 201);
      const xray = added.body.services.find((s) => s.prefix === 'X');
      const counter = await api('POST', `/api/venues/${c.slug}/admin/counters`, { admin: c.adminKey, body: { name: 'X-ray room', serviceIds: [xray.id] } });
      assert.equal(counter.status, 201);
      const off = await api('PATCH', `/api/venues/${c.slug}/admin/services/${xray.id}`, { admin: c.adminKey, body: { active: false } });
      assert.equal(off.body.services.find((s) => s.id === xray.id).active, false);
      assert.equal((await api('GET', `/api/venues/${c.slug}`)).body.services.length, 2, 'switched-off lines leave the board');
      assert.equal((await api('PATCH', `/api/venues/${c.slug}/admin`, { admin: c.adminKey, body: { announceLang: 'fr' } })).status, 400);

      await ensureDemo(db);
      assert.equal((await api('GET', '/api/venues/sunrise-clinic/admin', { admin: 'demo-admin' })).status, 200);
      const locked = await api('PATCH', '/api/venues/sunrise-clinic/admin', { admin: 'demo-admin', body: { name: 'Hacked' } });
      assert.equal(locked.status, 403);
      assert.equal((await api('POST', '/api/venues/sunrise-clinic/admin/keys/staff', { admin: 'demo-admin' })).status, 403);
    });

    test('QR codes point at the join page, or at one token for printed slips', async () => {
      const c = await makeClinic();
      const t = (await join(c)).body;
      const qr = await api('GET', `/api/venues/${c.slug}/qr.svg`);
      assert.equal(qr.status, 200);
      assert.match(qr.headers.get('content-type'), /svg/);
      const slip = await api('GET', `/api/venues/${c.slug}/qr.svg?t=${t.id}`);
      assert.notEqual(slip.body, qr.body);
    });

    test('unknown links and API paths return 404, bad JSON returns 400', async () => {
      assert.equal((await api('GET', '/api/venues/nope')).status, 404);
      assert.equal((await api('GET', '/api/tickets/nope')).status, 404);
      assert.equal((await api('GET', '/api/nothing-here')).status, 404);
      const res = await fetch(`${base}/api/venues`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
      assert.equal(res.status, 400);
    });

    test('one phone cannot flood a line', async () => {
      const limited = createApp({ db, joinLimit: { windowMs: 60_000, max: 2 }, pushSend: async () => {} });
      await new Promise((r) => limited.httpServer.listen(0, r));
      const url = `http://localhost:${limited.httpServer.address().port}`;
      const c = await makeClinic();
      const hit = () => fetch(`${url}/api/venues/${c.slug}/tickets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceId: c.doc.id }) });
      assert.equal((await hit()).status, 201);
      assert.equal((await hit()).status, 201);
      assert.equal((await hit()).status, 429);
      limited.io.close();
      limited.httpServer.closeAllConnections();
      limited.httpServer.close();
    });
  });
}
