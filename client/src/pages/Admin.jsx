import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Brand, StaffNav } from '../components.jsx';
import { adminKeys, api, staffKeys } from '../lib.js';
import { LANGS } from '../../../server/i18n.js';
import { KeyGate } from '../staff.jsx';

function Row({ children }) {
  return <div className="admin__row">{children}</div>;
}

export default function Admin() {
  const { slug } = useParams();
  const [key, setKey] = useState(() => adminKeys.get(slug));
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState(null);
  const [flash, setFlash] = useState(null);
  const [newKey, setNewKey] = useState(null);
  const [draft, setDraft] = useState({ notice: '', name: '' });
  const [line, setLine] = useState({ name: '', prefix: '' });
  const [counter, setCounter] = useState({ name: '', serviceIds: [] });

  const load = useCallback(() => {
    if (!key) return;
    api('GET', `/api/venues/${slug}/admin`, { admin: key })
      .then((c) => {
        adminKeys.set(slug, key);
        setCfg(c);
        setDraft({ notice: c.notice ?? '', name: c.name });
        setError(null);
      })
      .catch((err) => {
        adminKeys.clear(slug);
        setKey(null);
        setError(err.message);
      });
  }, [slug, key]);
  useEffect(load, [load]);

  if (!key || (!cfg && error)) return <KeyGate slug={slug} onKey={setKey} error={error} title="Settings" label="Admin key for this clinic" demoKey="demo-admin" action="Open settings" />;
  if (!cfg) return <main className="page" aria-busy="true" />;

  const send = async (method, path, body, message) => {
    try {
      const res = await api(method, `/api/venues/${slug}/admin${path}`, { admin: key, body });
      if (res?.services) setCfg(res);
      setFlash({ tone: 'info', text: message });
      return res;
    } catch (err) {
      setFlash({ tone: 'error', text: err.message });
      return null;
    }
  };

  const rotate = async (role) => {
    if (!window.confirm(role === 'staff' ? 'Make a new staff key? Every counter screen signs out and needs the new key.' : 'Make a new admin key? The old one stops working right away.')) return;
    const res = await send('POST', `/keys/${role}`, undefined, `New ${role} key made.`);
    if (res) {
      setNewKey(res);
      if (role === 'admin') {
        adminKeys.set(slug, res.key);
        setKey(res.key);
      } else staffKeys.set(slug, res.key);
    }
  };

  const nameOf = Object.fromEntries(cfg.services.map((s) => [s.id, s]));
  const origin = window.location.origin;

  return (
    <div className="staff admin">
      <header className="topbar topbar--staff">
        <Brand />
        <h1>{cfg.name}</h1>
        <StaffNav slug={slug} active="admin" />
      </header>

      {cfg.locked && <p className="notice notice--info">This is the shared demo clinic, so its settings are read-only. Set up your own clinic from the home page to change them.</p>}
      {flash && (
        <p className={`notice notice--${flash.tone}`} role="status">
          {flash.text}
        </p>
      )}
      {newKey && (
        <p className="notice notice--info">
          The new {newKey.role} key is <code>{newKey.key}</code>. Copy it now; it is not shown again.
        </p>
      )}

      <div className="admin__grid">
        <section className="panel">
          <h2>Front door</h2>
          <Row>
            <label className="switch">
              <input type="checkbox" checked={cfg.intakeOpen} disabled={cfg.locked} onChange={(e) => send('PATCH', '', { intakeOpen: e.target.checked }, e.target.checked ? 'Now giving out tokens.' : 'Stopped giving out new tokens. People already in line are still served.')} />
              <span>{cfg.intakeOpen ? 'Giving out new tokens' : 'Not giving out new tokens'}</span>
            </label>
          </Row>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send('PATCH', '', { notice: draft.notice }, draft.notice ? 'Notice shown on every screen.' : 'Notice removed.');
            }}
          >
            <label className="field">
              <span>Notice on the board, kiosk and phones</span>
              <input value={draft.notice} maxLength={140} disabled={cfg.locked} placeholder="e.g. Dr Sen is in from 5 PM today" onChange={(e) => setDraft({ ...draft, notice: e.target.value })} />
            </label>
            <button className="btn btn--small" disabled={cfg.locked}>
              Save notice
            </button>
          </form>
          <label className="field">
            <span>Language the board reads calls out in</span>
            <select value={cfg.announceLang} disabled={cfg.locked} onChange={(e) => send('PATCH', '', { announceLang: e.target.value }, 'Announcement language saved.')}>
              {LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                  {l.code !== 'en' ? ', then English' : ''}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="panel">
          <h2>Lines</h2>
          <p className="hint">Each line has its own letter and numbers, like C001 for the doctor and P001 for the pharmacy.</p>
          <ul className="admin__list">
            {cfg.services.map((s) => (
              <li key={s.id} className={s.active ? undefined : 'is-off'}>
                <span className={`chip tone-${s.tone}`}>{s.prefix}</span>
                <span>{s.name}</span>
                <button className="btn btn--quiet btn--small" disabled={cfg.locked} onClick={() => send('PATCH', `/services/${s.id}`, { active: !s.active }, s.active ? `${s.name} switched off.` : `${s.name} switched on.`)}>
                  {s.active ? 'Switch off' : 'Switch on'}
                </button>
              </li>
            ))}
          </ul>
          <form
            className="admin__add"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await send('POST', '/services', line, `${line.name} added.`)) setLine({ name: '', prefix: '' });
            }}
          >
            <input aria-label="Line name" placeholder="New line, e.g. X-ray" value={line.name} maxLength={30} disabled={cfg.locked} onChange={(e) => setLine({ ...line, name: e.target.value })} required />
            <input aria-label="Letter" className="admin__prefix" placeholder="X" value={line.prefix} maxLength={2} disabled={cfg.locked} onChange={(e) => setLine({ ...line, prefix: e.target.value.toUpperCase() })} required />
            <button className="btn btn--small" disabled={cfg.locked}>
              Add line
            </button>
          </form>
        </section>

        <section className="panel">
          <h2>Counters</h2>
          <p className="hint">Tick the lines each counter calls from. A counter can serve more than one.</p>
          <ul className="admin__list admin__list--counters">
            {cfg.counters.map((c) => (
              <li key={c.id}>
                <span className="admin__counter">{c.name}</span>
                <span className="admin__checks">
                  {cfg.services.map((s) => (
                    <label key={s.id} className="check">
                      <input
                        type="checkbox"
                        disabled={cfg.locked || (c.serviceIds.length === 1 && c.serviceIds[0] === s.id)}
                        checked={c.serviceIds.includes(s.id)}
                        onChange={(e) =>
                          send(
                            'PATCH',
                            `/counters/${c.id}`,
                            { serviceIds: e.target.checked ? [...c.serviceIds, s.id] : c.serviceIds.filter((x) => x !== s.id) },
                            `${c.name} now calls from ${(e.target.checked ? [...c.serviceIds, s.id] : c.serviceIds.filter((x) => x !== s.id)).map((id) => nameOf[id]?.prefix).join(', ')}.`,
                          )
                        }
                      />
                      {s.prefix}
                    </label>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <form
            className="admin__add"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await send('POST', '/counters', counter, `${counter.name} added.`)) setCounter({ name: '', serviceIds: [] });
            }}
          >
            <input aria-label="Counter name" placeholder="New counter, e.g. Room 3" value={counter.name} maxLength={24} disabled={cfg.locked} onChange={(e) => setCounter({ ...counter, name: e.target.value })} required />
            <select aria-label="Line for the new counter" disabled={cfg.locked} value={counter.serviceIds[0] ?? ''} onChange={(e) => setCounter({ ...counter, serviceIds: e.target.value ? [e.target.value] : [] })} required>
              <option value="">Calls from…</option>
              {cfg.services
                .filter((s) => s.active)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <button className="btn btn--small" disabled={cfg.locked}>
              Add counter
            </button>
          </form>
        </section>

        <section className="panel">
          <h2>Links and keys</h2>
          <dl className="admin__links">
            <div>
              <dt>Patients join at</dt>
              <dd>
                <Link to={`/v/${slug}`}>{`${origin.replace(/^https?:\/\//, '')}/v/${slug}`}</Link>
              </dd>
            </div>
            <div>
              <dt>Waiting room TV</dt>
              <dd>
                <Link to={`/v/${slug}/board`}>Board</Link>
              </dd>
            </div>
            <div>
              <dt>Front-desk tablet</dt>
              <dd>
                <Link to={`/v/${slug}/kiosk`}>Kiosk</Link>
              </dd>
            </div>
            <div>
              <dt>Wall poster</dt>
              <dd>
                <Link to={`/v/${slug}/poster`}>QR poster to print</Link>
              </dd>
            </div>
          </dl>
          <div className="admin__keys">
            <button className="btn btn--small" disabled={cfg.locked} onClick={() => rotate('staff')}>
              New staff key
            </button>
            <button className="btn btn--small btn--danger" disabled={cfg.locked} onClick={() => rotate('admin')}>
              New admin key
            </button>
          </div>
          <p className="hint">Make a new staff key when someone leaves. Counter screens sign out straight away.</p>
        </section>
      </div>
    </div>
  );
}
