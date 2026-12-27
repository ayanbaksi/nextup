import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Brand, LangSwitch, LiveBadge } from '../components.jsx';
import { api, myTickets, unlockAudio, useLang, useVenue } from '../lib.js';
import { waitIn } from '../../../server/i18n.js';
import NotFound from './NotFound.jsx';

export default function Join() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { snapshot, error } = useVenue(slug);
  const [lang, w, setLang] = useLang();
  const [serviceId, setServiceId] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  // Someone who already holds a live token here goes straight back to it.
  useEffect(() => {
    const id = myTickets.get(slug);
    if (!id) return;
    api('GET', `/api/tickets/${id}`)
      .then(({ ticket }) => {
        if (['waiting', 'called'].includes(ticket.status)) navigate(`/t/${id}`, { replace: true });
        else myTickets.clear(slug);
      })
      .catch(() => myTickets.clear(slug));
  }, [slug, navigate]);

  useEffect(() => {
    if (snapshot && !snapshot.services.some((s) => s.id === serviceId)) setServiceId(snapshot.services[0]?.id ?? null);
  }, [snapshot, serviceId]);

  if (error) return <NotFound message="There is no queue at this link. Check the QR code or ask at the desk." />;
  if (!snapshot) return <main className="page page--narrow" aria-busy="true" />;

  const join = async (e) => {
    e.preventDefault();
    unlockAudio();
    setBusy(true);
    setFailure(null);
    try {
      const ticket = await api('POST', `/api/venues/${slug}/tickets`, { body: { serviceId, name: name || undefined, lang } });
      myTickets.set(slug, ticket.id);
      navigate(`/t/${ticket.id}`);
    } catch (err) {
      setFailure(err.message);
      setBusy(false);
    }
  };

  const { venue } = snapshot;

  return (
    <main className="page page--narrow join">
      <div className="row-between">
        <Brand />
        <LiveBadge />
      </div>
      <LangSwitch lang={lang} onChange={setLang} />
      <h1 className="display display--venue">{venue.name}</h1>
      {venue.notice && <p className="notice notice--info">{venue.notice}</p>}

      {!venue.intakeOpen ? (
        <p className="notice notice--error">{w.intakeClosed}</p>
      ) : (
        <form onSubmit={join} className="join__form">
          <fieldset className="lines">
            <legend>{w.whichLine}</legend>
            {snapshot.services.map((s) => (
              <label key={s.id} className={`line-option tone-${s.tone}${serviceId === s.id ? ' is-on' : ''}`}>
                <input type="radio" name="service" value={s.id} checked={serviceId === s.id} onChange={() => setServiceId(s.id)} />
                <span className="line-option__letter" aria-hidden="true">
                  {s.prefix}
                </span>
                <span className="line-option__name">{s.name}</span>
                <span className="line-option__meta">
                  <span>
                    {s.waiting.length} {w.waitingNow.toLowerCase()}
                  </span>
                  <strong>{s.openCounters ? waitIn(s.nextWaitSeconds, lang) : w.closed}</strong>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>{w.yourName}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="given-name" placeholder={w.namePlaceholder} />
          </label>
          {failure && <p className="notice notice--error">{failure}</p>}
          <button className="btn btn--primary btn--block" disabled={busy || !serviceId}>
            {busy ? w.gettingToken : w.getToken}
          </button>
        </form>
      )}
      <p className="hint">{w.keepOpen}</p>
      <p className="hint">
        <Link to={`/v/${slug}/board`}>Waiting room board</Link>
      </p>
    </main>
  );
}
