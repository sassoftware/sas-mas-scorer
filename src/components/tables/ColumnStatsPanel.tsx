// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Statistics of one column, beside the grid. First what SAS Information
 * Catalog's last analysis says (classification, privacy, completeness and
 * its metrics, over all rows at that time), with a way into the full
 * profile; then figures computed now, where the table lives, on the rows the
 * current filter keeps: counts, missing, distinct, the range and percentiles
 * of a number column, and its most frequent values. Computed results are
 * kept per table, column and filter, so opening a column again is instant.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, IconButton, Loading } from '../common';
import { columnStats, type ColumnStats } from '../../api/tables/stats';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import type { GridColumn } from '../../utils/tables/where';
import { copyCells, type Cell } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { formatDay, isoFromSasDate, isoFromSasDatetime, kindOf, KIND_LABEL, valueFilter, type FilterDraft } from '../../utils/tables/filterModel';
import { num, str } from '../../api/tables/profile';
import { formatPct, formatStat, formatWhen } from './format';
import { CodeModal } from './CodeModal';
import { CloseIcon } from './tableIcons';
import { ClassificationChip, CompletenessBar, PrivacyBadge } from './catalogBits';
import type { CatalogProfile } from './useCatalogProfile';
import { shownPrivacy } from './profile/model';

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
  catalog: CatalogProfile;
  onClose: () => void;
  /** Adds a filter (a click on a frequent value). */
  onFilter: (d: FilterDraft) => void;
  /** Opens the Profile tab on this column. */
  onOpenProfile: (column: string) => void;
  /** Says something in the status line. */
  onStatus?: (text: string) => void;
}

/** What the catalog's last analysis says about the column; nothing when it has no profile of it. */
const CatalogFacts: React.FC<{ column: GridColumn; catalog: CatalogProfile; onOpenProfile: (column: string) => void }> = ({ column, catalog, onOpenProfile }) => {
  const at = catalog.latest;
  const x = at?.columns.get(column.name.toUpperCase())?.attributes;
  if (!at || !x) {
    return catalog.columns.size > 0 ? <p className="tstats__muted">The catalog has no profile of this column.</p> : null;
  }
  const kind = kindOf(column);
  const rows = num(at.table.rowCount);
  const miss = num(x.missingCount);
  const value = (k: string): string => {
    const v = num(x[k]);
    if (v === null) return '';
    if (kind === 'date') return formatDay(isoFromSasDate(v));
    if (kind === 'datetime') return formatDay(isoFromSasDatetime(Math.round(v)));
    return formatStat(v);
  };
  const facts: Array<[string, string]> = [
    ['Rows', rows === null ? '' : formatStat(rows)],
    ['Missing', miss === null ? '' : `${formatStat(miss)}${rows ? ` (${formatPct(miss, rows)})` : ''}`],
    ['Distinct', num(x.cardinalityCount) === null ? '' : formatStat(num(x.cardinalityCount))],
  ];
  if (kind === 'text') {
    facts.push(['Blank', num(x.blankValueCount) === null ? '' : formatStat(num(x.blankValueCount))]);
    if (num(x.mismatchedCount) !== null) facts.push(['Mismatched', formatStat(num(x.mismatchedCount))]);
  } else {
    facts.push(['Minimum', value('min')], ['Maximum', value('max')], ['Mean', value('mean')], ['Median', value('median') || value('quantiles50')]);
    if (kind === 'number') facts.push(['Std deviation', value('standardDeviation')]);
  }
  const shown = facts.filter(([, v]) => v !== '');
  const cls = catalog.classification(column.name);
  return (
    <section className="tstats__cat" aria-label="In the catalog profile">
      <h4 className="tstats__h">In the catalog profile</h4>
      <p className="tstats__muted">From the analysis of {formatWhen(at.analysedAt) || at.analysedAt}, over the rows the table had then.</p>
      <div className="tstats__chips">
        <ClassificationChip link={cls} fallbackId={cls ? undefined : str(x.semanticTypeId) || undefined} />
        <PrivacyBadge value={shownPrivacy(catalog, column.name, x)} />
      </div>
      <CompletenessBar rows={rows} missing={miss} blank={num(x.blankValueCount)} percent={num(x.completenessPercent)} width={180} />
      <dl className="tstats__facts">
        {shown.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <div>
        <Button size="small" variant="secondary" onClick={() => onOpenProfile(column.name)}>Open the full profile</Button>
      </div>
    </section>
  );
};

export const ColumnStatsPanel: React.FC<Props> = ({ table, column, where, catalog, onClose, onFilter, onOpenProfile, onStatus }) => {
  const [stats, setStats] = useState<ColumnStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState('');
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Opened from a menu: the focus moves to the panel.
  useEffect(() => titleRef.current?.focus(), [column.name]);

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
        <h3 ref={titleRef} className="tstats__title" tabIndex={-1}>
          {column.name}
          <span className="tables-chip">{KIND_LABEL[kindOf(column)].toLowerCase()}</span>
        </h3>
        <IconButton aria-label="Close the statistics" onClick={onClose} size="small"><CloseIcon /></IconButton>
      </header>
      {column.label && column.label !== column.name && <p className="tstats__label">{column.label}</p>}

      <CatalogFacts column={column} catalog={catalog} onOpenProfile={onOpenProfile} />

      <h4 className="tstats__h">Computed now</h4>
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
                        onClick={() => {
                          const d: FilterDraft | null = missing
                            ? { column: column.name, op: 'missing', values: [] }
                            : valueFilter(column, t.value, undefined, false);
                          if (d) onFilter(d);
                          else onStatus?.(`The shown value ${t.value} cannot be filtered on exactly. Use Add filter and enter the value.`);
                        }}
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
