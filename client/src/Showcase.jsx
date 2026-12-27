// Guided demo and command palette. Both only need a list from the app: steps to walk
// through, and commands to run.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import './showcase.css';

const EVENT = 'showcase:open';
export const startTour = () => window.dispatchEvent(new CustomEvent(EVENT, { detail: 'tour' }));
export const openPalette = () => window.dispatchEvent(new CustomEvent(EVENT, { detail: 'palette' }));

export default function Showcase({ steps, commands, onTourStart }) {
  const [tour, setTour] = useState(() => (new URLSearchParams(window.location.search).has('tour') ? 0 : null));
  const [palette, setPalette] = useState(false);
  const begin = useCallback(async () => {
    setPalette(false);
    await onTourStart?.();
    setTour(0);
  }, [onTourStart]);
  useEffect(() => {
    if (tour === 0) onTourStart?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onOpen = (e) => (e.detail === 'tour' ? begin() : setPalette(true));
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((v) => !v);
      }
    };
    window.addEventListener(EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(EVENT, onOpen);
      window.removeEventListener('keydown', onKey);
    };
  }, [begin]);
  return (
    <>
      {palette && <Palette commands={[{ label: 'Start the guided demo', group: 'Help', run: begin }, ...commands]} onClose={() => setPalette(false)} />}
      {tour !== null && <Tour steps={steps} index={tour} setIndex={setTour} />}
    </>
  );
}

function Tour({ steps, index, setIndex }) {
  const step = steps[index];
  const navigate = useNavigate();
  const location = useLocation();
  const [rect, setRect] = useState(null);
  const card = useRef(null);
  const close = useCallback(() => setIndex(null), [setIndex]);
  const go = useCallback((d) => setIndex((i) => (i + d >= steps.length ? null : Math.max(0, i + d))), [setIndex, steps.length]);

  useEffect(() => {
    if (step.to && location.pathname !== step.to.split('?')[0]) navigate(step.to);
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let el = null;
    let scrolled = false;
    let acted = false;
    const tick = () => {
      el = step.target ? document.querySelector(step.target) : null;
      if (el && !scrolled) {
        scrolled = true;
        const r = el.getBoundingClientRect();
        const fits = r.top >= 70 && r.bottom <= window.innerHeight - 40;
        if (!fits) el.scrollIntoView({ block: r.height > window.innerHeight * 0.6 ? 'start' : 'center', behavior: 'instant' });
        if (r.height > window.innerHeight * 0.6) window.scrollBy(0, -80);
      }
      if (el && !acted) {
        acted = true;
        step.act?.(el);
      }
      const r = el?.getBoundingClientRect();
      setRect((old) => (!r ? null : old && Math.abs(old.top - r.top) + Math.abs(old.left - r.left) + Math.abs(old.width - r.width) + Math.abs(old.height - r.height) < 1 ? old : { top: r.top, left: r.left, width: r.width, height: r.height }));
    };
    tick();
    const t = setInterval(tick, 120);
    window.addEventListener('scroll', tick, true);
    return () => {
      clearInterval(t);
      window.removeEventListener('scroll', tick, true);
    };
  }, [step]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      else if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, go]);

  useLayoutEffect(() => {
    card.current?.focus({ preventScroll: true });
  }, [index]);

  // Put the card where it covers least of the thing being shown.
  const style = {};
  if (rect && window.innerWidth > 720) {
    const W = 380;
    const right = window.innerWidth - (rect.left + rect.width);
    const roomBelow = window.innerHeight - (rect.top + rect.height);
    if (right > W + 40) Object.assign(style, { left: rect.left + rect.width + 20, top: Math.max(20, Math.min(window.innerHeight - 280, rect.top)) });
    else if (rect.left > W + 40) Object.assign(style, { left: rect.left - W - 20, top: Math.max(20, Math.min(window.innerHeight - 280, rect.top)) });
    else if (roomBelow > 240) Object.assign(style, { left: Math.max(20, Math.min(window.innerWidth - W - 20, rect.left)), top: rect.top + rect.height + 18 });
    else Object.assign(style, { right: 24, bottom: 24 });
  }
  return (
    <div className="sc-tour">
      {rect && <div className="sc-tour__spot" style={{ top: rect.top - 8, left: rect.left - 8, width: rect.width + 16, height: rect.height + 16 }} />}
      <div className={`sc-tour__card ${Object.keys(style).length ? '' : 'is-docked'}`} style={style} ref={card} tabIndex={-1} role="dialog" aria-label={`Guided demo, step ${index + 1} of ${steps.length}`}>
        <div className="sc-tour__bar" aria-hidden="true">
          {steps.map((s, i) => (
            <i key={s.title} className={i <= index ? 'is-on' : ''} />
          ))}
        </div>
        <h2>{step.title}</h2>
        <p>{step.body}</p>
        <div className="sc-tour__row">
          <button type="button" className="sc-btn sc-btn--quiet" onClick={close}>
            End demo
          </button>
          <span />
          {index > 0 && (
            <button type="button" className="sc-btn" onClick={() => go(-1)}>
              Back
            </button>
          )}
          <button type="button" className="sc-btn sc-btn--main" onClick={() => go(1)}>
            {index === steps.length - 1 ? 'Finish' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Palette({ commands, onClose }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const list = useRef(null);
  const back = useRef(document.activeElement);
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter((c) => words.every((w) => `${c.label} ${c.group ?? ''} ${c.keywords ?? ''}`.toLowerCase().includes(w))).slice(0, 40);
  }, [q, commands]);
  useEffect(() => () => back.current?.focus?.({ preventScroll: true }), []);
  useEffect(() => {
    // Braces matter: scrollIntoView returns a promise in newer browsers, which React would call as a cleanup.
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const run = (c) => {
    onClose();
    if (c.to) navigate(c.to);
    c.run?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') setActive((i) => Math.min(found.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter' && found[active]) run(found[active]);
    else if (e.key !== 'Tab') return;
    e.preventDefault();
  };
  return (
    <div className="sc-pal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sc-pal__box" role="dialog" aria-modal="true" aria-label="Go to or do anything">
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="sc-list"
          aria-activedescendant={found[active] ? `sc-${active}` : undefined}
          aria-label="Search pages and actions"
          placeholder="Go to a page or do something"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
        <ul id="sc-list" role="listbox" ref={list}>
          {found.map((c, i) => (
            <li key={`${c.group}${c.label}`} id={`sc-${i}`} role="option" aria-selected={i === active} onPointerMove={() => setActive(i)} onClick={() => run(c)}>
              <span>{c.label}</span>
              {c.group && <small>{c.group}</small>}
            </li>
          ))}
          {!found.length && <li className="sc-pal__none">Nothing matches “{q}”</li>}
        </ul>
      </div>
    </div>
  );
}
