import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Brand, LiveBadge, StaffNav } from '../components.jsx';
import { api, mmss, useNow } from '../lib.js';
import { estimateWaitSeconds, humanWait } from '../../../server/queue.js';
import { KeyGate, PrintSlip, printWhenReady, useStaffView } from '../staff.jsx';

const REASONS = ['Senior citizen', 'Pregnant', 'Emergency', 'Disability', 'Child under 5'];
const short = (s) => (s == null ? 'None yet' : humanWait(s).replace('about ', ''));

function ArrivalsChart({ hours }) {
  const firstHour = hours.findIndex((h) => h > 0);
  const start = Math.max(0, Math.min(firstHour < 0 ? 8 : firstHour - 1, 8));
  const shown = hours.slice(start, 22);
  const max = Math.max(1, ...shown);
  const w = 12;
  return (
    <figure className="arrivals">
      <svg viewBox={`0 0 ${shown.length * w} 60`} preserveAspectRatio="none" role="img" aria-label="People who joined in each hour today">
        {shown.map((n, i) => (
          <rect key={i} x={i * w + 2} y={56 - (n / max) * 52} width={w - 4} height={Math.max(1, (n / max) * 52)} rx="2">
            <title>{`${start + i}:00, ${n} joined`}</title>
          </rect>
        ))}
      </svg>
      <figcaption>
        <span>{start}:00</span>
        <span>Joined per hour</span>
        <span>21:00</span>
      </figcaption>
    </figure>
  );
}

/** What reopening a paused counter would do for the next person who joins. */
function Reopen({ counter, lines }) {
  const line = lines.filter((l) => counter.serviceIds.includes(l.id)).sort((a, b) => b.waiting.length - a.waiting.length)[0];
  if (!line?.waiting.length) return 'Paused. Nobody is waiting for it.';
  const then = humanWait(estimateWaitSeconds({ ahead: line.waiting.length, openCounters: line.openCounters + 1, avgServiceSeconds: line.avgServiceSeconds }));
  return line.openCounters ? `Paused. Reopening it cuts the ${line.name.toLowerCase()} wait from ${humanWait(line.nextWaitSeconds)} to ${then.replace('about ', '')}.` : `Paused. ${line.waiting.length} waiting for ${line.name.toLowerCase()} and no counter is open.`;
}

function Counter({ counter, services, lines, act, busy }) {
  const now = useNow();
  const paused = counter.status === 'paused';
  const cur = counter.current;
  const others = services.filter((s) => s.id !== cur?.serviceId);
  return (
    <article className={`counter${paused ? ' counter--paused' : ''}${cur ? ' counter--busy' : ''}`}>
      <header>
        <h2>{counter.name}</h2>
        <span className="counter__lines">
          {counter.serviceIds.map((id) => (
            <span key={id} className={`chip tone-${services.find((s) => s.id === id)?.tone}`} title={services.find((s) => s.id === id)?.name}>
              {services.find((s) => s.id === id)?.prefix}
            </span>
          ))}
        </span>
        <button className="btn btn--quiet btn--small" disabled={busy} onClick={() => act(counter.id, 'status', { status: paused ? 'open' : 'paused' })}>
          {paused ? 'Reopen' : 'Pause'}
        </button>
      </header>
      {cur ? (
        <div className="counter__current">
          <span className={`counter__token tone-${services.find((s) => s.id === cur.serviceId)?.tone}`}>{cur.token}</span>
          <span className="counter__who">
            {cur.name ?? 'No name given'}
            <small>
              called {mmss(now - cur.calledAt)} ago
              {cur.priority && <span className="tag tag--priority">Priority</span>}
              {cur.held && <span className="tag">Called before</span>}
            </small>
          </span>
        </div>
      ) : (
        <div className="counter__current counter__current--empty">{paused ? <Reopen counter={counter} lines={lines} /> : 'Nobody at this counter'}</div>
      )}
      <div className="counter__actions">
        <button className="btn btn--primary counter__next" disabled={busy || paused} onClick={() => act(counter.id, 'next')}>
          {cur ? 'Done, call next' : 'Call next'}
        </button>
        <button className="btn" disabled={busy || !cur} onClick={() => act(counter.id, 'recall')}>
          Call again
        </button>
        <button className="btn" disabled={busy || !cur} onClick={() => act(counter.id, 'done')}>
          Done
        </button>
        <button className="btn" disabled={busy || !cur} onClick={() => act(counter.id, 'hold')} title="Moves them back 3 places. A second time counts as missed.">
          Not here yet
        </button>
        <label className="send">
          <span className="visually-hidden">Send to another line</span>
          <select
            disabled={busy || !cur || others.length === 0}
            value=""
            onChange={(e) => e.target.value && act(counter.id, 'transfer', { serviceId: e.target.value })}
          >
            <option value="">Send to…</option>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </article>
  );
}

function DeskForm({ slug, staffKey, services, venueName, onFlash }) {
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(false);
  const [reason, setReason] = useState(REASONS[0]);
  const [busy, setBusy] = useState(false);
  const [printed, setPrinted] = useState(null);

  useEffect(() => {
    if (printed) printWhenReady();
  }, [printed]);

  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const t = await api('POST', `/api/venues/${slug}/staff/tickets`, { key: staffKey, body: { serviceId, name: name || undefined, priority, reason: priority ? reason : undefined } });
      onFlash(`Added ${t.token}${t.name ? ` for ${t.name}` : ''}.`);
      setName('');
      setPriority(false);
      setPrinted(t);
    } catch (err) {
      onFlash(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="desk" onSubmit={add}>
      <h2>Add a walk-in</h2>
      <p className="hint">For people without a smartphone. A slip prints with their token.</p>
      <div className="desk__row">
        <label className="field">
          <span>Line</span>
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.prefix}, {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Optional" />
        </label>
      </div>
      <div className="desk__row desk__row--end">
        <label className="check">
          <input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} />
          Priority
        </label>
        {priority && (
          <select aria-label="Reason for priority" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        )}
        <button className="btn btn--primary" disabled={busy || !serviceId}>
          Add and print slip
        </button>
      </div>
      <PrintSlip slug={slug} venue={venueName} ticket={printed} lines={{ wait: 'Please wait to be called.', scan: 'Scan to follow your place on your phone.' }} />
    </form>
  );
}

const EVENT_WORDS = {
  joined: 'joined by phone',
  joined_desk: 'added at the desk',
  joined_kiosk: 'took a kiosk slip',
  called: 'called to',
  recalled: 'called again to',
  done: 'finished at',
  no_show: 'missed at',
  held: 'not here yet at',
  transferred: 'sent from',
  left: 'left the line',
  priority: 'given priority',
  priority_off: 'priority removed',
  opened: 'opened',
  paused: 'paused',
};

function Activity({ items, timeZone }) {
  const fmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone });
  return (
    <ol className="activity">
      {items.map((e, i) => (
        <li key={`${e.at}-${i}`}>
          <time>{fmt.format(e.at)}</time>
          <span>
            {e.token && <b>{e.token} </b>}
            {e.token ? EVENT_WORDS[e.kind] ?? e.kind : ''} {e.counter}
            {!e.token && ` ${EVENT_WORDS[e.kind] ?? e.kind}`}
            {e.kind === 'transferred' && e.detail && <> to {e.detail}</>}
            {e.kind === 'priority' && e.detail && <> ({e.detail})</>}
          </span>
        </li>
      ))}
    </ol>
  );
}

export default function Staff() {
  const { slug } = useParams();
  const { key, setKey, view, error } = useStaffView(slug);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const [filter, setFilter] = useState('all');
  const now = useNow();

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(t);
  }, [flash]);

  if (!key || (!view && error)) return <KeyGate slug={slug} onKey={setKey} error={error} action="Open the counter screen" />;
  if (!view) return <main className="page" aria-busy="true" />;

  const act = async (counterId, action, body) => {
    setBusy(true);
    try {
      const res = await api('POST', `/api/venues/${slug}/staff/counters/${counterId}/${action}`, { key, body });
      if (action === 'next') setFlash(res.called ? null : 'Nobody is waiting in this counter’s lines.');
      if (action === 'transfer') setFlash(`${res.from} is now ${res.to} in the next line. Their phone moved with them.`);
      if (action === 'hold') setFlash(res.outcome === 'held' ? `${res.token} moved back 3 places.` : `${res.token} marked as missed (second time away).`);
    } catch (err) {
      setFlash(err.message);
    } finally {
      setBusy(false);
    }
  };

  const togglePriority = async (t) => {
    try {
      await api('POST', `/api/venues/${slug}/staff/tickets/${t.id}/priority`, { key, body: { priority: !t.priority, reason: t.priority ? undefined : 'Moved up at the desk' } });
    } catch (err) {
      setFlash(err.message);
    }
  };

  const services = view.allServices.filter((s) => s.active);
  const queue = filter === 'all' ? view.queue : view.queue.filter((t) => t.serviceId === filter);
  const { stats } = view;

  return (
    <div className="staff">
      <header className="topbar topbar--staff">
        <Brand />
        <h1>{view.venue.name}</h1>
        <StaffNav slug={slug} active="staff" />
        <LiveBadge />
      </header>

      {flash && (
        <p className="notice notice--info staff__flash" role="status">
          {flash}
        </p>
      )}

      <section className="counters" aria-label="Counters">
        {view.counters.map((c) => (
          <Counter key={c.id} counter={c} services={services} lines={view.services} act={act} busy={busy} />
        ))}
      </section>

      <div className="staff__lower">
        <section className="queue" aria-labelledby="queue-title">
          <div className="queue__head">
            <h2 id="queue-title">
              Waiting <span className="count">{view.queue.length}</span>
            </h2>
            <div className="filters" role="group" aria-label="Show line">
              {[{ id: 'all', prefix: 'All' }, ...services].map((s) => (
                <button key={s.id} className={filter === s.id ? 'is-on' : undefined} aria-pressed={filter === s.id} onClick={() => setFilter(s.id)} title={s.name}>
                  {s.prefix}
                  {s.id !== 'all' && <small>{view.queue.filter((t) => t.serviceId === s.id).length}</small>}
                </button>
              ))}
            </div>
          </div>
          {queue.length === 0 ? (
            <p className="empty">Nobody is waiting here. New people appear the moment they scan the QR code or take a kiosk slip.</p>
          ) : (
            <ol>
              {queue.map((t) => {
                const waited = now - t.joinedAt;
                return (
                  <li key={t.id} className={`${waited > 30 * 60_000 ? 'long' : ''}${t.priority ? ' prio' : ''}`}>
                    <span className={`queue__token tone-${services.find((s) => s.id === t.serviceId)?.tone}`}>{t.token}</span>
                    <span className="queue__name">
                      {t.name ?? 'No name given'}
                      <small>
                        {t.priority && <span className="tag tag--priority">{t.reason ?? 'Priority'}</span>}
                        {t.held && <span className="tag">Called before</span>}
                        {t.transferred && <span className="tag">From another line</span>}
                        {t.source !== 'phone' && <span className="tag">{t.source === 'kiosk' ? 'Kiosk' : 'Desk'}</span>}
                      </small>
                    </span>
                    <span className="queue__waited">{mmss(waited)}</span>
                    <button className={`star${t.priority ? ' is-on' : ''}`} onClick={() => togglePriority(t)} aria-label={t.priority ? `Remove priority from ${t.token}` : `Give ${t.token} priority`} title={t.priority ? 'Remove priority' : 'Give priority'}>
                      ★
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {view.recent.length > 0 && (
            <>
              <h3>Recently finished</h3>
              <ul className="recent">
                {view.recent.map((r) => (
                  <li key={r.id}>
                    <span className="queue__token">{r.token}</span>
                    <span>{r.name ?? 'No name given'}</span>
                    <span className={`tag tag--${r.status}`}>{{ done: 'Seen', no_show: 'Missed', left: 'Left', moved: 'Sent on' }[r.status]}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <div className="staff__side">
          <DeskForm slug={slug} staffKey={key} services={services} venueName={view.venue.name} onFlash={setFlash} />

          <section className="stats" aria-labelledby="stats-title">
            <h2 id="stats-title">Today</h2>
            <dl>
              <div>
                <dt>Seen</dt>
                <dd>{stats.served}</dd>
              </div>
              <div>
                <dt>Average wait</dt>
                <dd>{short(stats.avgWaitSeconds)}</dd>
              </div>
              <div>
                <dt>Longest wait</dt>
                <dd>{short(stats.longestWaitSeconds)}</dd>
              </div>
              <div>
                <dt>Rating</dt>
                <dd>{stats.rating ? `${stats.rating} ★` : 'None yet'}</dd>
              </div>
            </dl>
            <ul className="linestats">
              {view.services.map((s) => (
                <li key={s.id}>
                  <span className={`chip tone-${s.tone}`}>{s.prefix}</span>
                  <span>{s.name}</span>
                  <span>{s.waiting.length} waiting</span>
                  <span>{s.openCounters ? `next ${short(s.nextWaitSeconds)}` : 'closed'}</span>
                </li>
              ))}
            </ul>
            <ArrivalsChart hours={stats.arrivalsByHour} />
          </section>

          <section className="feed" aria-labelledby="feed-title">
            <h2 id="feed-title">Activity</h2>
            <Activity items={view.activity.slice(0, 12)} timeZone={view.venue.timeZone} />
          </section>
        </div>
      </div>
    </div>
  );
}
