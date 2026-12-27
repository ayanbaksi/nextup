import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LangSwitch, LiveBadge } from '../components.jsx';
import { api, useLang, useVenue } from '../lib.js';
import { waitIn } from '../../../server/i18n.js';
import { KeyGate, PrintSlip, printWhenReady, useStaffView } from '../staff.jsx';
import NotFound from './NotFound.jsx';

const RESET_MS = 12_000;

/**
 * Front-desk tablet for people without a smartphone: tap a line, a slip prints with the token
 * and a QR code for anyone who wants to follow along on a phone after all.
 */
export default function Kiosk() {
  const { slug } = useParams();
  const { key, setKey, view, error: keyError } = useStaffView(slug);
  const { snapshot, error } = useVenue(slug);
  const [lang, w, setLang] = useLang();
  const [ticket, setTicket] = useState(null);
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);

  useEffect(() => {
    if (!ticket) return;
    printWhenReady();
    const t = setTimeout(() => setTicket(null), RESET_MS);
    return () => clearTimeout(t);
  }, [ticket]);

  if (!key || (!view && keyError)) return <KeyGate slug={slug} onKey={setKey} error={keyError} title="Kiosk" action="Start the kiosk" />;
  if (error) return <NotFound message={error} />;
  if (!snapshot) return <main className="kiosk" aria-busy="true" />;

  const take = async (serviceId) => {
    setBusy(serviceId);
    setFailure(null);
    try {
      setTicket(await api('POST', `/api/venues/${slug}/staff/tickets`, { key, body: { serviceId, lang, source: 'kiosk' } }));
    } catch (err) {
      setFailure(err.message);
    } finally {
      setBusy(null);
    }
  };

  const { venue } = snapshot;
  return (
    <main className="kiosk">
      <header className="kiosk__top">
        <h1>{venue.name}</h1>
        <LangSwitch lang={lang} onChange={setLang} />
        <LiveBadge />
      </header>

      {ticket ? (
        <section className="kiosk__done" aria-live="assertive">
          <p className="kiosk__title">{w.kioskPrinted}</p>
          <p className="kiosk__line">{ticket.service}</p>
          <p className={`led led--kiosk tone-${ticket.tone}`}>{ticket.token}</p>
          <p className="kiosk__meta">{ticket.ahead === 0 ? w.youAreNext : w.ahead(ticket.ahead)}</p>
          <p className="kiosk__meta">{ticket.waitSeconds == null ? w.paused : w.wait(waitIn(ticket.waitSeconds, lang))}</p>
          <div className="kiosk__qr">
            <img src={`/api/venues/${slug}/qr.svg?t=${ticket.id}`} alt="" width="140" height="140" />
            <p>{w.kioskScan}</p>
          </div>
          <button className="btn btn--primary kiosk__again" onClick={() => setTicket(null)}>
            {w.next}
          </button>
          <PrintSlip slug={slug} venue={venue.name} ticket={ticket} lines={{ wait: w.wait(waitIn(ticket.waitSeconds, lang)), scan: w.kioskScan }} />
        </section>
      ) : (
        <section className="kiosk__pick">
          <p className="kiosk__title">{w.kioskTitle}</p>
          <p className="kiosk__sub">{w.whichLine}</p>
          {!venue.intakeOpen ? (
            <p className="notice notice--error">{venue.notice || w.intakeClosed}</p>
          ) : (
            <div className="kiosk__lines">
              {snapshot.services.map((s) => (
                <button key={s.id} className={`kiosk__btn tone-${s.tone}`} disabled={Boolean(busy)} onClick={() => take(s.id)}>
                  <span className="kiosk__letter">{s.prefix}</span>
                  <span className="kiosk__name">{s.name}</span>
                  <span className="kiosk__wait">
                    {s.waiting.length} {w.waitingNow.toLowerCase()}, {s.openCounters ? waitIn(s.nextWaitSeconds, lang) : w.closed}
                  </span>
                </button>
              ))}
            </div>
          )}
          {failure && <p className="notice notice--error">{failure}</p>}
          {venue.notice && venue.intakeOpen && <p className="notice notice--info">{venue.notice}</p>}
        </section>
      )}
    </main>
  );
}
