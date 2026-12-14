// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState } from 'react';
import { Button } from '../common';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import { compareWithRest, type CompareItem, type NumberSummary } from '../../utils/trace/compare';

interface CompareWithRestProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  group: readonly number[];
  nodeId: string | null;
}

const SHOWN = 10;

const fmt = (n: number): string =>
  Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(Math.round(n * 100) / 100);
const pct = (share: number): string => `${Math.round(share * 1000) / 10}%`;

/** Two box plots on one scale: these records against the rest. */
const Boxes: React.FC<{ group: NumberSummary; rest: NumberSummary }> = ({ group, rest }) => {
  const W = 260;
  const LABEL = 40;
  const lo = Math.min(group.min, rest.min);
  const hi = Math.max(group.max, rest.max);
  const x = (v: number) => (hi === lo ? (LABEL + W) / 2 : LABEL + 4 + ((v - lo) / (hi - lo)) * (W - LABEL - 8));
  const row = (s: NumberSummary, y: number, cls: string, label: string) => (
    <g className={cls}>
      <text x={0} y={y + 10} className="trace-compare__axis">
        {label}
      </text>
      <line x1={x(s.min)} x2={x(s.max)} y1={y + 6} y2={y + 6} className="trace-compare__whisker" />
      <rect x={x(s.q1)} y={y} width={Math.max(2, x(s.q3) - x(s.q1))} height={12} rx={2} />
      <line x1={x(s.median)} x2={x(s.median)} y1={y - 2} y2={y + 14} className="trace-compare__median" />
    </g>
  );
  return (
    <svg width={W} height={40} aria-hidden="true" className="trace-compare__boxes">
      {row(group, 4, 'trace-compare__here', 'Here')}
      {row(rest, 24, 'trace-compare__rest', 'Rest')}
    </svg>
  );
};

const Item: React.FC<{ item: CompareItem }> = ({ item }) => (
  <li className="trace-compare__item">
    <div className="trace-compare__head">
      <span className="trace-compare__name">
        {item.name}
        {item.source === 'watched' && <span className="trace-pop__muted"> (watched, on reaching the node)</span>}
      </span>
      <span className="trace-compare__score" title="0 means distributed alike, 1 means no overlap">
        Difference {item.difference.toFixed(2)}
        <span className="trace-compare__score-track" aria-hidden="true">
          <span style={{ width: `${item.difference * 100}%` }} />
        </span>
      </span>
    </div>
    {item.kind === 'number' ? (
      <div className="trace-compare__numbers">
        <Boxes group={item.group as NumberSummary} rest={item.rest as NumberSummary} />
        <p className="trace-pop__muted">
          Median {fmt((item.group as NumberSummary).median)} here (middle half {fmt((item.group as NumberSummary).q1)} to{' '}
          {fmt((item.group as NumberSummary).q3)}), {fmt((item.rest as NumberSummary).median)} in the rest (
          {fmt((item.rest as NumberSummary).q1)} to {fmt((item.rest as NumberSummary).q3)}).
        </p>
      </div>
    ) : (
      <table className="trace-compare__shares">
        <thead>
          <tr>
            <th scope="col">Value</th>
            <th scope="col">Here</th>
            <th scope="col">Rest</th>
          </tr>
        </thead>
        <tbody>
          {(item.group as Array<{ value: string; share: number }>).map((g, k) => {
            const r = (item.rest as Array<{ value: string; share: number }>)[k];
            return (
              <tr key={g.value}>
                <th scope="row">{g.value}</th>
                <td>
                  <span className="trace-compare__bar trace-compare__bar--here" style={{ width: `${Math.max(1, g.share * 80)}px` }} aria-hidden="true" />
                  {pct(g.share)}
                </td>
                <td>
                  <span className="trace-compare__bar trace-compare__bar--rest" style={{ width: `${Math.max(1, (r?.share ?? 0) * 80)}px` }} aria-hidden="true" />
                  {pct(r?.share ?? 0)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    )}
  </li>
);

/**
 * The inputs (and watched values) ranked by how differently they are
 * distributed in these records than in the rest of the batch.
 */
export const CompareWithRest: React.FC<CompareWithRestProps> = ({ batch, aggregate, group, nodeId }) => {
  const [all, setAll] = useState(false);
  const result = useMemo(() => compareWithRest(batch, aggregate, group, nodeId), [batch, aggregate, group, nodeId]);
  const shown = all ? result.items : result.items.slice(0, SHOWN);

  return (
    <div className="trace-compare">
      <p className="trace-compare__note">
        <strong>Association, not cause.</strong> The rules say why these records went this way; this shows how they
        differ from the others. Based on {result.groupN.toLocaleString()} scored record{result.groupN === 1 ? '' : 's'} here
        and {result.restN.toLocaleString()} other{result.restN === 1 ? '' : 's'} in the batch. Numbers are compared by their
        spread, categories by their shares; fewer than 3 records on a side are not compared.
      </p>
      {result.items.length === 0 ? (
        <p className="trace-pop__muted">Nothing to compare: too few records on one side, or no inputs.</p>
      ) : (
        <>
          <ol className="trace-compare__list">
            {shown.map((item) => (
              <Item key={`${item.source}:${item.name}`} item={item} />
            ))}
          </ol>
          {result.items.length > SHOWN && (
            <Button variant="tertiary" size="small" onClick={() => setAll((v) => !v)}>
              {all ? `Show the first ${SHOWN}` : `Show all ${result.items.length}`}
            </Button>
          )}
          <p className="trace-pop__muted">
            In each chart the box spans the middle half of the values, the line the full range, and the tick the median.
          </p>
        </>
      )}
    </div>
  );
};

export default CompareWithRest;
