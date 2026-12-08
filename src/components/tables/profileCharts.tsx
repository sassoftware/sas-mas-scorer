// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Small charts for the catalog profile: value bars, box plots, a line over
 * analyses (with a band for the range of earlier analyses and markers where
 * the record changed), a sparkline, date ranges and a latitude/longitude
 * box. Plain SVG and HTML in one hue (the app's primary blue), 2px lines,
 * 8px or larger markers, recessive axes and a hover or focus tooltip on
 * every mark. Each chart sits next to the numbers it draws (a table, a list
 * or printed values), so nothing rests on the picture alone.
 */

import React, { useMemo, useRef, useState } from 'react';

// --- Tooltip ---

interface Tip {
  x: number;
  y: number;
  content: React.ReactNode;
}

/** A tooltip layer for one chart: `place` from a mark's pointer or focus event, `hide` on leave or blur. */
function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const place = (el: Element, content: React.ReactNode) => {
    const b = box.current?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!b) return;
    setTip({ x: r.left + r.width / 2 - b.left, y: r.top - b.top, content });
  };
  const layer = tip && (
    <div className="tchart__tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
      {tip.content}
    </div>
  );
  return { box, place, hide: () => setTip(null), layer };
}

/** Round, readable axis ticks covering lo..hi (about n steps). */
export function niceTicks(lo: number, hi: number, n = 3): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (lo === hi) {
    const p = Math.abs(lo) * 0.05 || 1;
    lo -= p;
    hi += p;
  }
  const step0 = (hi - lo) / n;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const err = step0 / mag;
  const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= Math.ceil(hi / step) * step + step * 1e-6; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** 1234567 → "1.2M", for axis labels only (exact values are in tooltips and tables). */
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${+(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(v / 1e3).toFixed(0)}K`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(1)}K`;
  return String(+v.toPrecision(3));
}

// --- Value bars ---

export interface BarItem {
  key: string;
  label: React.ReactNode;
  value: number;
  /** Text after the bar; the value when left out. */
  text?: React.ReactNode;
  tip?: React.ReactNode;
  /** An earlier value, drawn as an outline behind the bar. */
  ghost?: number | null;
  muted?: boolean;
}

/** Horizontal bars with the label left and the value right; `max` defaults to the largest value. */
export const Bars: React.FC<{ items: BarItem[]; max?: number; label: string; onPick?: (key: string) => void; wide?: boolean }> = ({
  items, max, label, onPick, wide,
}) => {
  const { box, place, hide, layer } = useTip();
  if (items.length === 0) return <p className="tstats__muted">None recorded.</p>;
  const top = max ?? Math.max(1e-9, ...items.map((i) => Math.max(Math.abs(i.value), i.ghost ?? 0)));
  const pct = (v: number) => `${Math.max(v > 0 ? 1.5 : 0, Math.min(100, (Math.abs(v) / top) * 100))}%`;
  return (
    <div className={`tchart tchart--bars${wide ? ' tchart--bars-wide' : ''}`} ref={box}>
      <ul className="tchart__bars" aria-label={label}>
        {items.map((i) => {
          const body = (
            <>
              <span className="tchart__bar-label">{i.label}</span>
              <span className="tchart__bar-track" aria-hidden="true">
                {i.ghost !== null && i.ghost !== undefined && <span className="tchart__bar-ghost" style={{ width: pct(i.ghost) }} />}
                <span className={`tchart__bar${i.muted ? ' tchart__bar--muted' : ''}`} style={{ width: pct(i.value) }} />
              </span>
              <span className="tchart__bar-value">{i.text ?? i.value.toLocaleString()}</span>
            </>
          );
          const events = i.tip
            ? {
                onMouseEnter: (e: React.MouseEvent) => place(e.currentTarget, i.tip),
                onMouseLeave: hide,
                onFocus: (e: React.FocusEvent) => place(e.currentTarget, i.tip),
                onBlur: hide,
              }
            : {};
          return (
            <li key={i.key}>
              {onPick ? (
                <button type="button" className="tchart__bar-row" onClick={() => onPick(i.key)} {...events}>
                  {body}
                </button>
              ) : (
                <div className="tchart__bar-row" {...events}>
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {layer}
    </div>
  );
};

// --- Box plots ---

export interface BoxStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean?: number | null;
}

export interface BoxRow {
  key: string;
  /** "Now", "Before". */
  tag: string;
  /** The analysis date. */
  name: string;
  s: BoxStats;
}

/** One or more horizontal box plots on a shared axis: whiskers min..max, box q1..q3, a thick line at the median, a diamond at the mean. */
export const BoxPlots: React.FC<{ rows: BoxRow[]; format: (n: number) => string; tick?: (n: number) => string; label: string }> = ({
  rows, format, tick = compact, label,
}) => {
  const { box, place, hide, layer } = useTip();
  const W = 560;
  const L = 112;
  const R = 18;
  const rowH = 46;
  const T = 6;
  const B = 24;
  const H = T + rows.length * rowH + B;
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) {
    lo = Math.min(lo, r.s.min, r.s.mean ?? r.s.min);
    hi = Math.max(hi, r.s.max, r.s.mean ?? r.s.max);
  }
  const ticks = niceTicks(lo, hi, 4);
  const x0 = ticks[0];
  const x1 = ticks[ticks.length - 1];
  const x = (v: number) => L + ((v - x0) / (x1 - x0 || 1)) * (W - L - R);
  const tipOf = (r: BoxRow) => (
    <>
      <strong>{r.tag}: {r.name}</strong>
      <span>Minimum {format(r.s.min)} · 25th percentile {format(r.s.q1)} · Median {format(r.s.median)}</span>
      <span>75th percentile {format(r.s.q3)} · Maximum {format(r.s.max)}{r.s.mean !== null && r.s.mean !== undefined ? ` · Mean ${format(r.s.mean)}` : ''}</span>
    </>
  );
  return (
    <div className="tchart" ref={box}>
      <svg className="tchart__svg" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W * 1.2 }} role="img" aria-label={`${label}. The same numbers are in the table below the chart.`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="tchart__grid" x1={x(t)} x2={x(t)} y1={T} y2={H - B} />
            <text className="tchart__axis" x={x(t)} y={H - 6} textAnchor="middle">{tick(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cy = T + i * rowH + rowH / 2;
          const s = r.s;
          return (
            <g
              key={r.key}
              tabIndex={0}
              className="tchart__focusable"
              onMouseEnter={(e) => place(e.currentTarget, tipOf(r))}
              onMouseLeave={hide}
              onFocus={(e) => place(e.currentTarget, tipOf(r))}
              onBlur={hide}
            >
              <text className="tchart__rowtag" x={L - 10} y={cy - 2} textAnchor="end">{r.tag}</text>
              <text className="tchart__axis" x={L - 10} y={cy + 12} textAnchor="end">{r.name}</text>
              <line className="tchart__whisker" x1={x(s.min)} x2={x(s.q1)} y1={cy} y2={cy} />
              <line className="tchart__whisker" x1={x(s.q3)} x2={x(s.max)} y1={cy} y2={cy} />
              <line className="tchart__whisker" x1={x(s.min)} x2={x(s.min)} y1={cy - 8} y2={cy + 8} />
              <line className="tchart__whisker" x1={x(s.max)} x2={x(s.max)} y1={cy - 8} y2={cy + 8} />
              <rect className="tchart__box" x={x(s.q1)} y={cy - 12} width={Math.max(2, x(s.q3) - x(s.q1))} height={24} rx={3} />
              <line className="tchart__median" x1={x(s.median)} x2={x(s.median)} y1={cy - 12} y2={cy + 12} />
              {s.mean !== null && s.mean !== undefined && <path className="tchart__mean" d={`M${x(s.mean)} ${cy - 6} l6 6 l-6 6 l-6 -6 z`} />}
              <rect className="tchart__hit" x={L - 4} y={cy - 20} width={W - L - R + 8} height={40} />
            </g>
          );
        })}
      </svg>
      {layer}
    </div>
  );
};

/** A small box plot for a card (no axis; the numbers are printed beside it). */
export const MiniBox: React.FC<{ s: BoxStats }> = ({ s }) => {
  const W = 260;
  const H = 30;
  const p = 6;
  const y = 15;
  const x = (v: number) => p + ((v - s.min) / (s.max - s.min || 1)) * (W - 2 * p);
  return (
    <svg className="tchart__mini" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
      <line className="tchart__whisker" x1={x(s.min)} x2={x(s.max)} y1={y} y2={y} />
      <rect className="tchart__box" x={x(s.q1)} y={y - 8} width={Math.max(2, x(s.q3) - x(s.q1))} height={16} rx={2} />
      <line className="tchart__median" x1={x(s.median)} x2={x(s.median)} y1={y - 8} y2={y + 8} />
      {s.mean !== null && s.mean !== undefined && <path className="tchart__mean" d={`M${x(s.mean)} ${y - 5} l5 5 l-5 5 l-5 -5 z`} />}
    </svg>
  );
};

// --- Line over analyses ---

export interface LinePoint {
  at: number;
  value: number | null;
  /** Short date for the axis. */
  label: string;
  /** Longer text for the tooltip (date and time); the label when left out. */
  when?: string;
}

/** A point in time where the record changed (review status, description), drawn as a marker. */
export interface ChartMark {
  at: number;
  tip: string;
}

/**
 * One series over time: 2px line, 9px markers, a crosshair and tooltip on
 * hover; focus the chart and use the arrow keys to step through the points.
 * `band` shades the range of earlier analyses; `marks` draw a dashed line
 * with a triangle where the record changed. `hoverAt` / `onHover` link the
 * chart to a table of the same values.
 */
export const LineChart: React.FC<{
  points: LinePoint[];
  format: (n: number) => string;
  label: string;
  /** Name of the measure, for the tooltip. */
  title?: string;
  width?: number;
  height?: number;
  tick?: (n: number) => string;
  /** Point to ring (the analysis being looked at). */
  current?: number;
  /** Second point to ring, dashed (the one compared with). */
  compare?: number;
  band?: [number, number] | null;
  marks?: ChartMark[];
  /** Smallest value span of the axis (keeps small moves small). */
  minSpan?: number;
  /** Highest the axis may go (100 for percentages). */
  ceiling?: number;
  hoverAt?: number | null;
  onHover?: (at: number | null) => void;
}> = ({ points, format, label, title, width = 320, height = 140, tick = compact, current, compare, band, marks, minSpan, ceiling, hoverAt, onHover }) => {
  const box = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [markTip, setMarkTip] = useState<{ x: number; text: string } | null>(null);
  const W = width;
  const H = height;
  const L = 52;
  const R = 14;
  const T = 18;
  const B = 24;
  const pts = useMemo(() => points.filter((p) => p.value !== null) as Array<LinePoint & { value: number }>, [points]);
  const geo = useMemo(() => {
    if (pts.length === 0) return null;
    let lo = Math.min(...pts.map((p) => p.value));
    let hi = Math.max(...pts.map((p) => p.value));
    if (band) {
      lo = Math.min(lo, band[0]);
      hi = Math.max(hi, band[1]);
    }
    if (minSpan && hi - lo < minSpan) {
      const mid = (hi + lo) / 2;
      lo = mid - minSpan / 2;
      hi = mid + minSpan / 2;
      if (ceiling !== undefined && hi > ceiling) {
        lo -= hi - ceiling;
        hi = ceiling;
      }
    }
    const ticks = niceTicks(lo, hi, 3);
    const y0 = ticks[0];
    const y1 = ticks[ticks.length - 1];
    const t0 = Math.min(...points.map((p) => p.at));
    const t1 = Math.max(...points.map((p) => p.at));
    // Inset from the axis so the first and last points (and their rings) stay clear of the labels.
    const x = (t: number) => (t1 === t0 ? L + (W - L - R) / 2 : L + 14 + ((t - t0) / (t1 - t0)) * (W - L - R - 24));
    const y = (v: number) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
    return { ticks, x, y, t0, t1 };
  }, [pts, points, band, minSpan, ceiling, W, H]);

  if (!geo) return <p className="tstats__muted">No value recorded in any analysis.</p>;
  const { ticks, x, y, t0, t1 } = geo;
  // Short tick labels, unless they would repeat (then the exact values).
  const short = ticks.map(tick);
  const tickText = new Set(short).size === short.length ? short : ticks.map(format);
  const linked = hoverAt !== undefined && hoverAt !== null ? pts.findIndex((p) => p.at === hoverAt) : -1;
  const shown = active ?? (linked >= 0 ? linked : null);
  const a = shown !== null ? pts[shown] : null;
  const prev = shown !== null && shown > 0 ? pts[shown - 1] : null;
  const pick = (i: number | null) => {
    setActive(i);
    onHover?.(i === null ? null : pts[i].at);
  };

  // Axis dates: the ringed points first, then the last and the first, without overlaps.
  const axisDates: number[] = [];
  const order = pts.map((_, i) => i).sort((i, j) => {
    const rank = (k: number) => (pts[k].at === current ? 0 : pts[k].at === compare ? 1 : k === pts.length - 1 ? 2 : k === 0 ? 3 : 4);
    return rank(i) - rank(j);
  });
  for (const i of order) if (!axisDates.some((j) => Math.abs(x(pts[j].at) - x(pts[i].at)) < 44)) axisDates.push(i);

  // Record changes inside the time span, grouped when they fall close together.
  const vm: Array<{ x: number; tips: string[] }> = [];
  if (marks && t1 > t0) {
    for (const m of marks) {
      if (m.at < t0 || m.at > t1 + 60_000) continue;
      const mx = Math.min(W - R, x(m.at));
      const g = vm.find((q) => Math.abs(q.x - mx) < 8);
      if (g) g.tips.push(m.tip);
      else vm.push({ x: mx, tips: [m.tip] });
    }
  }

  const nearest = (clientX: number, svg: SVGSVGElement) => {
    const r = svg.getBoundingClientRect();
    const sx = ((clientX - r.left) / r.width) * W;
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(x(p.at) - sx) < Math.abs(x(pts[best].at) - sx)) best = i;
    });
    return best;
  };
  const boxH = box.current?.clientHeight ?? H;
  const scale = boxH / H;

  return (
    <div className="tchart" ref={box}>
      <svg
        className="tchart__svg tchart__svg--line"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${label}. ${pts.map((p) => `${p.when ?? p.label}: ${format(p.value)}`).join('; ')}. Use the arrow keys to step through the analyses.`}
        onMouseMove={(e) => pick(nearest(e.clientX, e.currentTarget))}
        onMouseLeave={() => {
          pick(null);
          setMarkTip(null);
        }}
        onBlur={() => pick(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const d = e.key === 'ArrowRight' ? 1 : -1;
            pick(Math.max(0, Math.min(pts.length - 1, (active ?? (d > 0 ? -1 : pts.length)) + d)));
          } else if (e.key === 'Escape') pick(null);
        }}
      >
        {band && (
          <rect className="tchart__band" x={L} width={W - L - R} y={y(band[1])} height={Math.max(1.5, y(band[0]) - y(band[1]))}>
            <title>{`Range of earlier analyses: ${format(band[0])} to ${format(band[1])}`}</title>
          </rect>
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line className="tchart__grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
            <text className="tchart__axis" x={L - 6} y={y(t) + 4} textAnchor="end">{tickText[ticks.indexOf(t)]}</text>
          </g>
        ))}
        {axisDates.map((i) => (
          <text
            key={i}
            className={`tchart__axis${pts[i].at === current || pts[i].at === compare ? ' tchart__axis--strong' : ''}`}
            x={x(pts[i].at)}
            y={H - 6}
            textAnchor={pts.length > 1 && i === 0 ? 'start' : pts.length > 1 && i === pts.length - 1 ? 'end' : 'middle'}
          >
            {pts[i].label}
          </text>
        ))}
        {vm.map((m) => (
          <g key={m.x} className="tchart__vmark" onMouseEnter={() => setMarkTip({ x: m.x, text: `Record changed:\n${m.tips.join('\n')}` })} onMouseLeave={() => setMarkTip(null)}>
            <line x1={m.x} x2={m.x} y1={T} y2={H - B} />
            <path d={`M${m.x - 5} ${T - 9}h10l-5 7z`} />
            <rect className="tchart__hit" x={m.x - 7} y={T - 11} width={14} height={H - B - T + 11} />
          </g>
        ))}
        {pts.slice(1).map((p, i) => (
          <line key={p.at} className="tchart__line" x1={x(pts[i].at)} y1={y(pts[i].value)} x2={x(p.at)} y2={y(p.value)} />
        ))}
        {shown !== null && a && <line className="tchart__cross" x1={x(a.at)} x2={x(a.at)} y1={T} y2={H - B} />}
        {pts.map((p, i) => (
          <g key={p.at}>
            {p.at === current && <circle className="tchart__ring" cx={x(p.at)} cy={y(p.value)} r={9} />}
            {p.at === compare && <circle className="tchart__ring tchart__ring--compare" cx={x(p.at)} cy={y(p.value)} r={9} />}
            <circle className={`tchart__dot${i === shown ? ' tchart__dot--active' : ''}`} cx={x(p.at)} cy={y(p.value)} r={i === shown ? 5.5 : 4.5} />
          </g>
        ))}
      </svg>
      {a && (
        <div className="tchart__tip" role="tooltip" style={{ left: `${(x(a.at) / W) * 100}%`, top: y(a.value) * scale }}>
          <strong>{title ? `${title}: ` : ''}{format(a.value)}</strong>
          <span>{a.when ?? a.label}{a.at === current ? ' (current)' : a.at === compare ? ' (compared)' : ''}</span>
          {prev && prev.value !== a.value && (
            <span>
              {a.value > prev.value ? '▲' : '▼'} {format(Math.abs(a.value - prev.value))} since {prev.label}
            </span>
          )}
        </div>
      )}
      {!a && markTip && (
        <div className="tchart__tip tchart__tip--pre" role="tooltip" style={{ left: `${(markTip.x / W) * 100}%`, top: T * scale }}>
          {markTip.text}
        </div>
      )}
    </div>
  );
};

/** Legend for the line charts: only the parts that are drawn. */
export const LineLegend: React.FC<{ band?: boolean; marks?: boolean; rings?: boolean }> = ({ band, marks, rings }) => (
  <div className="tchart__legend tchart__legend--line">
    {band && (
      <span>
        <svg width="22" height="12" aria-hidden="true"><rect className="tchart__band" x="1" y="1" width="20" height="10" /></svg> Range of earlier analyses
      </span>
    )}
    {marks && (
      <span>
        <svg width="14" height="12" aria-hidden="true"><path className="tchart__vmark-sym" d="M2 2h10l-5 7z" /></svg> Review status or description changed
      </span>
    )}
    <span>
      <svg width="34" height="12" aria-hidden="true"><line className="tchart__line" x1="2" y1="6" x2="22" y2="6" /><circle className="tchart__dot" cx="27" cy="6" r="4" /></svg> analysis
    </span>
    {rings && (
      <>
        <span>
          <svg width="22" height="22" aria-hidden="true"><circle className="tchart__ring" cx="11" cy="11" r="8" /><circle className="tchart__dot" cx="11" cy="11" r="4" /></svg> current
        </span>
        <span>
          <svg width="22" height="22" aria-hidden="true"><circle className="tchart__ring tchart__ring--compare" cx="11" cy="11" r="8" /><circle className="tchart__dot" cx="11" cy="11" r="4" /></svg> compared
        </span>
      </>
    )}
  </div>
);

// --- Sparkline ---

/** A tiny line of a few values (oldest first), with the last point marked; for tables and cards. */
export const Sparkline: React.FC<{ values: Array<number | null>; label: string }> = ({ values, label }) => {
  const vs = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null);
  if (vs.length < 2) return null;
  const W = 72;
  const H = 20;
  const lo = Math.min(...vs.map((p) => p.v));
  const hi = Math.max(...vs.map((p) => p.v));
  const x = (i: number) => 4 + (i / Math.max(1, values.length - 1)) * (W - 8);
  const y = (v: number) => (hi === lo ? H / 2 : 4 + (1 - (v - lo) / (hi - lo)) * (H - 8));
  const last = vs[vs.length - 1];
  return (
    <svg className="tchart__spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={label}>
      <title>{label}</title>
      <path className="tchart__spark-line" d={vs.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')} />
      <circle className="tchart__spark-dot" cx={x(last.i)} cy={y(last.v)} r={3} />
    </svg>
  );
};

// --- Date ranges ---

export interface RangeRow {
  key: string;
  label: string;
  /** Milliseconds since 1970. */
  lo: number;
  hi: number;
  tip: string;
}

/** One bar per date column from its earliest to its latest date, on a shared axis of years. */
export const RangeBars: React.FC<{ rows: RangeRow[]; label: string }> = ({ rows, label }) => {
  const { box, place, hide, layer } = useTip();
  if (rows.length === 0) return null;
  const W = 520;
  const L = 120;
  const R = 12;
  const rowH = 28;
  const T = 4;
  const B = 22;
  const H = T + rows.length * rowH + B;
  const y0 = new Date(Math.min(...rows.map((r) => r.lo))).getUTCFullYear();
  const y1 = new Date(Math.max(...rows.map((r) => r.hi))).getUTCFullYear() + 1;
  const years = niceTicks(y0, y1, 4).map((v) => Math.round(v));
  const t0 = Date.UTC(years[0], 0, 1);
  const t1 = Date.UTC(years[years.length - 1], 0, 1);
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  return (
    <div className="tchart" ref={box}>
      <svg className="tchart__svg" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W * 1.2 }} role="img" aria-label={`${label}. The same dates are listed below.`}>
        {years.map((yr) => (
          <g key={yr}>
            <line className="tchart__grid" x1={x(Date.UTC(yr, 0, 1))} x2={x(Date.UTC(yr, 0, 1))} y1={T} y2={H - B} />
            <text className="tchart__axis" x={x(Date.UTC(yr, 0, 1))} y={H - 6} textAnchor="middle">{yr}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cy = T + i * rowH + rowH / 2;
          return (
            <g key={r.key} onMouseEnter={(e) => place(e.currentTarget, r.tip)} onMouseLeave={hide}>
              <text className="tchart__rowname" x={L - 8} y={cy + 4} textAnchor="end">{r.label}</text>
              <rect className="tchart__span" x={x(r.lo)} y={cy - 6} width={Math.max(3, x(r.hi) - x(r.lo))} height={12} rx={3} />
            </g>
          );
        })}
      </svg>
      {layer}
    </div>
  );
};

// --- Latitude / longitude box ---

/** The area between the lowest and highest latitude and longitude, on a plain grid (no map). */
export const BoundingBox: React.FC<{ lat: [number, number]; lon: [number, number]; label: string }> = ({ lat, lon, label }) => {
  const W = 180;
  const H = 90;
  const x = (v: number) => ((v + 180) / 360) * W;
  const y = (v: number) => ((90 - v) / 180) * H;
  return (
    <svg className="tchart__bbox" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <rect className="tchart__bbox-frame" x={0.5} y={0.5} width={W - 1} height={H - 1} />
      {[-60, -30, 0, 30, 60].map((v) => (
        <line key={`h${v}`} className={v === 0 ? 'tchart__grid tchart__grid--zero' : 'tchart__grid'} x1={0} x2={W} y1={y(v)} y2={y(v)} />
      ))}
      {[-120, -60, 0, 60, 120].map((v) => (
        <line key={`v${v}`} className={v === 0 ? 'tchart__grid tchart__grid--zero' : 'tchart__grid'} y1={0} y2={H} x1={x(v)} x2={x(v)} />
      ))}
      <rect className="tchart__bbox-area" x={x(lon[0])} y={y(lat[1])} width={Math.max(2, x(lon[1]) - x(lon[0]))} height={Math.max(2, y(lat[0]) - y(lat[1]))} />
      <text className="tchart__axis" x={3} y={y(0) - 2}>0°</text>
    </svg>
  );
};
