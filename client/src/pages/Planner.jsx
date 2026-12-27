import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Brand, LiveBadge, StaffNav } from '../components.jsx';
import { api } from '../lib.js';
import { roomsNeeded, simulateDay } from '../../../server/planner.js';
import WaitChart, { hourName, minutes } from '../WaitChart.jsx';
import { KeyGate, useStaffView } from '../staff.jsx';

const dayName = (key, opts) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function Planner() {
  const { slug } = useParams();
  const { key, setKey, view, error } = useStaffView(slug);
  const [plan, setPlan] = useState(null);
  const [failure, setFailure] = useState(null);
  const ready = Boolean(view);

  useEffect(() => {
    if (!key || !ready) return;
    let alive = true;
    api('GET', `/api/venues/${slug}/staff/plan`, { key })
      .then((d) => alive && setPlan(d))
      .catch((err) => alive && setFailure(err.message));
    return () => {
      alive = false;
    };
  }, [slug, key, ready]);

  if (!key || (!view && error)) return <KeyGate slug={slug} onKey={setKey} error={error} title="Planner" action="Open the planner" />;
  if (!view) return <main className="page" aria-busy="true" />;
  return (
    <div className="staff planner">
      <header className="topbar topbar--staff">
        <Brand />
        <h1>{view.venue.name}</h1>
        <StaffNav slug={slug} active="plan" />
        <LiveBadge />
      </header>
      <main className="planner__body">
        {failure && <p className="notice notice--error">{failure}</p>}
        {!plan && !failure && (
          <p className="empty" aria-busy="true">
            Working out the week
          </p>
        )}
        {plan && plan.basedOnDays < 3 && (
          <>
            <h2 className="display">Not enough history yet</h2>
            <p>The planner needs three finished days of tokens to see your pattern. It fills in by itself.</p>
          </>
        )}
        {plan && plan.basedOnDays >= 3 && <Plan plan={plan} />}
      </main>
    </div>
  );
}

function Plan({ plan }) {
  // Open on the day and line under the most strain, because that is the one worth fixing.
  const start = useMemo(() => {
    let worst = null;
    for (const [d, day] of plan.days.entries()) {
      const res = simulateDay({ lines: plan.lines.map((l) => ({ ...l, arrivals: day.lines[l.id] })), rooms: plan.rooms, runs: 8 });
      for (const l of plan.lines) if (!worst || (res[l.id].p90 ?? 0) > worst.p90) worst = { d, line: l.id, p90: res[l.id].p90 ?? 0 };
    }
    return worst;
  }, [plan]);
  const [dayIndex, setDay] = useState(start.d);
  const [lineId, setLine] = useState(start.line);
  const [off, setOff] = useState([]);
  const [added, setAdded] = useState([]); // line ids of rooms that do not exist yet
  const [extra, setExtra] = useState(0);
  const [target, setTarget] = useState(20);

  const day = plan.days[dayIndex];
  const line = plan.lines.find((l) => l.id === lineId);
  const rooms = useMemo(() => [...plan.rooms.filter((r) => !off.includes(r.id)), ...added.map((id) => ({ serviceIds: [id] }))], [plan, off, added]);
  const lines = useMemo(() => plan.lines.map((l) => ({ ...l, arrivals: day.lines[l.id] })), [plan, day]);
  const before = useMemo(() => simulateDay({ lines, rooms: plan.rooms }), [lines, plan]);
  const after = useMemo(() => simulateDay({ lines, rooms, extra: extra / 100 }), [lines, rooms, extra]);
  const changed = off.length > 0 || added.length > 0 || extra > 0;
  const b = before[lineId];
  const a = after[lineId];
  const roomsFor = (list) => list.filter((r) => r.serviceIds.includes(lineId)).length;
  const reset = () => {
    setOff([]);
    setAdded([]);
    setExtra(0);
  };

  return (
    <>
      <section className={`plan-day tone-${line.tone}`} aria-labelledby="plan-title">
        <div className="plan-day__head">
          <h2 id="plan-title" className="display" aria-live="polite">
            {a.closed ? `Nobody is left to serve the ${line.name.toLowerCase()} line` : a.p90 < 1 ? 'Almost nobody waits' : `9 in 10 people wait under ${minutes(a.p90)}`}
          </h2>
          <p>
            {dayName(day.day, { weekday: 'long', day: 'numeric', month: 'long' })}, {line.name.toLowerCase()} line, with {plural(roomsFor(rooms), 'room')}.{' '}
            {changed && !a.closed && !b.closed && (
              <b>{Math.round(a.p90) === Math.round(b.p90) ? 'No different from today’s set-up.' : `It is ${minutes(b.p90)} with the rooms you have now.`}</b>
            )}
          </p>
        </div>

        <div className="plan-days" role="group" aria-label="Day">
          {plan.days.map((d, i) => (
            <button key={d.day} aria-pressed={i === dayIndex} className={i === dayIndex ? 'is-on' : undefined} onClick={() => setDay(i)}>
              <b>{i === 0 ? 'Tomorrow' : dayName(d.day, { weekday: 'short' })}</b>
              <span>{d.patients} visits</span>
            </button>
          ))}
        </div>

        <div className="plan-day__grid">
          <div className="plan-try">
            <h3>Try a change</h3>
            <ul className="plan-rooms">
              {plan.rooms.map((r) => {
                const on = !off.includes(r.id);
                const tone = plan.lines.find((l) => l.id === r.serviceIds[0])?.tone ?? 0;
                return (
                  <li key={r.id} className={`tone-${tone}`}>
                    <label className="switch">
                      <input type="checkbox" checked={on} onChange={() => setOff(on ? [...off, r.id] : off.filter((x) => x !== r.id))} />
                      {r.name}
                    </label>
                    <small>{on ? 'open' : 'closed'}</small>
                  </li>
                );
              })}
              {added.map((id, i) => {
                const l = plan.lines.find((x) => x.id === id);
                return (
                  <li key={`new-${i}`} className={`tone-${l.tone} is-new`}>
                    <span>Extra room, {l.name.toLowerCase()}</span>
                    <button className="btn btn--quiet btn--small" onClick={() => setAdded(added.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>
            <button className="btn btn--primary plan-add" disabled={added.length >= 6} onClick={() => setAdded([...added, lineId])}>
              Open another room for {line.name.toLowerCase()}
            </button>
            <label className="plan-range">
              <span>
                More patients than usual <b>{extra ? `+${extra}%` : 'no'}</b>
              </span>
              <input type="range" min="0" max="100" step="10" value={extra} onChange={(e) => setExtra(Number(e.target.value))} />
            </label>
            {changed && (
              <button className="btn btn--quiet btn--small" onClick={reset}>
                Back to today’s set-up
              </button>
            )}
          </div>
          <div className="plan-chart">
            <div className="filters plan-lines" role="group" aria-label="Line">
              {plan.lines.map((l) => (
                <button key={l.id} aria-pressed={l.id === lineId} className={`tone-${l.tone}${l.id === lineId ? ' is-on' : ''}`} onClick={() => setLine(l.id)}>
                  <i className="dot" /> {l.name}
                </button>
              ))}
            </div>
            {a.closed ? (
              <p className="empty plan-closed">Everyone who comes for this line would find it closed. Open a room to see the waits.</p>
            ) : (
              <WaitChart before={b} after={a} changed={changed && !b.closed} arrivals={day.lines[lineId].map((n) => n * (1 + extra / 100))} target={target} tone={line.tone} />
            )}
            {!a.closed && (
              <dl className="plan-facts">
                <div>
                  <dt>Usual wait</dt>
                  <dd>{minutes(a.p50)}</dd>
                </div>
                <div>
                  <dt>Worst time to come</dt>
                  <dd>{a.worst ? hourName(Math.floor(a.worst.at * 2) / 2) : 'none'}</dd>
                </div>
                <div>
                  <dt>Last person done by</dt>
                  <dd>{a.lastDone ? hourName(Math.ceil((a.lastDone / 60) * 4) / 4) : 'no visits'}</dd>
                </div>
              </dl>
            )}
          </div>
        </div>
      </section>

      <Need plan={plan} line={line} have={roomsFor(plan.rooms)} target={target} setTarget={setTarget} onPick={setDay} />
      <p className="hint plan-how">
        Worked out from your last {plan.basedOnDays} days of tokens, with the same weekday counting most. A visit in this line usually takes {minutes(line.visitSeconds / 60)}. The chart plays the day 40 times with people arriving at random and keeps
        the wait that 9 in 10 of them stayed under.
      </p>
    </>
  );
}

/** Rooms needed for every hour of the week, against the rooms there are. */
function Need({ plan, line, have, target, setTarget, onPick }) {
  const need = useMemo(
    () => plan.days.map((d) => d.lines[line.id].map((perHour) => roomsNeeded({ perHour, visitSeconds: line.visitSeconds, targetSeconds: target * 60 }))),
    [plan, line, target],
  );
  const used = need.flatMap((row) => row.map((n, h) => (n ? h : -1)).filter((h) => h >= 0));
  if (!used.length) return null;
  const hours = Array.from({ length: Math.max(...used) - Math.min(...used) + 1 }, (_, i) => Math.min(...used) + i);
  const peak = Math.max(...need.flat());
  const short = need.flatMap((row, d) => row.map((n, h) => ({ d, h, n })).filter((x) => x.n > have));
  const roomHours = short.reduce((s, x) => s + x.n - have, 0);
  return (
    <section className={`need tone-${line.tone}`} aria-labelledby="need-title">
      <div className="need__head">
        <div>
          <h2 id="need-title" className="display">
            {short.length ? `${plural(short.length, 'hour')} this week need another room` : 'Your rooms cover the whole week'}
          </h2>
          <p>
            {short.length
              ? `Rooms the ${line.name.toLowerCase()} line needs each hour so 9 in 10 people wait under ${target} minutes. You have ${have}. Filling the gaps takes ${plural(roomHours, 'extra room-hour')}.`
              : `${plural(have, 'room')} for ${line.name.toLowerCase()} is enough for 9 in 10 people to wait under ${target} minutes in every hour.`}
          </p>
        </div>
        <label className="plan-range">
          <span>
            Longest wait you accept <b>{target} min</b>
          </span>
          <input type="range" min="5" max="60" step="5" value={target} onChange={(e) => setTarget(Number(e.target.value))} />
        </label>
      </div>
      <div className="need__scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {hours.map((h) => (
                <th key={h} scope="col">
                  {hourName(h)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {plan.days.map((d, i) => (
              <tr key={d.day}>
                <th scope="row">
                  <button className="need__day" onClick={() => onPick(i)}>
                    {dayName(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}
                  </button>
                </th>
                {hours.map((h) => {
                  const n = need[i][h];
                  const title = `${dayName(d.day, { weekday: 'long' })} ${hourName(h)}: about ${Math.round(d.lines[line.id][h])} people, ${plural(n, 'room')} needed${n > have ? `, you have ${have}` : ''}`;
                  return (
                    <td key={h} className={`${n > have ? 'is-short' : ''}${n ? '' : ' is-none'}`} style={{ '--k': `${Math.round((n / Math.max(peak, 1)) * 62)}%` }} title={title} aria-label={title}>
                      {n || ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="need__key">
        <i className="is-short" /> more rooms needed than you have
      </p>
    </section>
  );
}
