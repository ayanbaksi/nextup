import { openStore } from './store.js';
import { createApp } from './app.js';
import { DEMO_SLUG, ensureDemo, seedHistory, startSimulator } from './simulator.js';

const PORT = Number(process.env.PORT ?? 3000);

const db = await openStore();
const { httpServer, io, broadcast, announce, push } = createApp({ db, publicUrl: process.env.PUBLIC_URL });

// DEMO=1 creates the Sunrise Family Clinic with a month of history and keeps its line moving.
let stopDemo = () => {};
if (process.env.DEMO === '1') {
  const venue = await ensureDemo(db);
  const seeded = await seedHistory(db, venue);
  stopDemo = startSimulator({ db, broadcast, announce, push, speed: Number(process.env.DEMO_SPEED ?? 1) });
  console.log(`Demo clinic at /v/${DEMO_SLUG} (staff key "demo", admin key "demo-admin"${seeded ? `, ${seeded} past visits added` : ''})`);
}

httpServer.listen(PORT, () => console.log(`NextUp listening on http://localhost:${PORT}`));

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  stopDemo();
  io.close();
  httpServer.closeAllConnections?.();
  httpServer.close(async () => {
    await db.close(); // ends the PostgreSQL pool, or closes the SQLite file
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
