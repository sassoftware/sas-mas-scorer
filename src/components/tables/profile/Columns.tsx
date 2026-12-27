// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Every column of the latest analysis, as cards or as a table, with one
 * Find box (name, label, classification), one Show filter and one Sort.
 * A card holds the column's type and scale, classification, privacy, terms
 * and notes, completeness (filled, missing, blank), a box plot or its most
 * frequent values (as the catalog's bestChartType says), key numbers, what
 * changed and a trend. Top values are read only for cards on screen.
 */

import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { columnDetail, num, str, topValues, type Attrs, type ColumnDetail, type TopValues } from '../../../api/tables/profile';
import type { Cell } from '../../../utils/tables/clipboard';
import { CompletenessBar, PrivacyBadge } from '../catalogBits';
import { formatStat } from '../format';
import { Bars, MiniBox, Sparkline } from '../profileCharts';
import type { ProfileCtx } from './context';
import { ClassChip, ColumnGov, Delta, ImportantBadge, MoreMarker, Section, Since, StatusBadge, Was, useSteps } from './bits';
import {
  applies, boxStats, colOf, columnChanges, columnId, dateKind, hasIssues, importantColumns, inUseClass, namesOf, privacyGroup, shortDate, shownPrivacy,
  typeText, valueText, versionName, type ColumnStatus,
} from './model';

export type ColumnFilter = 'all' | 'changed' | 'issues' | 'private' | 'gov';
export type ColumnSort = 'position' | 'name' | 'complete' | 'missing' | 'distinct' | 'change';

export interface ListState {
  find: string;
  filter: ColumnFilter;
  sort: ColumnSort;
  view: 'cards' | 'table';
}

const SORTS: Array<[ColumnSort, string]> = [
  ['position', 'Table order'],
  ['name', 'Name'],
  ['complete', 'Least complete first'],
  ['missing', 'Most missing first'],
  ['distinct', 'Most distinct values first'],
  ['change', 'Biggest change first'],
];

const FILTERS: Array<[ColumnFilter, string]> = [
  ['all', 'All columns'],
  ['changed', 'Changed'],
  ['issues', 'Has issues (missing, outliers, mismatched, blanks)'],
  ['private', 'Private'],
  ['gov', 'Has terms or notes'],
];

/** The latest analysis's columns in table order, then (when comparing) the columns removed since. */
export function allNames(ctx: ProfileCtx): string[] {
  const names = namesOf(ctx.latest);
  if (ctx.before) for (const n of namesOf(ctx.before)) if (!ctx.latest.columns.has(n.toUpperCase())) names.push(n);
  return names;
}

export function columnStatus(ctx: ProfileCtx, name: string): ColumnStatus {
  if (!ctx.before) return 'none';
  const a = colOf(ctx.latest, name);
  const b = colOf(ctx.before, name);
  if (a && !b) return 'new';
  if (!a && b) return 'gone';
  return columnChanges(a, b).length ? 'changed' : 'same';
}

const changeScore = (ctx: ProfileCtx, n: string) => {
  const s = columnStatus(ctx, n);
  return s === 'new' || s === 'gone' ? 1e9 : columnChanges(colOf(ctx.latest, n), colOf(ctx.before, n)).reduce((m, e) => m + Math.min(1, e.rel), 0);
};

/** The columns the find box, filter and sort leave, in their order. */
export function visibleNames(ctx: ProfileCtx, s: ListState): string[] {
  const q = s.find.trim().toUpperCase();
  const pos = (n: string) => num(colOf(ctx.latest, n)?.ordinalPosition) ?? 1e6;
  const v = (n: string, k: string) => num(colOf(ctx.latest, n)?.[k]);
  const list = allNames(ctx).filter((n) => {
    const a = colOf(ctx.latest, n) ?? colOf(ctx.before, n);
    if (q) {
      const cls = inUseClass(ctx.cat, n, a, ctx.choices);
      const hay = [n, ctx.cat.columnLabel(n) ?? '', cls?.label ?? '', cls?.id ?? '', str(a?.semanticTypeId)].join('\n').toUpperCase();
      if (!hay.includes(q)) return false;
    }
    if (s.filter === 'changed') return ['changed', 'new', 'gone'].includes(columnStatus(ctx, n));
    if (s.filter === 'issues') return hasIssues(a);
    if (s.filter === 'private') return ['private', 'sensitive'].includes(privacyGroup(shownPrivacy(ctx.cat, n, a)));
    if (s.filter === 'gov') {
      const c = ctx.cat.columns.get(n.toUpperCase());
      return !!c && c.terms.length + c.notes.length > 0;
    }
    return true;
  });
  const by: Record<ColumnSort, (x: string, y: string) => number> = {
    position: (x, y) => pos(x) - pos(y),
    name: (x, y) => x.localeCompare(y),
    complete: (x, y) => (v(x, 'completenessPercent') ?? 1e9) - (v(y, 'completenessPercent') ?? 1e9) || pos(x) - pos(y),
    missing: (x, y) => (v(y, 'missingCount') ?? 0) - (v(x, 'missingCount') ?? 0) || pos(x) - pos(y),
    distinct: (x, y) => (v(y, 'cardinalityCount') ?? 0) - (v(x, 'cardinalityCount') ?? 0) || pos(x) - pos(y),
    change: (x, y) => changeScore(ctx, y) - changeScore(ctx, x) || pos(x) - pos(y),
  };
  return [...list].sort(by[s.sort] ?? by.position);
}

// --- Top values, read when a card comes into view ---

function useVisible<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** A column's detail records (top and bottom values, patterns, keywords, languages), when `enabled`. */
export function useColumnDetail(id: string | undefined, latest: string, enabled = true): { detail: ColumnDetail | null; error: string | null } {
  const [detail, setDetail] = useState<ColumnDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id || !enabled) return;
    let active = true;
    setError(null);
    columnDetail(id, latest)
      .then((d) => active && setDetail(d))
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [id, latest, enabled]);
  return { detail, error };
}

/** A column's most frequent values (read with the other cards' columns), when `enabled`; undefined while reading, 'failed' when the read failed. */
function useTopValues(id: string | undefined, latest: string, enabled: boolean): TopValues | null | undefined | 'failed' {
  const [top, setTop] = useState<TopValues | null | undefined | 'failed'>(undefined);
  useEffect(() => {
    if (!id || !enabled) return;
    let active = true;
    topValues(id, latest)
      .then((t) => active && setTop(t))
      .catch(() => active && setTop('failed'));
    return () => {
      active = false;
    };
  }, [id, latest, enabled]);
  return top;
}

export const valueLabel = (v: string | number | null, col?: Attrs) =>
  v === null || v === '' ? <em className="tprof-missing">(missing)</em> : typeof v === 'number' ? valueText('mode', v, col) : String(v);

// --- One card ---

const keyNumbers = (a: Attrs) =>
  !str(a.dataType) || str(a.dataType) !== 'num'
    ? ['cardinalityCount', 'mostCommonValue', 'blankValueCount', 'mismatchedCount']
    : dateKind(a)
      ? ['min', 'max', 'cardinalityCount', 'missingCount']
      : ['mean', 'standardDeviation', 'nOutliers', 'cardinalityCount'];

const BETTER: Record<string, 'up' | 'down'> = { completenessPercent: 'up', missingCount: 'down', nOutliers: 'down', mismatchedCount: 'down', blankValueCount: 'down' };

/** "Completeness 96% → 86% and 6 more", for compare mode. */
function changeLine(ctx: ProfileCtx, name: string): React.ReactNode {
  const s = columnStatus(ctx, name);
  const vn = ctx.compare ? versionName(ctx.compare, ctx.current) : 'the earlier version';
  if (s === 'new') return `Not in ${vn}.`;
  if (s === 'gone') return `Removed: not in the latest analysis. Values are from ${shortDate(ctx.before!.analysedAt)}.`;
  if (s === 'same') return `Same as ${vn}.`;
  const a = colOf(ctx.latest, name);
  const ch = columnChanges(a, colOf(ctx.before, name));
  const pick = ch.find((e) => e.key === 'completenessPercent') ?? [...ch].sort((p, q) => q.rel - p.rel)[0];
  if (!pick) return null;
  return (
    <>
      <strong>{ctx.cat.metricLabel(pick.key)}</strong> {valueText(pick.key, pick.before, a) || '–'} → {valueText(pick.key, pick.after, a) || '–'}
      {ch.length > 1 && <span className="tstats__muted"> and {ch.length - 1} more</span>}
    </>
  );
}

/** Completeness as words and a filled / missing / blank bar. */
export const Meter: React.FC<{ a: Attrs; rows: number | null; prev?: Attrs; since?: React.ReactNode }> = ({ a, rows, prev, since }) => {
  const text = str(a.dataType) !== 'num';
  return (
    <div className="tprof-meter">
      <div className="tprof-meter__row">
        <span>
          <strong>{valueText('completenessPercent', a.completenessPercent) || '–'}</strong> complete{' '}
          {prev && <Was k="completenessPercent" now={a.completenessPercent} then={prev.completenessPercent} />}
          {since}
        </span>
        <span className="tstats__muted">
          {formatStat(num(a.missingCount) ?? 0)} missing{text ? ` · ${formatStat(num(a.blankValueCount) ?? 0)} blank` : ''}
        </span>
      </div>
      <CompletenessBar rows={rows} missing={num(a.missingCount)} blank={text ? num(a.blankValueCount) : null} percent={num(a.completenessPercent)} width={1000} />
    </div>
  );
};

/** Memoized: a card that stays in the list as the Find text changes is not drawn again. */
const ColumnCard = React.memo(function ColumnCard({ ctx, name }: { ctx: ProfileCtx; name: string }) {
  const { cat, latest, before, previous } = ctx;
  const [ref, seen] = useVisible<HTMLElement>();
  const now = colOf(latest, name);
  const gone = !now;
  const a = (now ?? colOf(before, name))!;
  const prev = before && now ? colOf(before, name) : undefined;
  const src = gone ? before! : latest;
  const rows = num(src.table.rowCount);
  const box = boxStats(a);
  const useBox = !!box && (str(a.bestChartType) === 'box' || !!dateKind(a)) && str(a.statisticalScale) !== 'binary';
  const topList = useTopValues(columnId(cat, name), str(latest.analysedAt), seen && !gone && !useBox);
  const status = columnStatus(ctx, name);
  const label = cat.columnLabel(name);
  const sincePrev = (k: string) =>
    !before && previous && now ? <Since k={k} now={now[k]} then={colOf(previous, name)?.[k]} col={a} since={formatStatDate(previous.analysedAt)} better={BETTER[k]} /> : null;
  const isNewSince = !before && previous && now && !colOf(previous, name);
  const trend = ctx.chrono.map((x) => num(colOf(x, name)?.completenessPercent));
  const fmt = (v: number) => valueText('min', v, a);
  const top = topList && topList !== 'failed' ? topList : undefined;

  return (
    <article ref={ref} className={`tprof-ccard${gone ? ' tprof-ccard--gone' : ''}`} aria-labelledby={`tprof-cc-${name}`}>
      <div className="tprof-ccard__head">
        <h4 className="tprof-ccard__name" id={`tprof-cc-${name}`}>
          <button type="button" className="tprof-ccard__open" onClick={() => ctx.openColumn(name)}>
            {name}
            <span className="sr-only">, open the column profile</span>
          </button>
          {label && <span className="tprof-ccard__label" title={label}>{label}</span>}
        </h4>
        <StatusBadge status={status} count={columnChanges(now, prev).length} />
        {isNewSince && <span className="tprof-badge tprof-badge--new" title={`Not in the analysis of ${formatStatDate(previous!.analysedAt)}`}><span aria-hidden="true">＋ </span>new since {formatStatDate(previous!.analysedAt)}</span>}
      </div>
      <div className="tprof-ccard__tags">
        <span className="tprof-tag">{typeText(a)}</span>
        <span className="tprof-tag">{str(a.statisticalScale) || '–'}</span>
        <ClassChip cat={cat} name={name} a={a} choices={ctx.choices} />
        <PrivacyBadge value={gone ? str(a.informationPrivacy) : shownPrivacy(cat, name, a)} showNone />
        {importantColumns(latest.table).includes(name) && <ImportantBadge />}
      </div>
      <ColumnGov col={cat.columns.get(name.toUpperCase())} />
      <Meter a={a} rows={rows} prev={prev} since={sincePrev('completenessPercent')} />
      {useBox && box ? (
        <div className="tprof-ccard__chart">
          <p className="tprof-cap"><span>Box plot</span><span>mean ◆</span></p>
          <div title={`Minimum ${fmt(box.min)} · 25th percentile ${fmt(box.q1)} · Median ${fmt(box.median)} · 75th percentile ${fmt(box.q3)} · Maximum ${fmt(box.max)}`}>
            <MiniBox s={box} />
          </div>
          <div className="tprof-boxnums"><span>Min {fmt(box.min)}</span><span>Median {fmt(box.median)}</span><span>Max {fmt(box.max)}</span></div>
        </div>
      ) : gone ? (
        <p className="tprof-note">Value lists are not kept for removed columns.</p>
      ) : (
        <div className="tprof-ccard__chart">
          <p className="tprof-cap"><span>Most frequent values</span><span>rows</span></p>
          {top ? (
            <Bars
              label={`Most frequent values of ${name}`}
              items={top.values.slice(0, 3).map((v, i) => ({ key: String(i), label: valueLabel(v.value, a), value: v.count, text: formatStat(v.count), tip: <>{valueLabel(v.value, a)}: {formatStat(v.count)} rows</> }))}
            />
          ) : (
            <p className="tprof-note">{topList === null ? 'No value list recorded.' : topList === 'failed' ? 'The value list could not be read.' : seen ? 'Reading…' : ' '}</p>
          )}
        </div>
      )}
      <dl className="tprof-nums">
        {keyNumbers(a).map((k) => (
          <div key={k}>
            <dt>{cat.metricLabel(k)}</dt>
            <dd title={valueText(k, a[k], a)}>
              {applies(a, k) ? valueText(k, a[k], a) || '–' : 'n/a'} {prev && <Was k={k} now={a[k]} then={prev[k]} col={a} />}
              {sincePrev(k)}
            </dd>
          </div>
        ))}
      </dl>
      {trend.filter((v) => v !== null).length > 1 && (
        <p className="tprof-ccard__trend">
          <span>Completeness, {trend.filter((v) => v !== null).length} analyses</span>
          <Sparkline values={trend} label={`Completeness of ${name} over the analyses: ${trend.map((v) => (v === null ? '–' : `${formatStat(v)}%`)).join(', ')}`} />
        </p>
      )}
      {before && (
        <p className="tprof-ccard__chg">
          <span className="sr-only">Change: </span>
          {changeLine(ctx, name)}
        </p>
      )}
    </article>
  );
});

const formatStatDate = (iso: string) => shortDate(iso);

// --- The table view ---

const ColumnTable: React.FC<{ ctx: ProfileCtx; names: string[]; sortLabel: string }> = ({ ctx, names, sortLabel }) => {
  const { cat, latest, before } = ctx;
  const [shown, more] = useSteps(names.length, names);
  const imp = importantColumns(latest.table);
  const cell = (k: string, a: Attrs, prev: Attrs | undefined, name: string) => {
    if (!applies(a, k)) return <span className="tstats__muted">n/a</span>;
    return (
      <>
        {valueText(k, a[k], a) || '–'}
        {prev ? (
          <>
            <br />
            <Delta k={k} now={a[k]} then={prev[k]} col={a} better={BETTER[k]} />
          </>
        ) : (
          !before && ctx.previous && colOf(latest, name) && <Since k={k} now={a[k]} then={colOf(ctx.previous, name)?.[k]} col={a} since={shortDate(ctx.previous.analysedAt)} better={BETTER[k]} />
        )}
      </>
    );
  };
  return (
    <>
      <div className="tprof-scroll">
        <table className="tprof-table">
          <caption className="sr-only">
            Columns, {before && ctx.compare ? `with the change since ${versionName(ctx.compare, ctx.current)}` : 'latest analysis'}. Sorted by {sortLabel}.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="tprof-num">#</th>
              <th scope="col">Column</th>
              <th scope="col">Label</th>
              <th scope="col">Type</th>
              <th scope="col">Classification</th>
              <th scope="col">Privacy</th>
              <th scope="col">{cat.metricLabel('completenessPercent')}</th>
              <th scope="col" className="tprof-num">Missing</th>
              <th scope="col" className="tprof-num">Distinct</th>
              <th scope="col" className="tprof-num">Outliers</th>
              <th scope="col" className="tprof-num">Mismatched</th>
              <th scope="col">Terms and notes</th>
              {ctx.chrono.length > 1 && <th scope="col">Trend</th>}
              {before && <th scope="col">Change</th>}
            </tr>
          </thead>
          <tbody>
            {names.slice(0, shown).map((n) => {
              const now = colOf(latest, n);
              const a = (now ?? colOf(before, n))!;
              const prev = before && now ? colOf(before, n) : undefined;
              const rows = num((now ? latest : before!).table.rowCount);
              return (
                <tr key={n} className={now ? undefined : 'tprof-row--gone'}>
                  <td className="tprof-num">{now ? num(a.ordinalPosition) ?? '' : '–'}</td>
                  <th scope="row">
                    <button type="button" className="tables-link tprof-colbtn" onClick={() => ctx.openColumn(n)}>{n}</button>
                    {imp.includes(n) && <> <ImportantBadge /></>}
                  </th>
                  <td>{cat.columnLabel(n) ?? ''}</td>
                  <td>{typeText(a)}<br /><span className="tstats__muted">{str(a.statisticalScale)}</span></td>
                  <td><ClassChip cat={cat} name={n} a={a} choices={ctx.choices} /></td>
                  <td><PrivacyBadge value={now ? shownPrivacy(cat, n, a) : str(a.informationPrivacy)} showNone /></td>
                  <td className="tprof-nowrap">
                    <CompletenessBar rows={rows} missing={num(a.missingCount)} blank={str(a.dataType) === 'num' ? null : num(a.blankValueCount)} percent={num(a.completenessPercent)} />
                    {prev ? <><br /><Delta k="completenessPercent" now={a.completenessPercent} then={prev.completenessPercent} better="up" /></> : !before && ctx.previous && now && (
                      <Since k="completenessPercent" now={a.completenessPercent} then={colOf(ctx.previous, n)?.completenessPercent} since={shortDate(ctx.previous.analysedAt)} better="up" />
                    )}
                  </td>
                  <td className="tprof-num">{cell('missingCount', a, prev, n)}</td>
                  <td className="tprof-num">{cell('cardinalityCount', a, prev, n)}</td>
                  <td className="tprof-num">{cell('nOutliers', a, prev, n)}</td>
                  <td className="tprof-num">{cell('mismatchedCount', a, prev, n)}</td>
                  <td><ColumnGov col={cat.columns.get(n.toUpperCase())} />{!cat.columns.get(n.toUpperCase())?.terms.length && !cat.columns.get(n.toUpperCase())?.notes.length && <span className="tstats__muted">–</span>}</td>
                  {ctx.chrono.length > 1 && (
                    <td>
                      <Sparkline values={ctx.chrono.map((x) => num(colOf(x, n)?.completenessPercent))} label={`Completeness of ${n} over ${ctx.chrono.length} analyses`} />
                    </td>
                  )}
                  {before && <td><StatusBadge status={columnStatus(ctx, n)} count={columnChanges(now, prev).length} /></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        <MoreMarker ref={more} shown={shown} total={names.length} what="columns" />
      </div>
      <p className="tprof-note">n/a = not measured for this column type.{before && ctx.compare ? ` Arrows show the change since ${versionName(ctx.compare, ctx.current)}.` : ''}</p>
    </>
  );
};

/** The cards, drawn in steps as the list is scrolled. */
const ColumnCards: React.FC<{ ctx: ProfileCtx; names: string[] }> = ({ ctx, names }) => {
  const [shown, more] = useSteps(names.length, names);
  return (
    <>
      <div className="tprof-cards">
        {names.slice(0, shown).map((n) => <ColumnCard key={n} ctx={ctx} name={n} />)}
      </div>
      <MoreMarker ref={more} shown={shown} total={names.length} what="columns" />
    </>
  );
};

// --- The section ---

export const ColumnsSection: React.FC<{ ctx: ProfileCtx; state: ListState; onState: (s: ListState) => void }> = ({ ctx, state, onState }) => {
  const id = useId();
  const comparing = !!ctx.before;
  const s: ListState = {
    ...state,
    filter: !comparing && state.filter === 'changed' ? 'all' : state.filter,
    sort: !comparing && state.sort === 'change' ? 'position' : state.sort,
  };
  // The list follows the Find text a moment later, so typing stays quick on wide tables.
  const find = useDeferredValue(s.find);
  const names = useMemo(
    () => visibleNames(ctx, { ...s, find }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx, find, s.filter, s.sort],
  );
  const total = useMemo(() => allNames(ctx).length, [ctx]);
  const set = (p: Partial<ListState>) => onState({ ...s, ...p });
  const sortLabel = SORTS.find((x) => x[0] === s.sort)?.[1] ?? 'Table order';

  const copy = (): { header: string[]; rows: Cell[][] } => ({
    header: ['#', 'Column', 'Label', 'Type', 'Scale', 'Classification', 'Privacy', 'Completeness %', 'Missing', 'Blanks', 'Distinct', 'Outliers', 'Mismatched', 'Terms', 'Notes', ...(comparing ? ['Change'] : [])],
    rows: names.map((n) => {
      const a = colOf(ctx.latest, n) ?? colOf(ctx.before, n) ?? {};
      const c = ctx.cat.columns.get(n.toUpperCase());
      return [
        num(a.ordinalPosition), n, ctx.cat.columnLabel(n) ?? '', typeText(a), str(a.statisticalScale), inUseClass(ctx.cat, n, a, ctx.choices)?.label ?? str(a.semanticTypeId),
        shownPrivacy(ctx.cat, n, a), num(a.completenessPercent), num(a.missingCount), num(a.blankValueCount), num(a.cardinalityCount), num(a.nOutliers),
        num(a.mismatchedCount), (c?.terms ?? []).map((t) => t.name).join('; '), c?.notes.length ?? 0, ...(comparing ? [columnStatus(ctx, n)] : []),
      ];
    }),
  });

  return (
    <Section
      id="tprof-columns"
      title="Columns"
      description={`${comparing && ctx.compare ? `Each column now, with what changed since ${versionName(ctx.compare, ctx.current)}.` : 'Each column in the latest analysis.'} Open a column for its full profile; step through the columns with Previous and Next.`}
      copy={copy}
      tools={
        <div className="tprof-seg" role="group" aria-label="Show the columns as">
          <button type="button" aria-pressed={s.view === 'cards'} onClick={() => set({ view: 'cards' })}><span aria-hidden="true">▦ </span>Cards</button>
          <button type="button" aria-pressed={s.view === 'table'} onClick={() => set({ view: 'table' })}><span aria-hidden="true">☰ </span>Table</button>
        </div>
      }
    >
      <div className="tprof-ctl">
        <label className="tprof-field" htmlFor={`${id}-q`}>
          <span>Find</span>
          <input id={`${id}-q`} type="search" className="sas-input" placeholder="Column, label or classification" value={s.find} aria-controls={`${id}-list`} onChange={(e) => set({ find: e.target.value })} />
        </label>
        <label className="tprof-field" htmlFor={`${id}-f`}>
          <span>Show</span>
          <select id={`${id}-f`} className="sas-input" value={s.filter} aria-controls={`${id}-list`} onChange={(e) => set({ filter: e.target.value as ColumnFilter })}>
            {FILTERS.map(([v, l]) => (
              <option key={v} value={v} disabled={v === 'changed' && !comparing}>{l}{v === 'changed' && !comparing ? ' (compare first)' : ''}</option>
            ))}
          </select>
        </label>
        <label className="tprof-field" htmlFor={`${id}-s`}>
          <span>Sort</span>
          <select id={`${id}-s`} className="sas-input" value={s.sort} aria-controls={`${id}-list`} onChange={(e) => set({ sort: e.target.value as ColumnSort })}>
            {SORTS.filter(([v]) => v !== 'change' || comparing).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <span className="tview__spacer" />
        <span className="tprof-note" role="status" aria-live="polite">Showing {names.length} of {total} columns</span>
      </div>
      <div id={`${id}-list`}>
        {names.length === 0 ? (
          <p className="tprof-note">
            No columns match.{' '}
            <button type="button" className="tables-link" onClick={() => set({ find: '', filter: 'all' })}>Clear find and filter</button>
          </p>
        ) : s.view === 'cards' ? (
          <ColumnCards ctx={ctx} names={names} />
        ) : (
          <ColumnTable ctx={ctx} names={names} sortLabel={sortLabel} />
        )}
      </div>
    </Section>
  );
};
