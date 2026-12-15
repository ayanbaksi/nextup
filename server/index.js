import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.js';
import { createApp } from './app.js';
import { DEMO_SLUG, ensureDemo, seedHistory, startSimulator } from './simulator.js';

const PORT = Number(process.env.PORT ?? 3000);
const DB_FILE = process.env.DATABASE_FILE ?? 'data/nextup.db';

if (DB_FILE !== ':memory:') mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = openDatabase(DB_FILE);
const { httpServer, io, broadcast, announce, push } = createApp({ db, publicUrl: process.env.PUBLIC_URL });

// DEMO=1 creates the Sunrise Family Clinic with a month of history and keeps its line moving.
if (process.env.DEMO === '1') {
  const venue = ensureDemo(db);
  const seeded = seedHistory(db, venue);
  startSimulator({ db, broadcast, announce, push, speed: Number(process.env.DEMO_SPEED ?? 1) });
  console.log(`Demo clinic at /v/${DEMO_SLUG} (staff key "demo", admin key "demo-admin"${seeded ? `, ${seeded} past visits added` : ''})`);
}

httpServer.listen(PORT, () => console.log(`NextUp listening on http://localhost:${PORT}`));

const shutdown = () => {
  io.close();
  httpServer.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
