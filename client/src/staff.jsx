// Shared by the staff-side screens: the key gate, the live staff view and the printed slip.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Brand } from './components.jsx';
import { getSocket, staffKeys } from './lib.js';

export function KeyGate({ slug, onKey, error, title = 'Counter screen', label = 'Staff key for this clinic', demoKey = 'demo', action = 'Open' }) {
  const [key, setKey] = useState('');
  return (
    <main className="page page--narrow">
      <Brand />
      <h1 className="display">{title}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onKey(key.trim());
        }}
      >
        <label className="field">
          <span>{label}</span>
          <input value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" required />
        </label>
        {error && <p className="notice notice--error">{error}</p>}
        <button className="btn btn--primary">{action}</button>
      </form>
      {slug === 'sunrise-clinic' && (
        <p className="hint">
          The demo clinic's key is <code>{demoKey}</code>.
        </p>
      )}
    </main>
  );
}

/** Live staff view over the socket. Returns { key, setKey, view, error }. */
export function useStaffView(slug) {
  const [key, setKey] = useState(() => staffKeys.get(slug));
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!key) return;
    const s = getSocket();
    const watch = () =>
      s.emit('watch-staff', { slug, key }, (res) => {
        if (res?.error) {
          staffKeys.clear(slug);
          setKey(null);
          setView(null);
          setError(res.error);
        } else {
          staffKeys.set(slug, key);
          setError(null);
          setView(res.staff);
        }
      });
    const onStaff = (v) => v.venue.slug === slug && setView(v);
    s.on('connect', watch);
    s.on('staff', onStaff);
    if (s.connected) watch();
    return () => {
      s.off('connect', watch);
      s.off('staff', onStaff);
    };
  }, [slug, key]);

  return { key, setKey, view, error };
}

/**
 * The 58 mm thermal-printer slip. Rendered off-screen and printed with the browser's print
 * dialog; on a kiosk browser started with --kiosk-printing it prints straight away.
 */
export function PrintSlip({ slug, venue, ticket, lines }) {
  if (!ticket) return null;
  const time = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(ticket.joinedAt ?? Date.now());
  return createPortal(
    <div className="print-slip" aria-hidden="true">
      <p className="print-slip__venue">{venue}</p>
      <p className="print-slip__line">{ticket.service}</p>
      <p className="print-slip__token">{ticket.token}</p>
      {ticket.priority && <p className="print-slip__line">PRIORITY</p>}
      <p>{lines?.wait}</p>
      <img src={`/api/venues/${slug}/qr.svg?t=${ticket.id}`} alt="" width="120" height="120" />
      <p className="print-slip__small">{lines?.scan}</p>
      <p className="print-slip__small">{time}</p>
    </div>,
    document.body,
  );
}

/** Waits for the QR image to load, then opens the print dialog. */
export function printWhenReady() {
  const img = document.querySelector('.print-slip img');
  const go = () => setTimeout(() => window.print(), 50);
  if (!img || img.complete) go();
  else {
    img.addEventListener('load', go, { once: true });
    img.addEventListener('error', go, { once: true });
  }
}
