import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Brand, REPO_URL } from '../components.jsx';
import { adminKeys, api, myTickets, staffKeys, useVenue } from '../lib.js';
import { simulateDay } from '../../../server/planner.js';
import Floor from '../Floor.jsx';
import WaitChart, { hourName, minutes } from '../WaitChart.jsx';
import { DEMO } from '../Guide.jsx';
import { openPalette, startTour } from '../Showcase.jsx';

function TakeToken({ snapshot, mine, setMine }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const line = snapshot?.services[0];
  const waiting = mine ? line?.waiting.indexOf(mine.token) : -1;
  const room = mine ? snapshot?.counters.find((c) => c.nowServing === mine.token) : null;

  const take = async () => {
    setBusy(true);
    setError(null);
    try {
      const t = await api('POST', `/api/venues/${DEMO}/tickets`, { body: { serviceId: line.id } });
      myTickets.set(DEMO, t.id);
      setMine({ id: t.id, token: t.token });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (mine)
    return (
      <div className="take take--mine" aria-live="polite">
        <p>
          <b>{room ? `${mine.token}, go to ${room.name}` : waiting > 0 ? `You are ${mine.token}, ${waiting} ahead of you` : waiting === 0 ? `You are ${mine.token}, and you are next` : `${mine.token} is finished`}</b>
          {room ? 'Your phone would be ringing now.' : waiting >= 0 ? 'Find yourself on the blue line.' : 'Take another one to go again.'}
        </p>
        {room || waiting >= 0 ? (
          <Link className="btn btn--primary" to={`/t/${mine.id}`}>
            See what the patient sees
          </Link>
        ) : (
          <button className="btn btn--primary" onClick={take} disabled={busy}>
            Take a token
          </button>
        )}
      </div>
    );
  return (
    <div className="take">
      <button className="btn btn--primary btn--big" onClick={take} disabled={busy || !line}>
        {busy ? 'Getting your token' : 'Take a token'}
      </button>
      <button className="btn btn--big" onClick={startTour}>
        Show me around
      </button>
      {error && <p className="notice notice--error">{error}</p>}
    </div>
  );
}

function Hero() {
  const { snapshot, error } = useVenue(DEMO);
  const [mine, setMine] = useState(null);
  // Someone who already took a demo token finds themselves on the floor again.
  useEffect(() => {
    const id = myTickets.get(DEMO);
    if (!id) return;
    api('GET', `/api/tickets/${id}`)
      .then(({ ticket }) => ['waiting', 'called'].includes(ticket.status) && setMine({ id, token: ticket.token }))
      .catch(() => {});
  }, []);
  return (
    <section className="hero">
      <div className="hero__copy">
        <h1 className="display display--xl">Wait anywhere. Get called on your phone.</h1>
        <p className="lede">NextUp runs the queues of a clinic. Patients take a token with their phone, go for chai, and come back when it rings. Below is a demo clinic, running now.</p>
        <TakeToken snapshot={snapshot} mine={mine} setMine={setMine} />
      </div>
      {snapshot ? <Floor snapshot={snapshot} you={mine?.token} /> : <div className="floor" aria-busy={!error} />}
    </section>
  );
}

/** The planner on the demo clinic's busiest day, with the one switch that matters. */
function PlanTeaser() {
  const [plan, setPlan] = useState(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    api('GET', `/api/venues/${DEMO}/staff/plan`, { key: 'demo' }).then(setPlan).catch(() => {});
  }, []);
  const result = useMemo(() => {
    if (!plan || plan.basedOnDays < 3) return null;
    const line = plan.lines[0];
    const day = plan.days.reduce((a, d) => (!a || d.patients > a.patients ? d : a), null);
    const lines = [{ ...line, arrivals: day.lines[line.id] }];
    return { line, day, before: simulateDay({ lines, rooms: plan.rooms })[line.id], after: simulateDay({ lines, rooms: [...plan.rooms, { serviceIds: [line.id] }] })[line.id] };
  }, [plan]);
  if (!result) return null;
  const { line, day, before, after } = result;
  const now = more ? after : before;
  const weekday = new Date(`${day.day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
  return (
    <section className="teaser" aria-labelledby="teaser-title">
      <div>
        <h2 id="teaser-title" className="display">
          What would one more doctor change?
        </h2>
        <p>
          The planner learns when people come and plays the coming days in advance. This is next {weekday} at the demo clinic, its busiest day.
        </p>
        <p className="teaser__answer" aria-live="polite">
          9 in 10 patients wait under <b>{minutes(now.p90)}</b>
          {now.worst && `At the worst time, around ${hourName(Math.floor(now.worst.at))}, it is ${minutes(now.worst.p90)}.`}
        </p>
        <label className="switch">
          <input type="checkbox" checked={more} onChange={(e) => setMore(e.target.checked)} />
          Open a third doctor’s room
        </label>
        <p>
          <Link to={`/v/${DEMO}/plan`} onClick={() => staffKeys.get(DEMO) || staffKeys.set(DEMO, 'demo')}>
            Open the planner
          </Link>
        </p>
      </div>
      <WaitChart before={before} after={now} changed={more} arrivals={day.lines[line.id]} tone={line.tone} height={330} />
    </section>
  );
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function SetupForm() {
  const [name, setName] = useState('');
  const [lines, setLines] = useState([
    { name: 'Doctor', prefix: 'C' },
    { name: 'Pharmacy', prefix: 'P' },
  ]);
  const [counters, setCounters] = useState([
    { name: 'Room 1', line: 0 },
    { name: 'Pharmacy', line: 1 },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [created, setCreated] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api('POST', '/api/venues', { body: { name, services: lines, counters: counters.map((c) => ({ name: c.name, services: [c.line] })) } });
      staffKeys.set(res.slug, res.staffKey);
      adminKeys.set(res.slug, res.adminKey);
      setCreated(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    const origin = window.location.origin;
    return (
      <div className="created">
        <h3>{created.name} is ready</h3>
        <p>Save both keys now. They are shown only once, and this browser remembers them for you.</p>
        {[
          ['Staff key', created.staffKey, 'opens the counter screen, kiosk and analytics'],
          ['Admin key', created.adminKey, 'also opens settings: lines, counters and keys'],
        ].map(([label, k, use]) => (
          <div className="key" key={label}>
            <span>
              <b>{label}</b> {use}
            </span>
            <code>{k}</code>
            <button type="button" className="btn btn--quiet btn--small" onClick={() => navigator.clipboard?.writeText(k)}>
              Copy
            </button>
          </div>
        ))}
        <ul className="link-list">
          <li>
            <Link to={`/v/${created.slug}/staff`}>Counter screen</Link> for your staff
          </li>
          <li>
            <Link to={`/v/${created.slug}/kiosk`}>Kiosk</Link> for a tablet at the door
          </li>
          <li>
            <Link to={`/v/${created.slug}/board`}>Waiting room board</Link> for the TV
          </li>
          <li>
            <Link to={`/v/${created.slug}/poster`}>QR poster</Link> to print
          </li>
          <li>
            Patients join at <code>{`${origin}/v/${created.slug}`}</code>
          </li>
        </ul>
      </div>
    );
  }

  const freeLetter = () => [...LETTERS].find((l) => !lines.some((x) => x.prefix === l)) ?? 'Z';

  return (
    <form className="setup" onSubmit={submit}>
      <label className="field">
        <span>Name of the place</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Lakeview Family Clinic" maxLength={60} required />
      </label>
      <fieldset className="field">
        <legend>Lines, each with its own letter</legend>
        {lines.map((l, i) => (
          <div className="counter-input" key={i}>
            <input className="prefix-input" value={l.prefix} maxLength={2} aria-label={`Letter for line ${i + 1}`} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, prefix: e.target.value.toUpperCase() } : x)))} required />
            <input value={l.name} maxLength={30} aria-label={`Line ${i + 1} name`} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} required />
            {lines.length > 1 && (
              <button
                type="button"
                className="btn btn--quiet btn--small"
                onClick={() => {
                  setLines(lines.filter((_, j) => j !== i));
                  setCounters(counters.map((c) => ({ ...c, line: c.line === i ? 0 : c.line > i ? c.line - 1 : c.line })));
                }}
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {lines.length < 8 && (
          <button type="button" className="btn btn--quiet btn--small" onClick={() => setLines([...lines, { name: '', prefix: freeLetter() }])}>
            Add a line
          </button>
        )}
      </fieldset>
      <fieldset className="field">
        <legend>Counters, rooms or desks</legend>
        {counters.map((c, i) => (
          <div className="counter-input" key={i}>
            <input value={c.name} maxLength={24} aria-label={`Counter ${i + 1} name`} onChange={(e) => setCounters(counters.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} required />
            <select aria-label={`Line counter ${i + 1} calls from`} value={c.line} onChange={(e) => setCounters(counters.map((x, j) => (j === i ? { ...x, line: Number(e.target.value) } : x)))}>
              {lines.map((l, j) => (
                <option key={j} value={j}>
                  {l.prefix}, {l.name || 'Unnamed line'}
                </option>
              ))}
            </select>
            {counters.length > 1 && (
              <button type="button" className="btn btn--quiet btn--small" onClick={() => setCounters(counters.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
        ))}
        {counters.length < 16 && (
          <button type="button" className="btn btn--quiet btn--small" onClick={() => setCounters([...counters, { name: `Room ${counters.length + 1}`, line: 0 }])}>
            Add a counter
          </button>
        )}
      </fieldset>
      {error && <p className="notice notice--error">{error}</p>}
      <button className="btn btn--primary" disabled={busy}>
        {busy ? 'Setting up' : 'Create the clinic'}
      </button>
    </form>
  );
}

const SCREENS = [
  ['Patient’s phone', 'Pick doctor, lab or pharmacy and watch your place move. Say how far away you are and it tells you when to set off. English, Hindi and Bengali.', ''],
  ['Counter screen', 'Call next, call again, "not here yet", or send the patient on to the lab with their phone following. Two rooms never call the same person.', '/staff'],
  ['Waiting room board', 'Who is in which room and who is next, with every call read aloud after the chime.', '/board'],
  ['Planner', 'The coming week hour by hour: how long people will wait, and which hours need another room.', '/plan'],
  ['Kiosk', 'A tablet at the door for people without a smartphone. One tap prints a slip with the token and a QR code.', '/kiosk'],
  ['Analytics', 'Waits, missed calls, ratings and busy hours for up to 90 days, with a CSV export.', '/analytics'],
  ['Settings', 'Add lines and rooms, put up a notice, stop new tokens at closing time, change keys when someone leaves.', '/admin'],
];

export default function Home() {
  return (
    <div className="home">
      <header className="topbar">
        <Brand />
        <nav>
          <button className="linklike" onClick={openPalette}>
            Jump to <kbd>Ctrl K</kbd>
          </button>
          <a href={REPO_URL}>Source</a>
        </nav>
      </header>

      <Hero />
      <PlanTeaser />

      <section className="screens" aria-labelledby="screens-title">
        <h2 id="screens-title" className="display">
          Every screen, open to try
        </h2>
        <p className="screens__keys">
          The staff key is <code>demo</code> and the settings key is <code>demo-admin</code>.
        </p>
        <ul>
          {SCREENS.map(([title, text, path]) => (
            <li key={title}>
              <Link to={`/v/${DEMO}${path}`}>{title}</Link>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="setup-section" aria-labelledby="setup-title">
        <div>
          <h2 id="setup-title" className="display">Set up your own queue</h2>
          <p>
            Name the place, list its lines and counters, and you get a staff key, an admin key, a board for the TV,
            a kiosk and a QR poster. Token numbers start again at 001 every midnight, in India time.
          </p>
        </div>
        <SetupForm />
      </section>

      <footer className="footer">
        Built by Ayan Baksi with Node.js, Express, Socket.IO, SQLite, Web Push and React. <a href={REPO_URL}>Read the code</a>
      </footer>
    </div>
  );
}
