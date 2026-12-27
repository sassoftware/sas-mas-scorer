// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../common';
import { NODE_COLORS } from '../../flow/constants';
import type { SankeyLink, SankeyModel, SankeyNode } from '../../utils/trace/sankey';

export interface SankeySelection {
  title: string;
  records: number[];
  /** The flow node a records list starts the player at. */
  nodeId: string | null;
}

/** A record played through the diagram. */
export interface SankeyHighlight {
  record: number;
  /** Flow nodes the player has passed, up to and including the current one. */
  visited: ReadonlySet<string>;
  /** The player is at the end of the path: all of it shows as reached. */
  done: boolean;
}

interface SankeyDiagramProps {
  model: SankeyModel;
  /** What the diagram shows, for screen readers. */
  label: string;
  onSelect: (selection: SankeySelection) => void;
  highlight?: SankeyHighlight | null;
}

/**
 * The record's way through the diagram: the nodes and links it passed, the
 * ones the player has reached, and the node it is at. A node stands for flow
 * nodes (none for an outcome or a rule); it is reached once the player has
 * passed one of them, or a node after it. Views whose nodes stand for no flow
 * node show the whole way as reached.
 */
export function highlightPath(model: SankeyModel, h: SankeyHighlight) {
  const path = model.nodes.filter((n) => n.records.includes(h.record)).sort((a, b) => a.column - b.column);
  const mapped = path.some((n) => n.flowNodeIds.length > 0);
  let upTo = path.length - 1;
  if (!h.done && mapped) {
    upTo = 0;
    path.forEach((n, i) => {
      if (n.flowNodeIds.some((id) => h.visited.has(id))) upTo = i;
    });
  }
  const reached = new Set(path.slice(0, upTo + 1).map((n) => n.id));
  return {
    onPath: new Set(path.map((n) => n.id)),
    reached,
    current: path[upTo]?.id ?? null,
    links: new Set(model.links.filter((l) => l.records.includes(h.record)).map((l) => l.id)),
  };
}

const NODE_W = 12;
const GAP = 18;
const PAD_TOP = 34;
const PAD_X = 8;
/** Room for the last column's labels. */
const LABEL_ROOM = 190;
const CHAR_W = 6.6;

const pct = (n: number, total: number): string =>
  total > 0 ? `${n === total ? 100 : Math.min(99.9, Math.round((n / total) * 1000) / 10)}%` : '0%';

function nodeColour(n: SankeyNode): string {
  switch (n.tone) {
    case 'start': return NODE_COLORS.start.border;
    case 'none': return NODE_COLORS.unknown.border;
    case 'outcome': return 'var(--sas-gray-700)';
    case 'value': return NODE_COLORS.assignment.border;
    case 'rule':
    case 'reason': return NODE_COLORS.ruleset.border;
    default: return NODE_COLORS[n.nodeType ?? 'ruleset']?.border ?? NODE_COLORS.unknown.border;
  }
}

interface Placed extends SankeyNode { x: number; y: number; h: number }
interface PlacedLink extends SankeyLink { w: number; y0: number; y1: number; x0: number; x1: number }

function layout(model: SankeyModel, width: number) {
  const columns = Math.max(1, model.columns.length, ...model.nodes.map((n) => n.column + 1));
  const byColumn: SankeyNode[][] = Array.from({ length: columns }, () => []);
  for (const n of model.nodes) byColumn[n.column].push(n);
  const most = Math.max(1, ...byColumn.map((c) => c.length));
  const height = Math.min(900, Math.max(300, most * 40 + 80));
  const usable = height - PAD_TOP - 16 - GAP * (most - 1);
  const k = usable / Math.max(1, model.total);
  const span = columns > 1 ? (width - PAD_X * 2 - LABEL_ROOM - NODE_W) / (columns - 1) : 0;

  // Order each column by where its records come from, then place it from the top.
  const placed = new Map<string, Placed>();
  const into = new Map<string, SankeyLink[]>();
  for (const l of model.links) (into.get(l.target) ?? into.set(l.target, []).get(l.target)!).push(l);
  byColumn.forEach((nodes, c) => {
    const centre = (n: SankeyNode): number => {
      const ins = into.get(n.id) ?? [];
      const weight = ins.reduce((s, l) => s + l.records.length, 0);
      if (!weight) return Number.MAX_SAFE_INTEGER;
      return ins.reduce((s, l) => s + (placed.get(l.source) ? placed.get(l.source)!.y + placed.get(l.source)!.h / 2 : 0) * l.records.length, 0) / weight;
    };
    const order = c === 0 ? [...nodes].sort((a, b) => b.records.length - a.records.length) : [...nodes].sort((a, b) => centre(a) - centre(b) || b.records.length - a.records.length);
    let y = PAD_TOP;
    for (const n of order) {
      const h = Math.max(2, n.records.length * k);
      placed.set(n.id, { ...n, x: PAD_X + c * span, y, h });
      y += h + GAP;
    }
  });

  // Links stack at each end in the order of the node at the other end.
  const out = new Map<string, number>();
  const inn = new Map<string, number>();
  const links = [...model.links].sort((a, b) => placed.get(a.target)!.y - placed.get(b.target)!.y);
  const sizedLinks: PlacedLink[] = links.map((l) => ({ ...l, w: Math.max(1, l.records.length * k), y0: 0, y1: 0, x0: 0, x1: 0 }));
  for (const l of sizedLinks) {
    const s = placed.get(l.source)!;
    const o = out.get(s.id) ?? 0;
    l.y0 = s.y + o + l.w / 2;
    l.x0 = s.x + NODE_W;
    out.set(s.id, o + l.w);
  }
  for (const l of [...sizedLinks].sort((a, b) => placed.get(a.source)!.y - placed.get(b.source)!.y)) {
    const t = placed.get(l.target)!;
    const o = inn.get(t.id) ?? 0;
    l.y1 = t.y + o + l.w / 2;
    l.x1 = t.x;
    inn.set(t.id, o + l.w);
  }
  return { nodes: [...placed.values()], links: sizedLinks, height, span, columns };
}

const clip = (text: string, room: number): string => {
  const max = Math.max(6, Math.floor(room / CHAR_W));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * A Sankey drawn in SVG: columns of nodes as tall as their records, and
 * links as wide. Every node and link can be focused and opens its records;
 * the same figures are also available as a table.
 */
export const SankeyDiagram: React.FC<SankeyDiagramProps> = ({ model, label, onSelect, highlight }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [asTable, setAsTable] = useState(false);
  const [hover, setHover] = useState<{ id: string; text: string; x: number; y: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(480, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [asTable]);

  const lay = useMemo(() => layout(model, width), [model, width]);
  const byId = useMemo(() => new Map(lay.nodes.map((n) => [n.id, n])), [lay]);
  const total = model.total;
  const lit = useMemo(() => (highlight ? highlightPath(model, highlight) : null), [model, highlight]);

  const nodeText = (n: SankeyNode) => `${n.label}: ${n.records.length.toLocaleString()} record${n.records.length === 1 ? '' : 's'}, ${pct(n.records.length, total)}`;
  const linkText = (l: SankeyLink) =>
    `${byId.get(l.source)?.label ?? ''} → ${byId.get(l.target)?.label ?? ''}: ${l.records.length.toLocaleString()} record${l.records.length === 1 ? '' : 's'}, ${pct(l.records.length, total)}`;
  const selectNode = (n: SankeyNode) => onSelect({ title: n.label, records: [...n.records].sort((a, b) => a - b), nodeId: n.flowNodeIds[0] ?? null });
  const selectLink = (l: SankeyLink) =>
    onSelect({
      title: `${byId.get(l.source)?.label ?? ''} → ${byId.get(l.target)?.label ?? ''}`,
      records: [...l.records].sort((a, b) => a - b),
      nodeId: byId.get(l.target)?.flowNodeIds[0] ?? byId.get(l.source)?.flowNodeIds[0] ?? null,
    });
  const onKey = (e: React.KeyboardEvent, act: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      act();
    }
  };
  const show = (e: React.MouseEvent | React.FocusEvent, id: string, text: string) => {
    const box = wrapRef.current?.getBoundingClientRect();
    if (!box) return;
    const p = 'clientX' in e ? { x: e.clientX, y: e.clientY } : (() => {
      const r = (e.target as Element).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top };
    })();
    setHover({ id, text, x: p.x - box.left, y: p.y - box.top });
  };

  if (model.nodes.length === 0) return <p className="trace-pop__muted">No traced record has what this view needs.</p>;

  return (
    <div className="trace-sankey">
      <div className="trace-sankey__bar">
        <Button variant="tertiary" size="small" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'Show as a diagram' : 'Show as a table'}
        </Button>
      </div>
      {asTable ? (
        <div className="sas-table__wrapper">
          <table className="sas-table">
            <caption className="sr-only">{label}</caption>
            <thead className="sas-table__head">
              <tr>
                <th className="sas-table__th">From</th>
                <th className="sas-table__th">To</th>
                <th className="sas-table__th">Records</th>
                <th className="sas-table__th">Share</th>
              </tr>
            </thead>
            <tbody>
              {[...model.links]
                .sort((a, b) => (byId.get(a.source)!.column - byId.get(b.source)!.column) || b.records.length - a.records.length)
                .map((l) => (
                  <tr key={l.id} className="sas-table__row">
                    <td className="sas-table__td">{byId.get(l.source)?.label}</td>
                    <td className="sas-table__td">{byId.get(l.target)?.label}</td>
                    <td className="sas-table__td">
                      <button type="button" className="trace-pop__link" onClick={() => selectLink(l)} aria-label={`Show the records: ${linkText(l)}`}>
                        {l.records.length.toLocaleString()}
                      </button>
                    </td>
                    <td className="sas-table__td">{pct(l.records.length, total)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="trace-sankey__canvas" ref={wrapRef} onMouseLeave={() => setHover(null)}>
          <svg width={width} height={lay.height} role="group" aria-label={label} className="trace-sankey__svg">
            {model.columns.map((title, c) =>
              title ? (
                <text key={c} className="trace-sankey__column" x={PAD_X + c * lay.span} y={16}>
                  {clip(title, c === lay.columns - 1 ? LABEL_ROOM : lay.span - 8)}
                </text>
              ) : null,
            )}
            <g className="trace-sankey__links">
              {lay.links.map((l) => {
                const mid = (l.x0 + l.x1) / 2;
                const active = hover?.id === l.id || hover?.id === l.source || hover?.id === l.target;
                const play = !lit
                  ? ''
                  : !lit.links.has(l.id)
                    ? ' trace-sankey__link--off'
                    : lit.reached.has(l.target)
                      ? ' trace-sankey__link--reached'
                      : ' trace-sankey__link--ahead';
                const d = `M${l.x0},${l.y0} C${mid},${l.y0} ${mid},${l.y1} ${l.x1},${l.y1}`;
                return (
                  <React.Fragment key={l.id}>
                    <path
                      d={d}
                      strokeWidth={l.w}
                      className={`trace-sankey__link${active ? ' trace-sankey__link--active' : ''}${play}`}
                      tabIndex={0}
                      role="button"
                      aria-label={`${linkText(l)}. Show records.`}
                      onClick={() => selectLink(l)}
                      onKeyDown={(e) => onKey(e, () => selectLink(l))}
                      onMouseMove={(e) => show(e, l.id, linkText(l))}
                      onFocus={(e) => show(e, l.id, linkText(l))}
                      onBlur={() => setHover(null)}
                    />
                    <path d={d} strokeWidth={l.w + 10} className="trace-sankey__link-focus" aria-hidden="true" />
                  </React.Fragment>
                );
              })}
            </g>
            <g>
              {lay.nodes.map((n) => {
                const room = n.column === lay.columns - 1 ? LABEL_ROOM - 8 : lay.span - NODE_W - 10;
                const isNow = lit?.current === n.id;
                const play = !lit ? '' : !lit.onPath.has(n.id) ? ' trace-sankey__node--off' : isNow ? ' trace-sankey__node--now' : '';
                return (
                  <g
                    key={n.id}
                    className={`trace-sankey__node trace-sankey__node--${n.tone}${play}`}
                    tabIndex={0}
                    role="button"
                    aria-current={isNow ? 'step' : undefined}
                    aria-label={`${isNow ? 'Now: ' : ''}${nodeText(n)}. Show records.`}
                    onClick={() => selectNode(n)}
                    onKeyDown={(e) => onKey(e, () => selectNode(n))}
                    onMouseMove={(e) => show(e, n.id, nodeText(n))}
                    onFocus={(e) => show(e, n.id, nodeText(n))}
                    onBlur={() => setHover(null)}
                  >
                    {isNow && <rect className="trace-sankey__now" x={n.x - 4} y={n.y - 4} width={NODE_W + 8} height={n.h + 8} rx={4} />}
                    <rect x={n.x} y={n.y} width={NODE_W} height={n.h} rx={2} fill={nodeColour(n)} />
                    <rect className="trace-sankey__hit" x={n.x - 4} y={n.y - 4} width={NODE_W + 8 + Math.min(room, n.label.length * CHAR_W + 70)} height={Math.max(n.h, 14) + 8} />
                    <text x={n.x + NODE_W + 6} y={n.y + n.h / 2} dominantBaseline="middle" className="trace-sankey__label">
                      {isNow && <tspan className="trace-sankey__now-tag">Now · </tspan>}
                      <tspan>{clip(n.label, room - (isNow ? 104 : 64))}</tspan>
                      <tspan className="trace-sankey__count"> {n.records.length.toLocaleString()} · {pct(n.records.length, total)}</tspan>
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          {hover && (
            <div className="trace-sankey__tip" role="presentation" style={{ left: hover.x + 12, top: hover.y + 12 }}>
              {hover.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SankeyDiagram;
