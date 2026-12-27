// The clinic floor: one painted line per queue, running from the door to its rooms.
// Everyone waiting stands on their line; when they are called they walk to the room.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { humanWait } from '../../server/queue.js';

const OFF = 200; // lines start this far outside the picture, where new people come in

/** Pixel size of an element, kept up to date. */
export function useSize(ref) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function layout(services, counters, w, h) {
  const small = w < 760;
  const roomW = small ? 124 : 236;
  const roomX = w - roomW - (small ? 12 : Math.max(24, w * 0.035));
  const gap = small ? 50 : 60;
  const n = services.length;
  const floorTop = h - n * gap + (small ? 4 : 0);
  const order = (c) => services.findIndex((s) => c.serviceIds.includes(s.id));
  const rooms = counters.filter((c) => order(c) >= 0).sort((a, b) => order(a) - order(b));
  const top = small ? 14 : 30;
  const room = Math.min(small ? 74 : 104, (floorTop - top - 10) / Math.max(1, rooms.length));
  const placed = rooms.map((c, i) => ({ ...c, x: roomX, y: top + i * room, w: roomW, h: room - (small ? 8 : 12), line: order(c) }));
  const r = small ? 14 : 22;
  const lines = services.map((s, i) => {
    const y = floorTop + i * gap;
    const x = roomX - (small ? 20 : 40) - (n - 1 - i) * (small ? 20 : 34);
    const own = placed.filter((c) => c.line === i);
    const paths = Object.fromEntries(
      own.map((c) => {
        const ry = c.y + c.h / 2;
        return [c.id, `M${-OFF},${y} H${x - r} Q${x},${y} ${x},${y - r} V${ry + r} Q${x},${ry} ${x + r},${ry} H${c.x}`];
      }),
    );
    return { ...s, y, stop: x - r - (small ? 24 : 34), paths };
  });
  return { small, placed, lines, step: small ? 46 : 62 };
}

export default function Floor({ snapshot, you, className = '' }) {
  const box = useRef(null);
  const { w, h } = useSize(box);
  const map = useMemo(() => (w && h ? layout(snapshot.services, snapshot.counters, w, h) : null), [snapshot.services, snapshot.counters, w, h]);

  const people = [];
  if (map) {
    for (const line of map.lines) {
      const first = Object.keys(line.paths)[0];
      // On a narrow screen the line closes up so that you are still in the picture.
      const mine = line.waiting.indexOf(you);
      const step = mine > 0 ? Math.min(map.step, (line.stop - 30) / mine) : map.step;
      line.waiting.forEach((token, k) => people.push({ token, line, path: first ? line.paths[first] : `M${-OFF},${line.y} H${line.stop}`, x: line.stop - k * step, prio: line.priority.includes(token) }));
      for (const c of snapshot.counters) if (c.nowServing && line.paths[c.id] && c.nowServing.startsWith(line.prefix)) people.push({ token: c.nowServing, line, path: line.paths[c.id], x: null });
    }
  }

  people.sort((a, b) => (a.token === you) - (b.token === you)); // you are drawn on top

  // Each person has a place on their path and walks towards it.
  const walkers = useRef(new Map());
  const nodes = useRef(new Map());
  const frame = useRef(0);
  const seen = useRef(false);
  useEffect(() => {
    if (!map) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || !seen.current;
    const keep = new Set();
    for (const p of people) {
      keep.add(p.token);
      let k = walkers.current.get(p.token);
      if (!k) walkers.current.set(p.token, (k = { d: OFF - 80, geo: document.createElementNS('http://www.w3.org/2000/svg', 'path') }));
      k.geo.setAttribute('d', p.path);
      k.goal = p.x == null ? k.geo.getTotalLength() : p.x + OFF;
      k.enters = p.x == null;
      if (still) k.d = k.goal;
    }
    for (const t of walkers.current.keys()) if (!keep.has(t)) walkers.current.delete(t);
    seen.current = true;
    let last = performance.now();
    const tick = (t) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      let moving = false;
      for (const [token, k] of walkers.current) {
        const left = k.goal - k.d;
        if (Math.abs(left) > 0.5) {
          moving = true;
          const speed = Math.min(420, 60 + Math.abs(left) * 1.6);
          k.d += Math.sign(left) * Math.min(Math.abs(left), speed * dt);
        }
        const at = k.geo.getPointAtLength(Math.max(0, k.d));
        const node = nodes.current.get(token);
        node?.setAttribute('transform', `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`);
        node?.classList.toggle('is-inside', k.enters && k.goal - k.d < 30);
      }
      frame.current = moving ? requestAnimationFrame(tick) : 0;
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  });

  const pw = map?.small ? 42 : 54;
  const ph = map?.small ? 24 : 28;
  return (
    <div className={`floor ${className}`} ref={box}>
      {map && (
        <>
          <svg width={w} height={h} role="img" aria-label={snapshot.services.map((s) => `${s.name}: ${s.waiting.length} waiting`).join('. ')}>
            {[...map.lines].reverse().map((l) => (
              <g key={l.id} className={`tone-${l.tone}`}>
                {Object.values(l.paths).map((d) => (
                  <path key={d} d={d} className="floor__line" strokeWidth={map.small ? 9 : 14} />
                ))}
              </g>
            ))}
            {map.lines.map((l) => (
              <text key={l.id} x={map.small ? 12 : 28} y={l.y + (map.small ? 26 : 32)} className="floor__label">
                <tspan className="floor__name">{l.name}</tspan>
                <tspan dx="8">{`${l.waiting.length || 'nobody'} waiting${!map.small && l.openCounters > 0 ? `, ${humanWait(l.nextWaitSeconds)} if you join now` : ''}`}</tspan>
              </text>
            ))}
            {people.map((p) => (
              <g
                key={p.token}
                ref={(el) => {
                  if (el) nodes.current.set(p.token, el);
                  else nodes.current.delete(p.token);
                }}
                transform="translate(-300 0)"
                className={`floor__person tone-${p.line.tone}${p.x == null ? ' is-called' : ''}${p.token === you ? ' is-you' : ''}`}
              >
                {p.token === you && <path className="floor__pin" d={`M-7,${-ph / 2 - 9} h14 l-7,8 z`} />}
                {p.token === you && (
                  <text className="floor__you" y={-ph / 2 - 14}>
                    You
                  </text>
                )}
                <rect x={-pw / 2} y={-ph / 2} width={pw} height={ph} rx={ph / 2} />
                <text className="floor__token" y={map.small ? 4.5 : 5}>
                  {p.token}
                </text>
              </g>
            ))}
          </svg>
          {map.placed.map((c) => (
            <div key={c.id} className={`floor__room tone-${map.lines[c.line].tone}${c.nowServing === you && you ? ' is-you' : ''}`} style={{ left: c.x, top: c.y, width: c.w, height: c.h }}>
              <span>{c.name}</span>
              <b key={c.nowServing}>{c.status === 'paused' ? 'Paused' : (c.nowServing ?? 'Free')}</b>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
