import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Brand, LangSwitch, LiveBadge, Slip } from '../components.jsx';
import { api, chime, enablePush, getSocket, myTickets, pushSupported, unlockAudio, useLang, useNow, useVenue } from '../lib.js';
import { positionIn } from '../../../server/queue.js';
import { waitIn } from '../../../server/i18n.js';
import NotFound from './NotFound.jsx';

function useTicket(id) {
  const [state, setState] = useState({ ticket: null, venue: null, error: null });
  useEffect(() => {
    let alive = true;
    setState({ ticket: null, venue: null, error: null });
    const s = getSocket();
    const load = () =>
      api('GET', `/api/tickets/${id}`)
        .then((res) => alive && setState({ ...res, error: null }))
        .catch((err) => alive && setState((x) => ({ ...x, error: err.message })));
    const watch = () => {
      s.emit('watch-ticket', { id });
      load(); // catch up on anything missed while offline
    };
    const onTicket = (ticket) => ticket.id === id && setState((x) => ({ ...x, ticket }));
    s.on('connect', watch);
    s.on('ticket', onTicket);
    if (s.connected) watch();
    else load();
    return () => {
      alive = false;
      s.off('connect', watch);
      s.off('ticket', onTicket);
    };
  }, [id]);
  return [state, setState];
}

function ring() {
  chime();
  navigator.vibrate?.([400, 150, 400, 150, 600]);
}

/** The line in front of you, drawn: one mark per person, then you. */
function Ahead({ n }) {
  const shown = Math.min(n, 9);
  return (
    <div className="ahead" aria-hidden="true">
      <i className="ahead__door" />
      {Array.from({ length: shown }, (_, i) => (
        <i key={i} className="ahead__person" />
      ))}
      {n > shown && <small>+{n - shown}</small>}
      <i className="ahead__you" />
    </div>
  );
}

const AWAY = [0, 5, 10, 20, 30];

/** "I am 10 minutes away": says when to set off, and rings when that time comes. */
function LeaveTime({ id, waitSeconds, lang, w }) {
  const [away, setAway] = useState(() => Number(sessionStorage.getItem(`nextup:away:${id}`)) || 0);
  const now = useNow(10_000);
  // Two minutes in hand, because lines can move faster than expected.
  const spare = waitSeconds - away * 60 - 120;
  const go = away > 0 && spare <= 0;
  useEffect(() => {
    if (go) ring();
  }, [go]);
  const at = new Intl.DateTimeFormat(lang === 'en' ? 'en-IN' : `${lang}-IN`, { hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' }).format(now + Math.max(0, spare) * 1000);
  return (
    <section className={`away${go ? ' is-go' : ''}`} aria-label={w.awayQ}>
      <p>{w.awayQ}</p>
      <div role="group" aria-label={w.awayQ}>
        {AWAY.map((m) => (
          <button
            key={m}
            aria-pressed={away === m}
            className={away === m ? 'is-on' : undefined}
            onClick={() => {
              unlockAudio();
              sessionStorage.setItem(`nextup:away:${id}`, m);
              setAway(m);
            }}
          >
            {m ? w.awayMin(m) : w.awayHere}
          </button>
        ))}
      </div>
      {away > 0 && (
        <p className="away__answer" role="status">
          <b>{go ? w.leaveNow : w.leaveAt(at)}</b>
          <small>{w.leaveHint}</small>
        </p>
      )}
    </section>
  );
}

function Stars({ id, w }) {
  const [sent, setSent] = useState(null);
  if (sent) return <p className="hint">{w.thanks}</p>;
  return (
    <div className="stars">
      <p>{w.rateVisit}</p>
      <div role="group" aria-label={w.rateVisit}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            className="stars__btn"
            aria-label={`${n} / 5`}
            onClick={async () => {
              setSent(n);
              await api('POST', `/api/tickets/${id}/feedback`, { body: { rating: n } }).catch(() => {});
            }}
          >
            ★
          </button>
        ))}
      </div>
    </div>
  );
}

export default function TicketRoute() {
  const { id } = useParams();
  // A fresh page per token, so following a move to the pharmacy starts clean.
  return <Ticket key={id} id={id} />;
}

function Ticket({ id }) {
  const navigate = useNavigate();
  const [{ ticket, venue, error }, setState] = useTicket(id);
  const [lang, w, setLang] = useLang();
  const { snapshot } = useVenue(venue?.slug ?? '__none__');
  const [alerts, setAlerts] = useState(() => (!pushSupported() ? 'unsupported' : Notification.permission));
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [next, setNext] = useState(null); // the new token after a move to another line
  const prev = useRef({ status: null, ahead: null });

  // Staff pressing "Call again" rings the phone again.
  useEffect(() => {
    const s = getSocket();
    s.on('recall', ring);
    return () => s.off('recall', ring);
  }, []);

  // Live position comes from the clinic snapshot, so every change in the line moves this page.
  const live = ticket && snapshot && ticket.status === 'waiting' ? positionIn(snapshot, ticket.serviceId, ticket.token) : null;
  const ahead = live?.ahead ?? ticket?.ahead ?? 0;
  const waitSeconds = live ? live.waitSeconds : ticket?.waitSeconds;

  useEffect(() => {
    if (!ticket) return;
    const before = prev.current;
    if (before.status === 'waiting' && ticket.status === 'called') ring();
    else if (ticket.status === 'waiting' && before.ahead != null && before.ahead > 1 && ahead === 1) ring();
    prev.current = { status: ticket.status, ahead };
  }, [ticket, ahead]);

  // Sent on to another line (doctor → pharmacy): fetch the new token and follow it.
  useEffect(() => {
    if (!ticket?.transferredTo) return;
    api('GET', `/api/tickets/${ticket.transferredTo}`).then(({ ticket: t }) => {
      setNext(t);
      if (venue) myTickets.set(venue.slug, t.id);
    });
  }, [ticket?.transferredTo, venue]);

  useEffect(() => {
    if (!next) return;
    const timer = setTimeout(() => navigate(`/t/${next.id}`, { replace: true }), 5000);
    return () => clearTimeout(timer);
  }, [next, navigate]);

  useEffect(() => {
    if (ticket && !ticket.transferredTo && !['waiting', 'called'].includes(ticket.status) && venue) myTickets.clear(venue.slug);
  }, [ticket, venue]);

  useEffect(() => {
    if (ticket?.lang && !localStorage.getItem('nextup:lang')) setLang(ticket.lang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket?.lang]);

  useEffect(() => {
    document.title = ticket ? `${ticket.status === 'called' ? '🔔 ' : `${ahead} ahead, `}${ticket.token}, NextUp` : 'NextUp';
  }, [ticket, ahead]);

  if (error && !ticket) return <NotFound message={error} />;
  if (!ticket) return <main className="page page--narrow" aria-busy="true" />;

  const turnOnAlerts = async () => {
    unlockAudio();
    setAlerts(await enablePush(id));
  };

  const leave = async () => {
    await api('DELETE', `/api/tickets/${id}`);
    setState((x) => ({ ...x, ticket: { ...x.ticket, status: 'left' } }));
  };

  const called = ticket.status === 'called';
  let body;
  if (next) {
    body = (
      <>
        <p className="slip__big">{w.movedTo(next.service, next.token)}</p>
        <Link className="btn btn--primary" to={`/t/${next.id}`} replace>
          {next.token}
        </Link>
      </>
    );
  } else if (ticket.status === 'waiting') {
    body = (
      <>
        <p className="slip__line">{ticket.service}</p>
        <p className="slip__big">{ahead === 0 ? w.youAreNext : w.ahead(ahead)}</p>
        <p>{waitSeconds == null ? w.paused : w.wait(waitIn(waitSeconds, lang))}</p>
        <Ahead n={ahead} />
        {ticket.priority && <p className="tag tag--priority">{w.priorityNote}</p>}
        {ticket.held && <p className="slip__note">{w.heldNote}</p>}
      </>
    );
  } else if (called) {
    body = (
      <>
        <p className="slip__big">{w.goTo(ticket.counter)}</p>
        <p>{w.showToken}</p>
      </>
    );
  } else if (ticket.status === 'done') {
    body = <p className="slip__big">{w.visitDone}</p>;
  } else if (ticket.status === 'no_show') {
    body = (
      <>
        <p className="slip__big">{w.missed}</p>
        <p>{w.missedHelp}</p>
      </>
    );
  } else {
    body = <p className="slip__big">{w.left}</p>;
  }

  return (
    <main className={`page page--narrow ticket${called ? ' ticket--called' : ''}`}>
      <div className="row-between">
        <Brand />
        <LiveBadge />
      </div>
      <LangSwitch lang={lang} onChange={setLang} />

      <Slip token={ticket.token} venue={venue.name} label={w.token} line={ticket.tone} tone={called ? 'call' : ticket.status === 'waiting' && !next ? 'paper' : 'spent'}>
        {body}
      </Slip>

      {ticket.status === 'waiting' && (
        <div className="ticket__actions">
          {waitSeconds != null && <LeaveTime id={id} waitSeconds={waitSeconds} lang={lang} w={w} />}
          {alerts === 'default' && (
            <button className="btn btn--primary btn--block" onClick={turnOnAlerts}>
              🔔 {w.turnOnAlerts}
            </button>
          )}
          {alerts === 'granted' && <p className="hint hint--ok">{w.alertsOn}</p>}
          {(alerts === 'denied' || alerts === 'unsupported') && <p className="hint">{w.alertsBlocked}</p>}

          {confirmLeave ? (
            <div className="confirm">
              <p>{w.leaveQ(ticket.token)}</p>
              <button className="btn btn--danger" onClick={leave}>
                {w.leave}
              </button>
              <button className="btn btn--quiet" onClick={() => setConfirmLeave(false)}>
                {w.stay}
              </button>
            </div>
          ) : (
            <button className="btn btn--quiet" onClick={() => setConfirmLeave(true)}>
              {w.cantWait}
            </button>
          )}
        </div>
      )}

      {ticket.status === 'done' && !ticket.transferredTo && !ticket.rating && <Stars id={id} w={w} />}

      {snapshot && (
        <section className="serving" aria-label={w.nowServing}>
          <h2>{w.nowServing}</h2>
          <ul>
            {snapshot.counters.map((c) => (
              <li key={c.id} className={c.serviceIds.includes(ticket.serviceId) ? 'is-mine' : undefined}>
                <span>{c.name}</span>
                <span className="serving__token">{c.status === 'paused' ? w.closed : c.nowServing ?? w.free}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!['waiting', 'called'].includes(ticket.status) && !next && (
        <p>
          <Link className="btn" to={`/v/${venue.slug}`}>
            {w.newToken}
          </Link>
        </p>
      )}
    </main>
  );
}
