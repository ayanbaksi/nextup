# NextUp

**The token system for a small clinic, live on every screen.** Patients take a token from a QR poster or the front-desk kiosk, wait anywhere, and get called on their phone, even with the browser closed. Doctors, the lab and the pharmacy each run their own line. The waiting room TV reads every call out loud in English, Hindi or Bengali, and the owner gets 30 days of analytics.

Built for the clinics, labs and pharmacies where the line is still a paper slip and a crowded bench.

> **Live demo:** https://nextup-yk8h.onrender.com ([guided tour](https://nextup-yk8h.onrender.com/?tour=1)). It is on a free plan, so the first visit can take up to a minute to wake it. The demo clinic runs on its own, so the lines keep moving. Staff key `demo` opens the counter screen, kiosk and analytics; `demo-admin` opens settings.

| Phone: waiting | Phone: your turn | Phone: sent on to the pharmacy |
| --- | --- | --- |
| ![Waiting slip](docs/screenshots/ticket-waiting.png) | ![Called slip](docs/screenshots/ticket-called.png) | ![Moved to the next line](docs/screenshots/ticket-moved.png) |

![Waiting room board, reading out a call](docs/screenshots/board-call.png)

## What it does

**For patients**
- **No app to install.** Scan the QR poster, pick a line (doctor, lab tests, pharmacy), and the token is on your phone. A first name is optional and only staff see it.
- **Alerts with the browser closed.** Web Push sends "two people ahead of you" and "go to Room 2 now" to the lock screen. With the page open there is also a chime and a vibration.
- **Three languages.** The patient pages, kiosk, printed slips, alerts and the board's spoken calls work in English, हिन्दी and বাংলা.
- **One visit, several stops.** When the doctor sends you to the lab, your phone follows you to the new token by itself.
- **Leave or rate.** "I can't wait any more" frees your place; after the visit you can leave a 1 to 5 star rating.

- **When to set off.** Say you are 10 minutes away and the page works out when to leave, keeps it up to date as the line moves, and rings when it is time.

**For the front desk and counters**
- **Separate lines with their own letters.** C001 for the doctor, L001 for the lab, P001 for the pharmacy. Each counter calls from one or more lines.
- **Priority patients.** Seniors, pregnant women, emergencies and children go to the front of their line, marked in amber on every screen.
- **Counter controls.** Done and call next, call again, "not here yet" (moves them back three places instead of losing their turn), send to another line, and pause a counter for lunch. Two counters pressing "Call next" at the same moment never get the same patient.
- **Front-desk kiosk.** A tablet in kiosk mode with big buttons per line. It prints a 58 mm thermal slip with the token, the line, the expected wait and a QR code to follow it on a phone.
- **Walk-ins at the desk.** Staff can add someone without a phone, mark them priority and print their slip.

**For the waiting room and the owner**
- **TV board.** Big numbers per counter, in the colour of each line, who is next in each line, the clinic's notice, a two-tone chime and a spoken call in the clinic's language, then in English.
- **Analytics for 7, 30 or 90 days.** Patients per day, average wait per day, a weekday by hour heatmap of when the clinic is busiest, a wait-time histogram, ratings, how people joined, and tables per line and per counter. Export as CSV.
- **Planner.** The past four weeks become a forecast for the next seven days. Open or close a room, or add patients, and see how long people would wait through that day. Below it, the rooms needed for every hour of the week at the longest wait you accept.
- **Settings.** Turn new tokens on or off, post a notice, add lines and counters, choose the announcement language, and rotate the staff or admin key when someone leaves (every counter screen signs out at once).

**The look.** Each line is a painted stripe, as on a hospital floor, and keeps its colour on the phone, the kiosk, the counters and the TV. The home page shows the demo clinic as a floor plan where people walk to their room when called. The typeface is Atkinson Hyperlegible, made for people with low vision. <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd> jumps to any screen.

## Screens

| Counter screen | Analytics |
| --- | --- |
| ![Counter screen](docs/screenshots/staff.png) | ![Analytics](docs/screenshots/analytics.png) |

| Kiosk, slip printed in Hindi | Settings |
| --- | --- |
| ![Kiosk](docs/screenshots/kiosk-printed.png) | ![Settings](docs/screenshots/admin.png) |

| Join in Hindi | Landing page |
| --- | --- |
| ![Join page in Hindi](docs/screenshots/join-hindi.png) | ![Landing page](docs/screenshots/home.png) |

| Route | Who it is for |
| --- | --- |
| `/` | Landing page with a live view of the demo, and a form to set up a new clinic |
| `/v/:slug` | Join a line |
| `/t/:id` | Your token, live |
| `/v/:slug/staff` | Counter screen (staff key) |
| `/v/:slug/kiosk` | Front-desk kiosk that prints slips (staff key) |
| `/v/:slug/board` | Waiting room TV |
| `/v/:slug/plan` | Planner: forecast, what-if and rooms per hour (staff key) |
| `/v/:slug/analytics` | Analytics and CSV export (staff key) |
| `/v/:slug/admin` | Settings (admin key) |
| `/v/:slug/poster` | Printable QR poster |

## How it works

```mermaid
flowchart LR
  P[Patient phone] -- "POST /tickets" --> S
  K[Kiosk tablet] -- "POST /tickets" --> S
  C[Counter screen] -- "POST /counters/:id/next" --> S
  S[Node.js + Express] -- "SQL in a transaction" --> D[(SQLite or PostgreSQL)]
  S -- "Socket.IO rooms" --> P
  S -- "Socket.IO rooms" --> C
  S -- "Socket.IO rooms" --> B[TV board]
  S -- "Web Push" --> W[Push service] --> P
```

- **One write path, many listeners.** Every change goes through a REST call that writes to the database (SQLite or PostgreSQL) inside a transaction. The server then pushes fresh views to Socket.IO rooms: one public room per clinic (boards and phones), one staff room (needs the staff key) and one room per ticket.
- **No double calls.** "Call next" closes the counter's current visit and claims the next patient across the counter's lines inside one transaction, so presses from different counters are handled one at a time: SQLite uses `BEGIN IMMEDIATE`; PostgreSQL locks the clinic's row (`SELECT … FOR NO KEY UPDATE`) and only claims a patient who is still waiting, which holds even with several server instances. Token numbers are unique per line and day in the schema as well.
- **Pure queue logic.** Ordering (priority, then arrival), wait estimates, holds, daily stats and analytics live in `server/queue.js` with no I/O. The client imports the same module to work out your place in line from each live update.
- **Planning maths you can check.** `server/planner.js` weighs the same weekday six times as much as other days. The what-if plays a day 40 times with random arrivals and visit lengths, from a fixed seed, so only the rooms differ between two plans. Rooms per hour use the Erlang C queueing formula. The forecast does not know about holidays, and it treats the lines as independent.
- **Honest wait estimates.** Each line uses the rolling average of its last 20 visits and its open counters, and says "paused" instead of guessing when every counter for that line is closed.
- **Alerts that survive a closed tab.** A service worker receives Web Push messages. VAPID keys come from the environment or are created once and kept in the database. Dead subscriptions (404 or 410) are removed on the next send.
- **Privacy by shape.** The public view carries token numbers and counter names only. Names stay in the staff room and are not in the CSV export. Tests check both.
- **Keys.** Staff and admin keys are random 144-bit secrets, stored as SHA-256 hashes and compared in constant time. Joining and creating clinics are rate-limited per device. CSV cells are escaped against spreadsheet formula injection.
- **Daily reset.** Token numbers start again at 001 at local midnight in the clinic's own time zone (India time by default).
- **No native dependencies.** SQLite storage uses Node's built-in `node:sqlite`, and PostgreSQL uses the pure-JavaScript `pg` driver, so it installs and deploys anywhere Node 22 runs.

## Stack

Node.js 22, Express 5, Socket.IO 4, SQLite (`node:sqlite`) or PostgreSQL (`pg`), web-push, React 19, React Router 7, Vite. Tests use Node's built-in test runner with real HTTP and WebSocket clients.

## Run it locally

```bash
npm install
npm run build
DEMO=1 npm start        # http://localhost:3000, demo clinic at /v/sunrise-clinic
```

For development with hot reload, run `npm run dev:server` and `npm run dev:client` in two terminals and open http://localhost:5173.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | unset | PostgreSQL connection string. When set, NextUp stores everything in PostgreSQL instead of SQLite (see [Storage](#storage)) |
| `PGSSLMODE` | unset | `require` turns on SSL when the connection string has no `sslmode` (see [Storage](#storage)) |
| `DATABASE_FILE` | `data/nextup.db` | SQLite file, used when `DATABASE_URL` is not set (`:memory:` for a throwaway run) |
| `DEMO` | off | `1` creates the Sunrise Family Clinic demo with 30 days of history and keeps its lines moving |
| `DEMO_SPEED` | `1` | Speeds up the demo's patients and counters |
| `PUBLIC_URL` | request host | Base URL printed inside QR codes and slips |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | created and stored | Web Push keys; set them to keep the same keys across fresh databases |

Push alerts need HTTPS (or `localhost`). On iPhone they work once the page is added to the Home Screen.

## Storage

NextUp has two storage engines with the same behaviour, picked once at startup (`server/store.js`), which logs `Storage: SQLite (…)` or `Storage: PostgreSQL`:

- **SQLite (default).** With no `DATABASE_URL`, data lives in the file `DATABASE_FILE` (`data/nextup.db`). Nothing to set up; this is what local development and `npm test` use.
- **PostgreSQL.** Set `DATABASE_URL` to a connection string and NextUp uses PostgreSQL (`server/postgres.js`, via `pg` with a connection pool). Use this on hosts whose disk is wiped on redeploy, such as Render's free plan, or when you run more than one server instance. On first start it creates its tables; schema changes are numbered migrations recorded in a `schema_migrations` table, so starting again (or two instances starting together) is safe.

**Getting a free PostgreSQL database.** Create one on [Neon](https://neon.tech), [Supabase](https://supabase.com) or [Render Postgres](https://render.com/docs/postgresql) (you create the account and the database), then copy its connection string, for example `postgresql://user:password@host/dbname?sslmode=require`.

**Where the connection string goes.** Put it in your host's environment settings (on Render: the service's *Environment* tab, where `render.yaml` already lists `DATABASE_URL` for you to fill in). It contains the database password, so never commit it to the repository, a `.env` file in git, the Dockerfile or `render.yaml`. NextUp never prints it.

**SSL.** Hosted databases need SSL. Keep `?sslmode=require` in the connection string (Neon and Supabase include it), or set `PGSSLMODE=require`. With `require` the connection is encrypted but the server's certificate is not checked (`ssl: { rejectUnauthorized: false }`), which is what these hosts need from Node; use `sslmode=verify-full` to also check the certificate. Without either setting, NextUp connects without SSL, as for a database on your own machine.

**Moving data.** The two engines do not sync; switching engines starts with an empty database (the demo clinic seeds itself again with `DEMO=1`).

## Tests

```bash
npm test
```

53 tests in six files run on SQLite. Set `PG_TEST_URL` to also run the storage, API and Socket.IO tests against PostgreSQL, plus the PostgreSQL-only tests (89 tests in all):

```bash
# in one terminal: a throwaway PostgreSQL 16 server
docker run --rm -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
# in another
PG_TEST_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm test
```

Each PostgreSQL store under test gets its own freshly created database named `nextup_test_<random>`, dropped again afterwards. CI runs both engines, with a `postgres:16` service.

- `queue.test.js` covers ordering with priority and holds, picking the next patient across several lines, wait estimates, the time-zone day reset, daily stats and the analytics numbers.
- `planner.test.js` checks Erlang C against known values, rooms needed, that another room shortens the wait for the same arrivals, shared and closed rooms, and the weekday forecast.
- `i18n.test.js` checks that Hindi and Bengali have every phrase, that unknown languages fall back to English, that spoken tokens are read letter by letter and digit by digit, and that waits are worded in the patient's language.
- `db.test.js` covers per-line numbering and the daily reset, two counters calling at once, "not here yet" then missed, transfers that keep name and priority, priority changes, one rating per visit, staff and admin keys, the 30-day demo history and its analytics, and the activity log.
- `api.test.js` runs the server over real HTTP and Socket.IO: setting up a clinic, joining and watching live, closed intake, staff and admin keys, desk walk-ins with priority, a transfer that the phone follows, "soon" and "called" pushes in Hindi and removal of dead subscriptions, leaving and rating, analytics and CSV, read-only demo settings, the QR code and the rate limit.
- `postgres.test.js` checks the SSL settings taken from the connection string and, with `PG_TEST_URL`, migrations run twice and by two servers at once, SQLite-shaped rows, 20 people joining one line at once, 20 counters calling at once across two server instances, someone leaving while being called, and two clinics claiming the same link name.

## Deploy

The repo includes a `render.yaml` blueprint for Render's free web service, which supports WebSockets. Create a Blueprint from this repo and it builds with `npm ci --include=dev && npm run build` and starts with `npm start`. On the free plan the instance sleeps when idle and its disk resets on redeploy, which suits the self-seeding demo. For real use, either create a free PostgreSQL database and paste its connection string into the `DATABASE_URL` setting in Render's dashboard (see [Storage](#storage)), or attach a persistent disk and point `DATABASE_FILE` at it; also set the VAPID keys.

A `Dockerfile` is included for any container host:

```bash
docker build -t nextup .
docker run -p 3000:3000 -v nextup-data:/data -e DEMO=1 nextup
# or with PostgreSQL, passing the connection string from your shell's environment at run time:
docker run -p 3000:3000 -e DATABASE_URL -e DEMO=1 nextup
```

## Ideas for later

- SMS or WhatsApp alerts for patients without a smartphone
- Appointment slots mixed with walk-ins
- More languages for the board and slips

## License

MIT, by Ayan Baksi.
