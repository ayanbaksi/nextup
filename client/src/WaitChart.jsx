// How long people will wait through one day, for two set-ups on the same axes.
import { useRef, useState } from 'react';
import { useSize } from './Floor.jsx';

export const hourName = (h) => {
  const m = Math.round((h % 1) * 60);
  const hr = Math.floor(h);
  return `${hr % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${hr % 24 < 12 ? 'am' : 'pm'}`;
};
export const minutes = (m) => {
  if (m == null) return 'closed';
  const r = Math.round(m);
  return r < 1 ? 'under a minute' : r < 60 ? `${r} min` : `${Math.floor(r / 60)} h${r % 60 ? ` ${r % 60} min` : ''}`;
};

export default function WaitChart({ before, after, arrivals, changed, target, tone = 0, height = 300 }) {
  const box = useRef(null);
  const { w } = useSize(box);
  const [hover, setHover] = useState(null);
  const pad = { l: 44, r: 14, t: 18, b: 54 };
  const all = [...before.waits, ...after.waits];
  const from = Math.floor(Math.min(...all.map((x) => x.at), 24));
  const to = Math.ceil(Math.max(...all.map((x) => x.at), from + 1));
  const top = Math.max(target ? target * 1.4 : 10, ...all.map((x) => x.p90)) * 1.08;
  const x = (at) => pad.l + ((at - from) / (to - from)) * (w - pad.l - pad.r);
  const y = (m) => pad.t + (1 - m / top) * (height - pad.t - pad.b);
  const step = [5, 10, 15, 30, 60, 120].find((s) => top / s <= 5) ?? 240;
  const every = w < 560 ? 3 : (to - from) > 9 && w < 900 ? 2 : 1;
  // Breaks in the day (lunch) split the line instead of drawing a slope across them.
  const runs = (list) => list.reduce((acc, p) => ((acc.at(-1)?.at(-1)?.at ?? -9) + 0.6 >= p.at ? acc.at(-1).push(p) : acc.push([p]), acc), []);
  const path = (list, k = 'p90') => runs(list).map((run) => run.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)},${y(p[k]).toFixed(1)}`).join('')).join('');
  const area = (list) => runs(list).map((run) => `${path(run)}L${x(run.at(-1).at)},${y(0)}L${x(run[0].at)},${y(0)}Z`).join('');
  const peak = Math.max(1, ...(arrivals ?? [0]));
  const near = (list) => (hover == null ? null : list.reduce((a, p) => (!a || Math.abs(p.at - hover) < Math.abs(a.at - hover) ? p : a), null));
  const nb = near(before.waits);
  const na = near(after.waits);

  return (
    <div className={`waitchart tone-${tone}`} ref={box} style={{ height }}>
      {w > 0 && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={`Wait through the day. 9 in 10 people wait under ${minutes(before.p90)} with today's rooms${changed ? ` and under ${minutes(after.p90)} with your changes` : ''}.`}
          onPointerMove={(e) => setHover(Math.max(from, Math.min(to, from + ((e.clientX - e.currentTarget.getBoundingClientRect().left - pad.l) / (w - pad.l - pad.r)) * (to - from))))}
          onPointerLeave={() => setHover(null)}
        >
          {Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step).map((m) => (
            <g key={m} className="waitchart__grid">
              <line x1={pad.l} x2={w - pad.r} y1={y(m)} y2={y(m)} />
              <text x={pad.l - 8} y={y(m) + 4} textAnchor="end">
                {m}
              </text>
            </g>
          ))}
          <text className="waitchart__unit" x={pad.l} y={11}>
            minutes of waiting
          </text>
          {arrivals?.map((n, h) =>
            n > 0 && h >= from && h < to ? <rect key={h} className="waitchart__arrive" x={x(h) + 2} width={Math.max(1, x(h + 1) - x(h) - 4)} y={height - 24 - (n / peak) * 22} height={(n / peak) * 22} rx="2" /> : null,
          )}
          {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => ((h - from) % every === 0 && h < to ? (
            <text key={h} className="waitchart__hour" x={x(h)} y={height - 6}>
              {hourName(h)}
            </text>
          ) : null))}
          {target && (
            <g className="waitchart__target">
              <line x1={pad.l} x2={w - pad.r} y1={y(target)} y2={y(target)} />
              <text x={w - pad.r} y={y(target) - 6} textAnchor="end">
                your limit, {target} min
              </text>
            </g>
          )}
          {changed && <path className="waitchart__before" d={path(before.waits)} />}
          <path className="waitchart__area" d={area(after.waits)} />
          <path className="waitchart__after" d={path(after.waits)} />
          {na && (
            <g className="waitchart__hover">
              <line x1={x(na.at)} x2={x(na.at)} y1={pad.t} y2={height - pad.b} />
              <circle cx={x(na.at)} cy={y(na.p90)} r="5" />
            </g>
          )}
        </svg>
      )}
      <p className="waitchart__read">
        {na ? (
          <>
            Arrive around {hourName(Math.floor(na.at * 2) / 2)}: usually <b>{minutes(na.p50)}</b>, rarely over <b>{minutes(na.p90)}</b>
            {changed && nb && <>. Before: {minutes(nb.p90)}</>}
          </>
        ) : (
          <>
            <i className="key key--after" /> {changed ? 'With your changes' : 'With today’s rooms'}
            {changed && (
              <>
                <i className="key key--before" /> With today’s rooms
              </>
            )}
            {arrivals && (
              <>
                <i className="key key--arrive" /> People arriving
              </>
            )}
          </>
        )}
      </p>
    </div>
  );
}
