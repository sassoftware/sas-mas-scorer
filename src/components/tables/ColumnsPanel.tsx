// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The columns of a table: position, name, label, type, length and format,
 * and, when SAS Information Catalog has analysed the table, what its latest
 * analysis says about each column (completeness, missing and distinct
 * values, classification, privacy, terms and notes, and what changed since
 * the analysis before). The catalog's figures are its own; "Count on the
 * current rows" counts missing and distinct values (and the range and mean
 * of numbers) here, on the rows the current filter keeps, and shows them
 * beside the catalog's, never in their place.
 */

import React, { useDeferredValue, useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button } from '../common';
import { tableProfile, type TableProfile } from '../../api/tables/stats';
import type { Governance } from '../../api/tables/catalog';
import { num, str } from '../../api/tables/profile';
import { tableKey, type TableRef } from '../../utils/tables/tableKey';
import type { GridColumn } from '../../utils/tables/where';
import type { Cell } from '../../utils/tables/clipboard';
import { registerViewCache } from '../../utils/viewCaches';
import { formatPct, formatStat, formatWhen } from './format';
import { CodeModal } from './CodeModal';
import { CompletenessBar, CopyButton, PrivacyBadge } from './catalogBits';
import type { CatalogProfile } from './useCatalogProfile';
import { ClassChip, ColumnGov, MoreMarker, Since, useClassChoices, useSteps } from './profile/bits';
import { inUseClass, shortDate, shownPrivacy } from './profile/model';

const profiles = new Map<string, TableProfile>();
registerViewCache('tablesProfiles', () => profiles.clear());

interface Props {
  table: TableRef;
  columns: GridColumn[];
  where: string;
  governance: Governance | null;
  /** The shared catalog profile of the table. */
  catalog: CatalogProfile;
  /** Opens a column's statistics beside the grid (counted here). */
  onOpenStats: (c: GridColumn) => void;
  /** Opens the Profile view; with a column name, that column's view in it. */
  onOpenProfile: (column?: string) => void;
}

export const ColumnsPanel: React.FC<Props> = ({ table, columns, where, governance, catalog: cat, onOpenStats, onOpenProfile }) => {
  const id = useId();
  const key = `${tableKey(table)}|${where}`;
  const [profile, setProfile] = useState<TableProfile | null>(() => profiles.get(key) ?? null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [findDraft, setFindDraft] = useState('');
  const find = useDeferredValue(findDraft);
  const [showCode, setShowCode] = useState(false);
  const choices = useClassChoices();

  useEffect(() => {
    setProfile(profiles.get(key) ?? null);
    setError(null);
  }, [key]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const p = await tableProfile(table, columns, where);
      profiles.set(key, p);
      setProfile(p);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const latest = cat.latest;
  const analysedAt = latest?.analysedAt ?? str(governance?.table?.attributes?.analysisTimeStamp);
  const rowsAnalysed = num(latest?.table.rowCount);
  const since = cat.previous ? shortDate(cat.previous.analysedAt) : undefined;
  const counted = useMemo(() => new Map((profile?.columns ?? []).map((c) => [c.column.toUpperCase(), c])), [profile]);
  const attrsOf = (name: string) => latest?.columns.get(name.toUpperCase())?.attributes;

  const shown = useMemo(() => {
    const f = find.trim().toUpperCase();
    if (!f) return columns;
    return columns.filter((c) => {
      const cl = inUseClass(cat, c.name, attrsOf(c.name), choices);
      const g = cat.columns.get(c.name.toUpperCase());
      return [c.name, c.label ?? '', cl?.label ?? '', cl?.id ?? '', ...(g?.terms ?? []).map((t) => t.name)].some((s) => s.toUpperCase().includes(f));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, find, cat, choices, latest]);
  const position = useMemo(() => new Map(columns.map((c, i) => [c.name, i + 1])), [columns]);
  // Not reset by `shown` itself: it is made anew when the catalog or the choices arrive.
  const [drawn, more] = useSteps(shown.length, `${tableKey(table)}|${find}`);

  const copy = (): { header: string[]; rows: Cell[][] } => ({
    header: [
      '#', 'Column', 'Label', 'Type', 'Length', 'Format',
      ...(analysedAt ? ['Completeness %', 'Missing', 'Distinct', 'Classification', 'Privacy', 'Terms', 'Notes'] : []),
      ...(profile ? ['Missing (counted)', 'Missing % (counted)', 'Distinct (counted)', 'Min', 'Max', 'Mean'] : []),
    ],
    rows: columns.map((c, i) => {
      const a = attrsOf(c.name);
      const g = cat.columns.get(c.name.toUpperCase());
      const p = counted.get(c.name.toUpperCase());
      return [
        i + 1, c.name, c.label && c.label !== c.name ? c.label : '', c.kind === 'num' ? 'Numeric' : 'Character', c.length, c.format,
        ...(analysedAt
          ? [num(a?.completenessPercent), num(a?.missingCount), num(a?.cardinalityCount), inUseClass(cat, c.name, a, choices)?.label ?? str(a?.semanticTypeId), a ? shownPrivacy(cat, c.name, a) : '', (g?.terms ?? []).map((t) => t.name).join('; '), g?.notes.length ?? 0]
          : []),
        ...(profile ? [p?.nmiss ?? '', p && profile.rows ? formatPct(p.nmiss, profile.rows) : '', p?.distinct ?? '', p?.min ?? '', p?.max ?? '', p?.mean ?? ''] : []),
      ];
    }),
  });

  return (
    <div className="tcols">
      <div className="tcols__bar">
        <label className="tcols__find" htmlFor={`${id}-find`}>
          <span>Find a column</span>
          <input id={`${id}-find`} type="search" className="sas-input" value={findDraft} onChange={(e) => setFindDraft(e.target.value)} placeholder="Name, label, classification or term" />
        </label>
        <span className="tview__spacer" />
        <Button size="small" variant={analysedAt ? 'secondary' : 'primary'} onClick={() => void run()} loading={running}>
          {profile ? 'Count again' : analysedAt ? 'Count on the current rows' : 'Profile all columns'}
        </Button>
        {profile && (
          <Button size="small" variant="secondary" onClick={() => setShowCode(true)}>
            Open as SAS code
          </Button>
        )}
        <CopyButton get={copy} />
      </div>
      {analysedAt ? (
        <p className="tcols__note">
          Catalog metrics of the latest analysis ({formatWhen(analysedAt)}){governance?.stale ? '; the table changed since' : ''}.{' '}
          <button type="button" className="tables-link" onClick={() => onOpenProfile()}>Open the profile</button>
          {' '}for every metric, the values, patterns and changes between analyses. Select a column name for its profile.
        </p>
      ) : (
        <p className="tcols__note">
          SAS Information Catalog has not analysed this table. Profile all columns counts missing and distinct values of every column
          {where ? ' on the rows the filter keeps' : ''}; numbers also get their range and mean. Select a column for its statistics.
        </p>
      )}
      {profile && (
        <p className="tcols__note">
          Counted here on {formatStat(profile.rows)} rows{profile.where ? <> matching <code>{profile.where}</code></> : ''}.
          {profile.skipped > 0 ? ` The last ${profile.skipped} columns were left out; open a column's statistics for them.` : ''}
        </p>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      <div className="tcols__scroll" data-steps-root="">
        <table className="tcols__table">
          <caption className="sr-only">Columns of {table.name}</caption>
          <thead>
            {(analysedAt || profile) && (
              <tr className="tcols__groups">
                <td colSpan={4} />
                {analysedAt && <th scope="colgroup" colSpan={6}>Latest catalog analysis</th>}
                {profile && <th scope="colgroup" colSpan={5}>Counted here</th>}
                <td />
              </tr>
            )}
            <tr>
              <th scope="col" className="tcols__num">#</th>
              <th scope="col">Column</th>
              <th scope="col">Label</th>
              <th scope="col" title="Type and length, and the format when there is one">Type</th>
              {analysedAt && (
                <>
                  <th scope="col" title={cat.metricHelp('completenessPercent')}>{cat.metricLabel('completenessPercent')}</th>
                  <th scope="col" className="tcols__num" title={cat.metricHelp('missingCount')}>Missing</th>
                  <th scope="col" className="tcols__num" title={cat.metricHelp('cardinalityCount')}>Distinct</th>
                  <th scope="col">Classification</th>
                  <th scope="col">Privacy</th>
                  <th scope="col">Terms and notes</th>
                </>
              )}
              {profile && (
                <>
                  <th scope="col" className="tcols__num">Missing</th>
                  <th scope="col" className="tcols__num">Distinct</th>
                  <th scope="col" className="tcols__num">Min</th>
                  <th scope="col" className="tcols__num">Max</th>
                  <th scope="col" className="tcols__num">Mean</th>
                </>
              )}
              <th scope="col"><span className="sr-only">Statistics</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, drawn).map((c) => {
              const a = attrsOf(c.name);
              const b = cat.before(c.name);
              const g = cat.columns.get(c.name.toUpperCase());
              const p = counted.get(c.name.toUpperCase());
              const missPct = p && profile?.rows ? (p.nmiss / profile.rows) * 100 : null;
              const isNew = !!cat.previous && !!a && !b;
              return (
                <tr key={c.name}>
                  <td className="tcols__num">{position.get(c.name)}</td>
                  <th scope="row">
                    {a ? (
                      <button type="button" className="tcols__name" onClick={() => onOpenProfile(c.name)} title="Open the column's profile">
                        {c.name}
                      </button>
                    ) : (
                      <button type="button" className="tcols__name" onClick={() => onOpenStats(c)} title="Open the column's statistics">
                        {c.name}
                      </button>
                    )}
                    {isNew && <span className="tprof-badge tprof-badge--new" title={`Not in the analysis of ${since}`}><span aria-hidden="true">＋ </span>new</span>}
                  </th>
                  <td className="tcols__label">{c.label && c.label !== c.name ? c.label : ''}</td>
                  <td className="tcols__type">
                    {c.kind === 'num' ? 'Numeric' : 'Character'}
                    {c.length !== undefined && <span className="tstats__muted"> {c.length}</span>}
                    {c.format && <span className="tcols__mono tcols__fmt">{c.format}</span>}
                  </td>
                  {analysedAt && (
                    a ? (
                      <>
                        <td className="tcols__nowrap">
                          <CompletenessBar rows={rowsAnalysed} missing={num(a.missingCount)} blank={c.kind === 'num' ? null : num(a.blankValueCount)} percent={num(a.completenessPercent)} />
                          <Since k="completenessPercent" now={a.completenessPercent} then={b?.completenessPercent} since={since} better="up" />
                        </td>
                        <td className="tcols__num">
                          {formatStat(num(a.missingCount))}
                          <Since k="missingCount" now={a.missingCount} then={b?.missingCount} since={since} better="down" />
                        </td>
                        <td className="tcols__num">
                          {formatStat(num(a.cardinalityCount))}
                          <Since k="cardinalityCount" now={a.cardinalityCount} then={b?.cardinalityCount} since={since} />
                        </td>
                        <td><ClassChip cat={cat} name={c.name} a={a} choices={choices} /></td>
                        <td><PrivacyBadge value={shownPrivacy(cat, c.name, a)} /></td>
                        <td><ColumnGov col={g} /></td>
                      </>
                    ) : (
                      <>
                        <td colSpan={5} className="tstats__muted">Not in the latest analysis</td>
                        <td><ColumnGov col={g} /></td>
                      </>
                    )
                  )}
                  {profile && (
                    <>
                      <td className="tcols__num">
                        {p ? (
                          <span className="tcols__miss">
                            {formatStat(p.nmiss)}
                            {missPct !== null && p.nmiss > 0 && (
                              <>
                                <span className="tstats__muted"> {formatPct(p.nmiss, profile.rows)}</span>
                                <span className="tcols__missbar" aria-hidden="true"><span style={{ width: `${Math.max(2, missPct)}%` }} /></span>
                              </>
                            )}
                          </span>
                        ) : ''}
                      </td>
                      <td className="tcols__num">{p?.distinct === null || p?.distinct === undefined ? '' : formatStat(p.distinct)}</td>
                      <td className="tcols__num">{formatStat(p?.min)}</td>
                      <td className="tcols__num">{formatStat(p?.max)}</td>
                      <td className="tcols__num">{formatStat(p?.mean)}</td>
                    </>
                  )}
                  <td>
                    <button type="button" className="tables-link tcols__stats" onClick={() => onOpenStats(c)} aria-label={`Statistics of ${c.name}, counted on the current rows`} title="Statistics counted on the current rows">
                      Statistics
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <MoreMarker ref={more} shown={drawn} total={shown.length} what="columns" />
        {shown.length === 0 && <p className="tcols__none">No column matches “{find}”.</p>}
      </div>
      {showCode && profile && <CodeModal title="The column profile as SAS code" code={profile.code} onClose={() => setShowCode(false)} />}
    </div>
  );
};

export default ColumnsPanel;
