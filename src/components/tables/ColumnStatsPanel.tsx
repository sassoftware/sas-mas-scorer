// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Statistics of one column, beside the grid: counts, missing, distinct, the
 * range and percentiles of a number column, and its most frequent values.
 * Computed where the table lives, on the rows the current filter keeps.
 * Results are kept per table, column and filter, so opening a column again
 * is instant.
 */

import React, { useEffect, useState } from 'react';
import { Alert, Button, IconButton, Loading } from '../common';
import { columnStats, type ColumnStats } from '../../api/tables/stats';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import type { GridColumn, QuickFilter } from '../../utils/tables/where';
import { copyCells, type Cell } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { formatPct, formatStat } from './format';
import { CodeModal } from './CodeModal';
import { CloseIcon } from './tableIcons';

const cache = new Map<string, Promise<ColumnStats>>();
registerViewCache('tablesColumnStats', () => cache.clear());

function statsFor(t: TableRef, c: GridColumn, where: string, fresh: boolean): Promise<ColumnStats> {
  const key = `${tableKey(t)}|${c.name}|${where}`;
  let p = fresh ? undefined : cache.get(key);
  if (!p) {
    p = columnStats(t, c, where);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

/** Drops the kept statistics of a table (after a reload or an edit). */
export function forgetColumnStats(t: TableRef): void {
  const prefix = `${tableKey(t)}|`;
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
}

/** The statistics as rows of [statistic, value], for copying. */
export function statsRows(s: ColumnStats): Cell[][] {
  const all = s.n + s.nmiss;
  const rows: Cell[][] = [
    ['Column', s.column],
    ['Filter', s.where || '(all rows)'],
    ['Values', s.n],
    ['Missing', s.nmiss],
    ['Missing %', formatPct(s.nmiss, all)],
    ['Distinct', s.distinct ?? ''],
  ];
  if (s.kind === 'num') {
    rows.push(['Minimum', s.min], ['Maximum', s.max], ['Mean', s.mean], ['Std deviation', s.std]);
    for (const p of s.pctl ?? []) rows.push([`P${p.p}`, p.value]);
  }
  s.top.forEach((t, i) => rows.push([`Top ${i + 1}: ${t.value === '' ? '(missing)' : t.value}`, t.count]));
  if (s.otherCount) rows.push(['Other values', s.otherCount]);
  return rows;
}

interface Props {
  table: TableRef;
  column: GridColumn;
  where: string;
  onClose: () => void;
  onQuickFilter: (f: QuickFilter) => void;
}

export const ColumnStatsPanel: React.FC<Props> = ({ table, column, where, onClose, onQuickFilter }) => {
  const [stats, setStats] = useState<ColumnStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let active = true;
    setStats(null);
    setError(null);
    statsFor(table, column, where, fresh > 0)
      .then((s) => active && setStats(s))
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [table, column, where, fresh]);

  const all = stats ? stats.n + stats.nmiss : 0;
  const maxTop = stats ? Math.max(1, ...stats.top.map((t) => t.count)) : 1;

  return (
    <aside className="tstats" aria-label={`Statistics of ${column.name}`}>
      <header className="tstats__head">
        <h3 className="tstats__title">
          {column.name}
          <span className="tables-chip">{column.kind === 'num' ? 'number' : 'text'}</span>
        </h3>
        <IconButton aria-label="Close the statistics" onClick={onClose} size="small"><CloseIcon /></IconButton>
      </header>
      {column.label && column.label !== column.name && <p className="tstats__label">{column.label}</p>}
      <p className="tstats__scope">{where ? <>On the rows matching <code>{where}</code></> : 'On all rows'}</p>

      {error && <Alert variant="error">{error}</Alert>}
      {!stats && !error && <Loading message="Computing…" size="small" />}

      {stats && (
        <>
          <dl className="tstats__facts">
            <div><dt>Rows</dt><dd>{formatStat(all)}</dd></div>
            <div><dt>Values</dt><dd>{formatStat(stats.n)}</dd></div>
            <div>
              <dt>Missing</dt>
              <dd>
                {formatStat(stats.nmiss)}
                {stats.nmiss > 0 && <span className="tstats__muted"> {formatPct(stats.nmiss, all)}</span>}
              </dd>
            </div>
            <div><dt>Distinct</dt><dd>{stats.distinct === null ? '—' : formatStat(stats.distinct)}</dd></div>
            {stats.kind === 'num' && (
              <>
                <div><dt>Minimum</dt><dd>{formatStat(stats.min)}</dd></div>
                <div><dt>Maximum</dt><dd>{formatStat(stats.max)}</dd></div>
                <div><dt>Mean</dt><dd>{formatStat(stats.mean)}</dd></div>
                <div><dt>Std deviation</dt><dd>{formatStat(stats.std)}</dd></div>
              </>
            )}
          </dl>

          {stats.kind === 'num' && stats.pctl && stats.pctl.length > 0 && (
            <table className="tstats__pctl">
              <caption>Percentiles</caption>
              <thead>
                <tr>{stats.pctl.map((p) => <th key={p.p} scope="col">P{p.p}</th>)}</tr>
              </thead>
              <tbody>
                <tr>{stats.pctl.map((p) => <td key={p.p}>{formatStat(p.value)}</td>)}</tr>
              </tbody>
            </table>
          )}

          {stats.top.length > 0 && (
            <div className="tstats__top">
              <h4>Most frequent values</h4>
              <ul>
                {stats.top.map((t, i) => {
                  const missing = t.value === '' || t.value === '.';
                  return (
                    <li key={`${i}-${t.value}`}>
                      <button
                        type="button"
                        className="tstats__value"
                        title={missing ? 'Show only rows where it is missing' : 'Show only rows with this value'}
                        onClick={() =>
                          onQuickFilter(
                            missing
                              ? { kind: 'missing', column: column.name, missing: true }
                              : { kind: 'equals', column: column.name, value: t.value, numeric: column.kind === 'num' },
                          )
                        }
                      >
                        <span className={`tstats__v${missing ? ' tstats__v--missing' : ''}`}>{missing ? '(missing)' : t.value}</span>
                        <span className="tstats__n">
                          {formatStat(t.count)} <span className="tstats__muted">{formatPct(t.count, all)}</span>
                        </span>
                        <span className="tstats__bar" aria-hidden="true">
                          <span style={{ width: `${Math.max(1, (t.count / maxTop) * 100)}%` }} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {!!stats.otherCount && (
                <p className="tstats__muted">
                  Other values: {formatStat(stats.otherCount)} rows ({formatPct(stats.otherCount, all)})
                </p>
              )}
              {column.kind === 'num' && stats.top.some((t) => /\d/.test(t.value)) && (
                <p className="tstats__muted">Values are shown formatted; a click filters on the shown value.</p>
              )}
            </div>
          )}

          <div className="tstats__actions">
            <Button
              size="small"
              variant="secondary"
              onClick={() =>
                void copyCells(['Statistic', 'Value'], statsRows(stats)).then((r) =>
                  setCopied(r === 'failed' ? 'Could not copy.' : 'Copied.'),
                )
              }
            >
              Copy
            </Button>
            <Button size="small" variant="secondary" onClick={() => setShowCode(true)}>
              Open as SAS code
            </Button>
            <Button size="small" variant="tertiary" onClick={() => setFresh((n) => n + 1)}>
              Recompute
            </Button>
            <span className="tstats__muted" role="status" aria-live="polite">{copied}</span>
          </div>
        </>
      )}

      {showCode && stats && (
        <CodeModal
          title={`Statistics of ${column.name} as SAS code`}
          code={stats.code}
          note={table.provider === 'cas' ? 'The CAS actions that computed these statistics.' : 'The code that ran in the compute session.'}
          onClose={() => setShowCode(false)}
        />
      )}
    </aside>
  );
};

export default ColumnStatsPanel;
