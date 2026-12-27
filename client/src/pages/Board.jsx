import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { announcement, chime, speak, unlockAudio, useNow, useVenue } from '../lib.js';
import { t } from '../../../server/i18n.js';
import NotFound from './NotFound.jsx';

export default function Board() {
  const { slug } = useParams();
  const [sound, setSound] = useState(false);
  const [lit, setLit] = useState(null);
  const [lastCall, setLastCall] = useState(null);
  const now = useNow(15_000);

  const { snapshot, error } = useVenue(slug, {
    onAnnounce: ({ token, counter }) => {
      setLit(counter);
      setLastCall({ token, counter });
      if (sound) {
        chime();
        const lang = snapshot?.venue.announceLang ?? 'en';
        setTimeout(() => {
          speak(announcement(token, counter, lang), lang);
          if (lang !== 'en') speak(announcement(token, counter, 'en'), 'en'); // a second time in English
        }, 1300);
      }
    },
  });

  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => setLit(null), 6000);
    return () => clearTimeout(timer);
  }, [lit]);

  if (error) return <NotFound message={error} />;
  if (!snapshot) return <main className="board" aria-busy="true" />;

  const { venue } = snapshot;
  const w = t(venue.announceLang);
  const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: venue.timeZone }).format(now);
  const cols = snapshot.counters.length <= 4 ? snapshot.counters.length : Math.ceil(snapshot.counters.length / 2);

  return (
    <main className="board">
      <header className="board__top">
        <h1>{venue.name}</h1>
        {lastCall && (
          <p className="board__last" key={`${lastCall.token}-${lastCall.counter}`}>
            <span className="led led--small">{lastCall.token}</span> {lastCall.counter}
          </p>
        )}
        {!sound && (
          <button
            className="board__sound"
            onClick={() => {
              unlockAudio();
              window.speechSynthesis?.getVoices();
              setSound(true);
              chime();
            }}
          >
            Turn on sound
          </button>
        )}
        <span className="board__clock">{time}</span>
      </header>

      <section className="board__grid" style={{ '--cols': Math.min(Math.max(cols, 1), 4) }} aria-live="polite">
        {snapshot.counters.map((c) => (
          <div key={c.id} className={`board__cell tone-${snapshot.services.find((s) => c.serviceIds.includes(s.id))?.tone ?? 0}${lit === c.name ? ' board__cell--lit' : ''}${c.status === 'paused' ? ' board__cell--paused' : ''}`}>
            <span className="board__counter">{c.name}</span>
            <span className={`led led--board${c.nowServing ? '' : ' led--idle'}`}>{c.status === 'paused' ? w.closed : (c.nowServing ?? w.free)}</span>
          </div>
        ))}
      </section>

      <footer className="board__foot">
        <div className="board__lines">
          {snapshot.services.map((s) => (
            <div key={s.id} className={`board__next tone-${s.tone}`}>
              <span className="board__line-name">
                <b>{s.prefix}</b> {s.name}
              </span>
              <span className="board__next-list">
                {s.waiting.slice(0, 6).map((tok) => (
                  <span key={tok} className={s.priority.includes(tok) ? 'is-prio' : undefined}>
                    {tok}
                  </span>
                ))}
                {s.waiting.length === 0 && <span className="board__none">0</span>}
                {s.waiting.length > 6 && <span className="board__more">+{s.waiting.length - 6}</span>}
              </span>
            </div>
          ))}
        </div>
        <div className="board__join">
          <img src={`/api/venues/${slug}/qr.svg`} alt="" width="104" height="104" />
          <span>{w.scanToJoin}</span>
        </div>
      </footer>

      {venue.notice && (
        <div className="board__notice" role="note">
          <span>{venue.notice}</span>
        </div>
      )}

    </main>
  );
}
