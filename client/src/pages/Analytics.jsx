import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Brand, LiveBadge, StaffNav } from '../components.jsx';
import { api } from '../lib.js';
import { humanWait } from '../../../server/queue.js';
import { KeyGate, useStaffView } from '../staff.jsx';

const RANGES = [7, 30, 90];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const mins = (s) => (s == null ? '–' : humanWait(s).replace('about ', '').replace('under a minute', '<1 min'));
const pct = (x) => `${Math.round(x * 100)}%`;
const shortDay = (key) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** One tooltip for every chart on the page; marks set its text on hover or focus. */
function useTip() {
  const [tip, setTip] = useState(null);
  const bind = (text) => ({
    onMouseEnter: (e) => setTip({ text, x: e.clientX, y: e.clientY }),
    onMouseMove: (e) => setTip({ text, x: e.clientX, y: e.clientY }),
    onMouseLeave: () => setTip(null),
    onFocus: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ text, x: r.left + r.width / 2, y: r.top });
    },
    onBlur: () => setTip(null),
    tabIndex: 0,
    'aria-label': text,
  });
  const node = tip && (
    <div className="tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
      {tip.text}
    </div>
  );
  return [bind, node];
}

function Bars({ values, labels, format, tipText, height = 140, label }) {
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const bw = 100 / values.length;
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f));
  return (
    <figure className="chart">
      <div className="chart__plot" style={{ height }}>
        <div className="chart__grid" aria-hidden="true">
          {ticks.reverse().map((t) => (
            <span key={t}>{format(t)}</span>
          ))}
        </div>
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" role="img" aria-label={label}>
          {values.map((v, i) =>
            v == null ? null : (
              <rect key={i} className="chart__bar" x={i * bw + bw * 0.15} width={bw * 0.7} y={height - (v / max) * (height - 4)} height={Math.max(0.5, (v / max) * (height - 4))} rx="1.2" {...tipText(i)} />
            ),
          )}
        </svg>
      </div>
      <figcaption className="chart__x">
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels.at(-1)}</span>
      </figcaption>
    </figure>
  );
}

function Line({ values, labels, format, tipText, height = 140, label }) {
  const pts = values.map((v, i) => [values.length === 1 ? 50 : (i / (values.length - 1)) * 100, v]);
  const max = Math.max(1, ...values.filter((v) => v != null));
  const y = (v) => height - 6 - (v / max) * (height - 14);
  const path = pts
    .filter(([, v]) => v != null)
    .map(([x, v], i) => `${i ? 'L' : 'M'}${x},${y(v)}`)
    .join(' ');
  return (
    <figure className="chart">
      <div className="chart__plot" style={{ height }}>
        <div className="chart__grid" aria-hidden="true">
          {[max, max / 2, 0].map((t) => (
            <span key={t}>{format(t)}</span>
          ))}
        </div>
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" role="img" aria-label={label}>
          <path d={path} className="chart__line" vectorEffect="non-scaling-stroke" />
          {pts.map(([x, v], i) =>
            v == null ? null : <rect key={i} x={x - 50 / values.length} width={100 / values.length} y="0" height={height} className="chart__hit" {...tipText(i)} />,
          )}
        </svg>
      </div>
      <figcaption className="chart__x">
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels.at(-1)}</span>
      </figcaption>
    </figure>
  );
}

function Heatmap({ grid, bind }) {
  const hours = Array.from({ length: 15 }, (_, i) => i + 7); // 7:00 to 21:00
  const max = Math.max(1, ...grid.flatMap((row) => hours.map((h) => row[h])));
  const step = (n) => (n === 0 ? 0 : Math.min(5, Math.ceil((n / max) * 5)));
  return (
    <figure className="heat">
      <div className="heat__grid" role="table" aria-label="Arrivals by weekday and hour">
        <span />
        {hours.map((h) => (
          <span key={h} className="heat__h">
            {h % 3 === 1 ? `${h}` : ''}
          </span>
        ))}
        {grid.map((row, d) => [
          <span key={`d${d}`} className="heat__d">
            {DAYS[d]}
          </span>,
          ...hours.map((h) => <span key={`${d}-${h}`} className={`heat__cell s${step(row[h])}`} {...bind(`${DAYS[d]} ${h}:00 to ${h + 1}:00, ${row[h]} arrivals`)} />),
        ])}
      </div>
      <figcaption className="heat__legend">
        Fewer <span className="heat__cell s1" /> <span className="heat__cell s2" /> <span className="heat__cell s3" /> <span className="heat__cell s4" /> <span className="heat__cell s5" /> More
      </figcaption>
    </figure>
  );
}

function download(slug, key, days) {
  fetch(`/api/venues/${slug}/staff/export.csv?days=${days}`, { headers: { 'x-staff-key': key } })
    .then((r) => r.blob())
    .then((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${slug}-last-${days}-days.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
}

export default function Analytics() {
  const { slug } = useParams();
  const { key, setKey, view, error } = useStaffView(slug);
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [failure, setFailure] = useState(null);
  const [bind, tip] = useTip();

  useEffect(() => {
    if (!key || !view) return;
    let alive = true;
    api('GET', `/api/venues/${slug}/staff/analytics?days=${days}`, { key })
      .then((d) => alive && setData(d))
      .catch((err) => alive && setFailure(err.message));
    return () => {
      alive = false;
    };
  }, [slug, key, days, Boolean(view)]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!key || (!view && error)) return <KeyGate slug={slug} onKey={setKey} error={error} title="Analytics" action="Open analytics" />;
  if (!view) return <main className="page" aria-busy="true" />;

  const totals = data?.totals;
  const labels = data?.daily.map((d) => shortDay(d.day)) ?? [];
  const ratingsMax = Math.max(1, ...(data?.ratingCounts ?? [1]));
  const sourceTotal = data ? data.sources.phone + data.sources.desk + data.sources.kiosk || 1 : 1;

  return (
    <div className="staff analytics">
      <header className="topbar topbar--staff">
        <Brand />
        <h1>{view.venue.name}</h1>
        <StaffNav slug={slug} active="analytics" />
        <LiveBadge />
      </header>

      <div className="analytics__bar">
        <div className="filters" role="group" aria-label="Date range">
          {RANGES.map((r) => (
            <button key={r} className={days === r ? 'is-on' : undefined} aria-pressed={days === r} onClick={() => setDays(r)}>
              Last {r} days
            </button>
          ))}
        </div>
        <button className="btn btn--small" onClick={() => download(slug, key, days)}>
          Download CSV
        </button>
      </div>

      {failure && <p className="notice notice--error">{failure}</p>}
      {!data ? (
        <p className="empty" aria-busy="true">
          Adding up the visits
        </p>
      ) : (
        <>
          <section className="kpis" aria-label="Summary">
            <div>
              <dt>Patients seen</dt>
              <dd>{totals.served.toLocaleString('en-IN')}</dd>
              <small>{Math.round(totals.served / days)} a day</small>
            </div>
            <div>
              <dt>Average wait</dt>
              <dd>{mins(totals.avgWaitSeconds)}</dd>
              <small>from joining to being called</small>
            </div>
            <div>
              <dt>9 in 10 waited under</dt>
              <dd>{mins(totals.p90WaitSeconds)}</dd>
              <small>90th percentile</small>
            </div>
            <div>
              <dt>Missed calls</dt>
              <dd>{pct(totals.noShowRate)}</dd>
              <small>called but not there</small>
            </div>
            <div>
              <dt>Rating</dt>
              <dd>{totals.rating ? `${totals.rating} ★` : '–'}</dd>
              <small>{totals.ratings} ratings</small>
            </div>
            <div>
              <dt>Sent on to another line</dt>
              <dd>{totals.transfers.toLocaleString('en-IN')}</dd>
              <small>{totals.priority} priority tokens</small>
            </div>
          </section>

          <div className="panels">
            <section className="panel">
              <h2>Patients per day</h2>
              <Bars
                values={data.daily.map((d) => d.joined)}
                labels={labels}
                format={(v) => v}
                label="Patients who joined each day"
                tipText={(i) => bind(`${labels[i]}: ${data.daily[i].joined} joined, ${data.daily[i].served} seen, ${data.daily[i].noShows} missed`)}
              />
            </section>
            <section className="panel">
              <h2>Average wait per day</h2>
              <Line
                values={data.daily.map((d) => (d.avgWaitSeconds == null ? null : d.avgWaitSeconds / 60))}
                labels={labels}
                format={(v) => `${Math.round(v)}m`}
                label="Average minutes waited each day"
                tipText={(i) => bind(`${labels[i]}: average wait ${mins(data.daily[i].avgWaitSeconds)}`)}
              />
            </section>
            <section className="panel panel--wide">
              <h2>When people arrive</h2>
              <p className="hint">Darker means busier. The <Link to={`/v/${slug}/plan`}>planner</Link> turns this into rooms per hour.</p>
              <Heatmap grid={data.heatmap} bind={bind} />
            </section>
            <section className="panel">
              <h2>How long people waited</h2>
              <Bars
                values={data.waitHistogram.map((b) => b.count)}
                labels={[data.waitHistogram[0].label, '', data.waitHistogram.at(-1).label]}
                format={(v) => v.toLocaleString('en-IN')}
                label="Number of visits by length of wait"
                tipText={(i) => bind(`${data.waitHistogram[i].label} min: ${data.waitHistogram[i].count.toLocaleString('en-IN')} visits`)}
              />
            </section>
            <section className="panel">
              <h2>Ratings</h2>
              <ul className="ratings">
                {[5, 4, 3, 2, 1].map((r) => (
                  <li key={r} {...bind(`${r} stars: ${data.ratingCounts[r - 1]} ratings`)}>
                    <span>{r} ★</span>
                    <span className="ratings__track">
                      <span className="ratings__bar" style={{ width: `${(data.ratingCounts[r - 1] / ratingsMax) * 100}%` }} />
                    </span>
                    <span>{data.ratingCounts[r - 1]}</span>
                  </li>
                ))}
              </ul>
              <h3>How people got their token</h3>
              <dl className="sources">
                {[
                  ['phone', 'QR code on a phone'],
                  ['kiosk', 'Kiosk slip'],
                  ['desk', 'Front desk'],
                ].map(([k, name]) => (
                  <div key={k}>
                    <dt>{name}</dt>
                    <dd>{pct(data.sources[k] / sourceTotal)}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section className="panel">
              <h2>By line</h2>
              <table className="table">
                <thead>
                  <tr>
                    <th>Line</th>
                    <th>Tokens</th>
                    <th>Avg wait</th>
                    <th>9 in 10 under</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byService.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <span className={`chip tone-${s.tone}`}>{s.prefix}</span> {s.name}
                      </td>
                      <td>{s.joined.toLocaleString('en-IN')}</td>
                      <td>{mins(s.avgWaitSeconds)}</td>
                      <td>{mins(s.p90WaitSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="panel">
              <h2>By counter</h2>
              <table className="table">
                <thead>
                  <tr>
                    <th>Counter</th>
                    <th>Seen</th>
                    <th>Missed</th>
                    <th>Avg visit</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCounter.map((c) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{c.served.toLocaleString('en-IN')}</td>
                      <td>{c.noShows}</td>
                      <td>{mins(c.avgServiceSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}
      {tip}
    </div>
  );
}
