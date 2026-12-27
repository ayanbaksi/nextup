import { Link } from 'react-router-dom';
import { useConnection } from './lib.js';
import { LANGS } from '../../server/i18n.js';

export const REPO_URL = 'https://github.com/ayanbaksi/nextup';

export function LiveBadge() {
  const state = useConnection();
  return (
    <span className={`live live--${state}`} role="status">
      <span className="live__dot" aria-hidden="true" />
      {state === 'live' ? 'Live' : 'Reconnecting'}
    </span>
  );
}

export function Brand({ to = '/' }) {
  return (
    <Link to={to} className="brand" aria-label="NextUp home">
      <svg viewBox="0 0 64 64" width="30" height="30" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="#16294d" />
        <g fill="none" strokeWidth="8">
          <path d="M0 54h36a8 8 0 0 0 8-8V0" stroke="#1f5eff" />
          <path d="M0 40h22a8 8 0 0 0 8-8V0" stroke="#ffb21a" />
          <path d="M0 26h8a8 8 0 0 0 8-8V0" stroke="#0fae74" />
        </g>
      </svg>
      NextUp
    </Link>
  );
}

/** The paper token slip: the one thing people hold on to while they wait. */
export function Slip({ token, venue, children, label = 'Token', tone = 'paper', line = 0 }) {
  return (
    <div className={`slip slip--${tone} tone-${line}`}>
      <div className="slip__head">{venue}</div>
      <div className="slip__label">{label}</div>
      <div className="slip__token" aria-label={`Token ${token}`}>
        {token}
      </div>
      {children && <div className="slip__body">{children}</div>}
    </div>
  );
}

export function Notice({ children, tone = 'info' }) {
  return <p className={`notice notice--${tone}`}>{children}</p>;
}

/** English / हिन्दी / বাংলা switch for patient screens. */
export function LangSwitch({ lang, onChange }) {
  return (
    <div className="langs" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button key={l.code} type="button" className={`langs__btn${l.code === lang ? ' is-on' : ''}`} aria-pressed={l.code === lang} lang={l.code} onClick={() => onChange(l.code)}>
          {l.name}
        </button>
      ))}
    </div>
  );
}

/** Small header used by every staff-side screen, with links between them. */
export function StaffNav({ slug, active }) {
  const links = [
    ['staff', 'Counters'],
    ['plan', 'Planner'],
    ['analytics', 'Analytics'],
    ['admin', 'Settings'],
    ['kiosk', 'Kiosk'],
    ['board', 'Board'],
  ];
  return (
    <nav className="staffnav" aria-label="Staff screens">
      {links.map(([path, label]) => (
        <Link key={path} to={`/v/${slug}/${path}`} className={active === path ? 'is-on' : undefined} aria-current={active === path ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
