import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Brand, LiveBadge, REPO_URL, Slip } from '../components.jsx';
import { adminKeys, api, staffKeys, useVenue } from '../lib.js';
import { formatToken } from '../../../server/queue.js';

const DEMO = 'sunrise-clinic';

function DemoBoard() {
  const { snapshot, error } = useVenue(DEMO);
  if (error) return <Slip token="C014" venue="Sunrise Family Clinic" />;
  if (!snapshot) return <div className="mini-board mini-board--loading" aria-busy="true" />;
  const doctor = snapshot.services[0];
  const last = doctor.waiting.at(-1) ?? snapshot.counters.map((c) => c.nowServing).filter((t) => t?.startsWith(doctor.prefix)).sort().at(-1);
  const nextToken = formatToken(doctor.prefix, Number(last?.replace(/\D/g, '') ?? 0) + 1);
  return (
    <figure className="hero__demo">
      <div className="mini-board" aria-label="Live board of the demo clinic">
        <div className="mini-board__top">
          <span>{snapshot.venue.name}</span>
          <LiveBadge />
        </div>
        <div className="mini-board__rows">
          {snapshot.counters.map((c) => (
            <div className="mini-board__row" key={c.id}>
              <span className="mini-board__counter">{c.name}</span>
              <span className={`led${c.nowServing ? '' : ' led--idle'}`}>{c.nowServing ?? '----'}</span>
            </div>
          ))}
        </div>
        <div className="mini-board__next">
          {snapshot.services.map((s) => (
            <span key={s.id}>
              <b>{s.prefix}</b> {s.waiting.length} waiting
            </span>
          ))}
        </div>
      </div>
      <Slip token={nextToken} venue={snapshot.venue.name} compact>
        <strong>{doctor.waiting.length} ahead of you</strong>
      </Slip>
      <figcaption>The demo clinic is running right now. Its lines move on their own, and you can join them too.</figcaption>
    </figure>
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
                  {l.prefix} · {l.name || 'Unnamed line'}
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
  ['Phone', 'Scan the QR code, pick doctor, lab or pharmacy, and watch your place move live. Alerts reach a locked phone, in English, Hindi or Bengali.', 'join'],
  ['Counter', 'Call next, call again, "not here yet", or send the patient on to the lab or pharmacy with their phone following. Two rooms never call the same person.', 'staff'],
  ['Kiosk', 'A tablet at the door for people without a smartphone. One tap prints a 58 mm slip with the token and a QR code.', 'kiosk'],
  ['Board', 'The waiting room TV shows each room, the next tokens per line, and reads every call out loud after the two-tone chime.', 'board'],
  ['Analytics', '30 days of waits, a weekday-by-hour heat map of arrivals, missed calls, ratings, and a CSV export.', 'analytics'],
  ['Settings', 'Add lines and counters, put up a notice, stop new tokens at closing time, and change keys when someone leaves.', 'admin'],
];

export default function Home() {
  return (
    <div className="home">
      <header className="topbar">
        <Brand />
        <nav>
          <a href={REPO_URL}>Source on GitHub</a>
        </nav>
      </header>

      <section className="hero">
        <div className="hero__copy">
          <h1 className="display display--xl">Wait anywhere. Get called on your phone.</h1>
          <p className="lede">
            NextUp runs the token system of a small clinic: separate lines for the doctor, lab and pharmacy,
            priority for seniors and emergencies, a kiosk that prints slips, and phone alerts that arrive even
            when the browser is closed. Patients step out for chai until their number comes up.
          </p>
          <div className="actions">
            <Link className="btn btn--primary" to={`/v/${DEMO}`}>
              Join the demo clinic
            </Link>
            <Link className="btn" to={`/v/${DEMO}/staff`}>
              Open its counter screen
            </Link>
          </div>
          <p className="hint">
            Demo keys: <code>demo</code> for the counter screen, kiosk and analytics, <code>demo-admin</code> for settings.
          </p>
        </div>
        <DemoBoard />
      </section>

      <section className="screens" aria-labelledby="screens-title">
        <h2 id="screens-title" className="display">Six screens, one clinic</h2>
        <div className="screens__grid">
          {SCREENS.map(([title, text, path]) => (
            <article key={title}>
              <h3>{title}</h3>
              <p>{text}</p>
              <Link to={path === 'join' ? `/v/${DEMO}` : `/v/${DEMO}/${path}`}>Open the demo {title.toLowerCase()} →</Link>
            </article>
          ))}
        </div>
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
