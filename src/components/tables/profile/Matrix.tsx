// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Column quality: every column against the key quality metrics in one
 * shaded table. "Values" shades within each metric (white = 0; completeness
 * by what is missing); "Change" (when comparing) shades by the size of the
 * change, and an unchanged cell stays white. Every cell prints its number,
 * so the shade only helps the eye.
 *
 * Also "Every column, every analysis": one metric for every column across
 * all the analyses on record, each row shaded against its own history.
 */

import React, { useId, useState } from 'react';
import { COLUMN_METRICS, num, str } from '../../../api/tables/profile';
import { formatWhen } from '../format';
import type { ProfileCtx } from './context';
import { Help, ImportantBadge, MoreMarker, Section, SourceBadge, useSteps } from './bits';
import { allNames } from './Columns';
import { applies, colOf, deltaText, importantColumns, isPercentKey, namesOf, shortDate, typeText, valueText, versionName } from './model';

const MATRIX = ['completenessPercent', 'missingCount', 'cardinalityCount', 'uniquenessPercent', 'nOutliers', 'mismatchedCount', 'blankValueCount', 'skewness'];

/** What the shade stands for in the values view: the gap to 100% for completeness, the size of skewness, else the value. */
const shadeOf = (k: string, v: number | null) => (v === null ? null : k === 'completenessPercent' ? 100 - v : k === 'skewness' ? Math.abs(v) : v);
const step = (t: number) => Math.max(1, Math.min(4, 1 + Math.floor(t * 3.999)));

const ColumnHead: React.FC<{ ctx: ProfileCtx; name: string; tag?: React.ReactNode }> = ({ ctx, name, tag }) => {
  const label = ctx.cat.columnLabel(name);
  return (
    <>
      <button type="button" className="tables-link tprof-colbtn" onClick={() => ctx.openColumn(name)} title={label ? `${name}\nLabel: ${label}` : undefined}>
        {name}
      </button>
      {importantColumns(ctx.latest.table).includes(name) && <> <ImportantBadge /></>}
      {tag}
      {label && <span className="tprof-rowlabel">{label}</span>}
    </>
  );
};

export const QualityMatrix: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const { latest, before, cat } = ctx;
  const [mode, setMode] = useState<'values' | 'change'>('change');
  const change = mode === 'change' && !!before;
  const names = allNames(ctx);
  const [shown, more] = useSteps(names.length, ctx);
  const hi: Record<string, number> = {};
  for (const k of MATRIX) {
    const vals = names.map((n) => colOf(latest, n)).filter((a) => a && applies(a, k)).map((a) => shadeOf(k, num(a![k]))).filter((v): v is number => v !== null);
    hi[k] = vals.length ? Math.max(...vals) : 0;
  }
  const vn = ctx.compare ? versionName(ctx.compare, ctx.current) : '';

  const copy = () => ({
    header: ['Column', 'Type', 'Scale', ...MATRIX.map((k) => cat.metricLabel(k)), ...(before ? MATRIX.map((k) => `${cat.metricLabel(k)} (${vn})`) : [])],
    rows: names.map((n) => {
      const a = colOf(latest, n);
      const b = colOf(before, n);
      const x = a ?? b ?? {};
      return [n, typeText(x), str(x.statisticalScale), ...MATRIX.map((k) => num(a?.[k])), ...(before ? MATRIX.map((k) => num(b?.[k])) : [])];
    }),
  });

  return (
    <Section
      id="tprof-matrix"
      title="Column quality"
      description={
        <>
          Every column against the key quality metrics.{' '}
          {change
            ? `Cells show the change since ${vn}. White = no change; darker = a bigger change relative to the earlier value.`
            : 'Darker = more within that metric; for completeness, more missing.'}{' '}
          Numbers are printed in every cell.
        </>
      }
      copy={copy}
      tools={
        before && (
          <div className="tprof-seg" role="group" aria-label="Cells show">
            <button type="button" aria-pressed={!change} onClick={() => setMode('values')}>Values now</button>
            <button type="button" aria-pressed={change} onClick={() => setMode('change')}>Change</button>
          </div>
        )
      }
    >
      <div className="tprof-scroll">
        <table className="tprof-matrix">
          <caption className="sr-only">Column quality, {change ? `change since ${vn}` : 'values in the latest analysis'}</caption>
          <thead>
            <tr>
              <th scope="col" className="tprof-left">Column</th>
              <th scope="col" className="tprof-left">Type</th>
              {MATRIX.map((k) => (
                <th key={k} scope="col">
                  <span className="tprof-th">{cat.metricLabel(k)}<Help text={cat.metricHelp(k)} name={cat.metricLabel(k)} /></span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.slice(0, shown).map((n) => {
              const a = colOf(latest, n);
              const b = colOf(before, n);
              const x = (a ?? b)!;
              const isNew = !!before && !!a && !b;
              const gone = !a;
              return (
                <tr key={n}>
                  <th scope="row">
                    <ColumnHead
                      ctx={ctx}
                      name={n}
                      tag={isNew ? <> <span className="tprof-badge tprof-badge--new">New</span></> : gone ? <> <span className="tprof-badge tprof-badge--gone">Removed</span></> : null}
                    />
                  </th>
                  <td className="tprof-typecell">{typeText(x)}<br />{str(x.statisticalScale)}</td>
                  {MATRIX.map((k) => {
                    if (!applies(x, k)) return <td key={k} className="tprof-cell tprof-cell--na">n/a<span className="sr-only"> not measured for this column type</span></td>;
                    const v = num(a?.[k]);
                    const w = num(b?.[k]);
                    if (v === null && w === null) return <td key={k} className="tprof-cell tprof-cell--na">–<span className="sr-only"> not reported</span></td>;
                    const tip = `${n} · ${cat.metricLabel(k)}\nNow: ${valueText(k, v, x) || '–'}${before ? `\n${vn}: ${valueText(k, w, x) || '–'}` : ''}`;
                    if (change) {
                      if (isNew || gone) {
                        return <td key={k} className="tprof-cell tprof-r0" title={tip}>{valueText(k, gone ? w : v, x)}<small>{isNew ? 'new' : 'removed'}</small></td>;
                      }
                      const d = v !== null && w !== null ? v - w : null;
                      if (d === null || Math.abs(d) < 1e-9) return <td key={k} className="tprof-cell tprof-r0" title={tip}>{valueText(k, v, x)}<small>no change</small></td>;
                      const rel = Math.abs(d) / (Math.abs(w!) || 1);
                      const r = rel < 0.02 ? 1 : rel < 0.1 ? 2 : rel < 0.25 ? 3 : 4;
                      return (
                        <td key={k} className={`tprof-cell tprof-r${r}`} title={`${tip} (${Math.round(rel * 1000) / 10}% of the earlier value)`}>
                          <span aria-hidden="true">{d > 0 ? '▲ ' : '▼ '}</span>
                          <span className="sr-only">{d > 0 ? 'up ' : 'down '}</span>
                          {deltaText(k, d, x)}
                          <small>now {valueText(k, v, x)}</small>
                        </td>
                      );
                    }
                    const m = shadeOf(k, v ?? w);
                    const r = m !== null && m > 1e-9 && hi[k] > 0 ? step(m / hi[k]) : 0;
                    const p = ctx.previous && !before && a ? num(colOf(ctx.previous, n)?.[k]) : null;
                    return (
                      <td key={k} className={`tprof-cell tprof-r${r}`} title={tip}>
                        {valueText(k, v ?? w, x)}
                        {p !== null && v !== null && Math.abs(p - v) > 1e-9 && (
                          <small>
                            <span aria-hidden="true">{v > p ? '▲' : '▼'}</span>
                            <span className="sr-only">{v > p ? 'up' : 'down'}</span> {deltaText(k, v - p, x)}
                          </small>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        <MoreMarker ref={more} shown={shown} total={names.length} what="columns" />
      </div>
      <div className="tprof-legend">
        {change ? (
          <>
            <span>Change relative to the earlier value:</span>
            {[['0', 'no change (white)'], ['1', 'under 2%'], ['2', '2–10%'], ['3', '10–25%'], ['4', '25% or more']].map(([r, l]) => (
              <span key={r} className="tprof-legend__item"><span className={`tprof-sw tprof-r${r}`} aria-hidden="true" />{l}</span>
            ))}
          </>
        ) : (
          <>
            <span>Shade within each metric: white = 0</span>
            <span className="tprof-legend__item" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((r) => <span key={r} className={`tprof-sw tprof-r${r}`} />)}
            </span>
            <span>highest. Completeness is shaded by what is missing (100% = white); skewness by its size.</span>
          </>
        )}
        <span className="tprof-legend__item"><ImportantBadge /> = in the catalog&rsquo;s &ldquo;{cat.metricLabel('mostImportantFields')}&rdquo;</span>
        <span>n/a = not measured for this column type</span>
      </div>
    </Section>
  );
};

/** One metric of every column across all analyses; each row shaded against its own lowest and highest. */
export const EveryAnalysis: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const id = useId();
  const { chrono, cat, latest, before } = ctx;
  const [k, setK] = useState('completenessPercent');
  const names = namesOf(latest);
  for (const an of chrono) for (const n of namesOf(an)) if (!names.includes(n)) names.push(n);
  const [shown, more] = useSteps(names.length, ctx);

  const copy = () => ({
    header: ['Column', ...chrono.map((an) => an.analysedAt)],
    rows: names.map((n) => [n, ...chrono.map((an) => num(colOf(an, n)?.[k]))]),
  });

  return (
    <Section
      id="tprof-every"
      title="Every column, every analysis"
      description={`One metric for every column across all ${chrono.length} analyses. Shading compares each column with its own history (light = its lowest, dark = its highest); moves under 10% (or 10 points) stay close in shade.`}
      copy={copy}
      tools={
        <label className="tprof-field tprof-field--inline" htmlFor={`${id}-m`}>
          <span>Metric</span>
          <select id={`${id}-m`} className="sas-input" value={k} onChange={(e) => setK(e.target.value)}>
            {COLUMN_METRICS.map((m) => <option key={m.key} value={m.key}>{cat.metricLabel(m.key)}</option>)}
          </select>
          <Help text={cat.metricHelp(k)} name={cat.metricLabel(k)} />
        </label>
      }
    >
      <div className="tprof-scroll">
        <table className="tprof-table tprof-heat">
          <caption className="sr-only">{cat.metricLabel(k)} per column and analysis</caption>
          <thead>
            <tr>
              <th scope="col">Column</th>
              {chrono.map((an) => (
                <th key={an.analysedAt} scope="col" className={`tprof-num${an === latest ? ' tprof-heat--cur' : an === before ? ' tprof-heat--cmp' : ''}`}>
                  {shortDate(an.analysedAt)}
                  <span className="tprof-heat__time"> {new Date(an.analysedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>
                  <br />
                  <SourceBadge source={an.source} />
                  {an === latest && <span className="tprof-badge tprof-badge--cat">current</span>}
                  {an === before && <span className="tprof-badge tprof-badge--chg">compared</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.slice(0, shown).map((n) => {
              const x = colOf(latest, n) ?? colOf(before, n);
              const vals = chrono.map((an) => num(colOf(an, n)?.[k]));
              const nums = vals.filter((v): v is number => v !== null);
              const lo = Math.min(...nums);
              const hi = Math.max(...nums);
              const span = Math.max(hi - lo, isPercentKey(k) ? 10 : 0.1 * Math.max(Math.abs(hi), Math.abs(lo)));
              const base = lo - (span - (hi - lo)) / 2;
              return (
                <tr key={n}>
                  <th scope="row"><ColumnHead ctx={ctx} name={n} /></th>
                  {vals.map((v, i) => {
                    if (v === null) return <td key={i} className="tprof-num tstats__muted">{colOf(chrono[i], n) ? '–' : 'not in table'}</td>;
                    const t = hi === lo || !span ? 0 : (v - base) / span;
                    const r = Math.max(0, Math.min(4, Math.floor(t * 4.999)));
                    return (
                      <td key={i} className={`tprof-num tprof-h${r}`} title={`${n} · ${formatWhen(chrono[i].analysedAt)}\n${cat.metricLabel(k)}: ${valueText(k, v, x)}`}>
                        {valueText(k, v, x)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        <MoreMarker ref={more} shown={shown} total={names.length} what="columns" />
      </div>
      <div className="tprof-legend">
        <span>Lowest</span>
        <span className="tprof-legend__item" aria-hidden="true">{[0, 1, 2, 3, 4].map((r) => <span key={r} className={`tprof-sw tprof-h${r}`} />)}</span>
        <span>Highest (per column). The shade only helps the eye; every value is printed.</span>
      </div>
    </Section>
  );
};
