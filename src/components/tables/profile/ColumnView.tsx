// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * One column's full profile, as the catalog wrote it: a summary with every
 * key metric labelled from the catalog definitions, its classification
 * suggestions and the one in use (with a way to change it), privacy, a box
 * plot, the most and least frequent values, character patterns, language,
 * sentiment and keywords for text, related columns, its terms and notes,
 * its history across analyses (small multiples with the range of earlier
 * analyses as a band) and the list of all its metrics. Previous and Next
 * (or the arrow keys) step through the columns the list shows.
 */

import React, { useEffect, useId, useState } from 'react';
import { Button, Modal } from '../../common';
import { COLUMN_METRICS, NOT_METRICS, num, str, type Attrs } from '../../../api/tables/profile';
import { GovernanceLink, PrivacyBadge, SampleNote } from '../catalogBits';
import { formatStat, formatWhen } from '../format';
import { Bars, BoxPlots, LineChart, LineLegend, type BoxRow } from '../profileCharts';
import type { ProfileCtx } from './context';
import { ClassChip, ColumnGov, Delta, Help, ImportantBadge, NoteLine, Section, Since, SourceBadge, StatusBadge, TermLine, Was } from './bits';
import { columnStatus, Meter, useColumnDetail, valueLabel } from './Columns';
import { languageName, scoreText, useCorrelations } from './Coverage';
import {
  applies, axisLabels, boxStats, colOf, columnChanges, columnId, dateKind, importantColumns, inUseClass, isNumeric, same, shortDate, shownPrivacy, typeText,
  valueText, versionName,
} from './model';

const SUMMARY = ['missingCount', 'blankValueCount', 'mismatchedCount', 'cardinalityCount', 'uniquenessPercent', 'nOutliers', 'mostCommonValue', 'charsMinCount', 'charsMaxCount'];
const DIST = ['min', 'quantiles25', 'median', 'quantiles75', 'max', 'mean', 'standardDeviation', 'skewness', 'kurtosis'];
const HISTORY = [...COLUMN_METRICS.map((m) => m.key), 'skewness', 'kurtosis', 'quantiles25', 'quantiles75', 'charsMinCount', 'charsMaxCount', 'pctRowsPositiveSentiment', 'pctRowsNegativeSentiment'];
const BETTER: Record<string, 'up' | 'down'> = { completenessPercent: 'up', missingCount: 'down', nOutliers: 'down', mismatchedCount: 'down', blankValueCount: 'down' };

const pctOf = (n: number, rows: number | null) => (rows ? `${formatStat(Math.round((n / rows) * 1000) / 10)}%` : '');

const ValuePanel: React.FC<{
  ctx: ProfileCtx;
  name: string;
  title: string;
  kind: 'top' | 'bottom' | 'patterns';
  detail: ReturnType<typeof useColumnDetail>;
  a: Attrs;
  gone: boolean;
}> = ({ ctx, name, title, kind, detail, a, gone }) => {
  const id = useId();
  const rows = num(ctx.latest.table.rowCount);
  const recs = kind === 'patterns' ? detail.detail?.patterns : kind === 'top' ? detail.detail?.top : detail.detail?.bottom;
  const rec = recs?.[0];
  const values = rec
    ? kind === 'patterns'
      ? (rec.values as Array<{ pattern: string; count: number }>).map((v) => ({ label: <code>{v.pattern || '(blank)'}</code>, text: v.pattern || '(blank)', count: v.count }))
      : (rec.values as Array<{ value: string | number | null; count: number }>).map((v) => ({ label: valueLabel(v.value, a), text: v.value === null ? '(missing)' : String(valueText('mode', v.value, a) || v.value), count: v.count }))
    : [];
  const copy = () => ({ header: [kind === 'patterns' ? 'Pattern' : 'Value', 'Rows', 'Percent'], rows: values.map((v) => [v.text, v.count, rows ? (v.count / rows) * 100 : null]) });
  return (
    <Section id={`${id}-h`} level={4} title={title} copy={values.length ? copy : undefined}>
      {gone ? (
        <p className="tprof-note">Not kept for removed columns.</p>
      ) : detail.error ? (
        <p className="tgov__error">{detail.error}</p>
      ) : !detail.detail ? (
        <p className="tstats__muted">Reading…</p>
      ) : !rec || values.length === 0 ? (
        <p className="tprof-note">None recorded.</p>
      ) : (
        <>
          <Bars
            label={`${title} of ${name}`}
            items={values.slice(0, 12).map((v, i) => ({
              key: String(i), label: v.label, value: v.count,
              text: <>{formatStat(v.count)} <span className="tstats__muted">{pctOf(v.count, rows)}</span></>,
              tip: `${v.text}: ${formatStat(v.count)} rows`,
            }))}
          />
          <p className="tprof-note">
            From the analysis of {shortDate(rec.at)}.{values.length > 12 ? ` ${values.length - 12} more not shown (Copy has them all).` : ''}
            {kind === 'patterns' ? ' A = upper-case letter, a = lower-case letter, 9 = digit; other characters stand for themselves.' : ''}
            {ctx.before ? ' Value lists are read from the newest record the catalog kept, so they are not compared.' : ''}
          </p>
          {kind === 'patterns' && <p className="tprof-note"><SampleNote what="Patterns" /></p>}
        </>
      )}
    </Section>
  );
};

export const ColumnView: React.FC<{
  ctx: ProfileCtx;
  name: string;
  /** The columns to step through, in order. */
  list: string[];
  onStep: (name: string) => void;
  onClose: () => void;
  onChangeClassification: (name: string) => void;
}> = ({ ctx, name, list, onStep, onClose, onChangeClassification }) => {
  const id = useId();
  const { cat, latest, before, previous, chrono, marks } = ctx;
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  const now = colOf(latest, name);
  const gone = !now;
  const a = (now ?? colOf(before, name)) as Attrs;
  const y = before && now ? colOf(before, name) : undefined;
  const rows = num((gone ? before! : latest).table.rowCount);
  const cid = columnId(cat, name);
  const detail = useColumnDetail(cid, latest.analysedAt, !gone);
  const corr = useCorrelations(ctx);
  const idx = list.indexOf(name);
  const prevName = idx > 0 ? list[idx - 1] : null;
  const nextName = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const label = cat.columnLabel(name);
  const nameLabel = (n: string) => (cat.columnLabel(n) ? `${n} (${cat.columnLabel(n)})` : n);
  const help = (k: string) => <Help text={cat.metricHelp(k)} name={cat.metricLabel(k)} />;
  const since = previous ? shortDate(previous.analysedAt) : undefined;
  const pa = previous && !before && now ? colOf(previous, name) : undefined;
  const shown = inUseClass(cat, name, a, ctx.choices);
  const isShown = (l: { id: string }) => !!shown && l.id === shown.id;
  const links = [...cat.classificationLinks(name)].sort((p, q) => Number(isShown(q)) - Number(isShown(p)) || (q.score ?? -1) - (p.score ?? -1));
  const col = cat.columns.get(name.toUpperCase());

  useEffect(() => {
    setSaid(`${name}, column ${idx + 1} of ${list.length}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const step = (n: string | null) => n && onStep(n);

  // Distribution
  const sa = boxStats(a);
  const sb = boxStats(y);
  const dk = dateKind(a);
  const fmtD = (v: number) => valueText('min', v, a);
  const boxRows: BoxRow[] = [];
  if (sb && before) boxRows.push({ key: 'b', tag: 'Before', name: shortDate(before.analysedAt), s: sb });
  if (sa) boxRows.push({ key: 'a', tag: gone ? 'Removed' : 'Now', name: shortDate((gone ? before! : latest).analysedAt), s: sa });

  // Related columns
  const mine = (corr ?? [])
    .filter((c) => c.a.toUpperCase() === name.toUpperCase() || c.b.toUpperCase() === name.toUpperCase())
    .map((c) => ({ other: c.a.toUpperCase() === name.toUpperCase() ? c.b : c.a, score: c.score, stat: c.stat }))
    .sort((p, q) => Math.abs(q.score) - Math.abs(p.score));

  // History
  const hist = chrono.filter((an) => colOf(an, name));
  const keys = HISTORY.filter((k) => applies(a, k) && hist.some((an) => num(colOf(an, name)?.[k]) !== null));
  const varying = keys.filter((k) => hist.some((an) => !same(colOf(an, name)?.[k], colOf(hist[0], name)?.[k])));
  const constant = keys.filter((k) => !varying.includes(k));

  // All metrics
  const allKeys = [...new Set([...Object.keys(a), ...Object.keys(y ?? {})])]
    .filter((k) => !NOT_METRICS.has(k) && typeof (a[k] ?? y?.[k]) !== 'object')
    .sort((p, q) => cat.metricLabel(p).localeCompare(cat.metricLabel(q)));
  const shownKeys = onlyChanged && y ? allKeys.filter((k) => !same(a[k], y[k])) : allKeys;
  const changes = columnChanges(now, y);

  const text = detail.detail && (detail.detail.keywords.length > 0 || detail.detail.languages.length > 0);
  const sentiment = num(a.pctRowsPositiveSentiment) !== null;

  return (
    <Modal
      size="wide"
      className="tprof-colview"
      onClose={onClose}
      title={
        <>
          {name}
          {label && <span className="tprof-colview__label"> {label}</span>}
        </>
      }
    >
      <div
        className="tprof-colview__wrap"
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
          const t = e.target as HTMLElement;
          if (t.closest('input, select, textarea, svg, [role="img"]')) return;
          if (e.key === 'ArrowLeft' && prevName) {
            e.preventDefault();
            step(prevName);
          } else if (e.key === 'ArrowRight' && nextName) {
            e.preventDefault();
            step(nextName);
          }
        }}
      >
        <div className="tprof-colview__bar">
          <div className="tprof-ccard__tags">
            <span className="tprof-tag">{typeText(a)}</span>
            <span className="tprof-tag">{str(a.statisticalScale) || '–'}</span>
            <ClassChip cat={cat} name={name} a={a} choices={ctx.choices} />
            <PrivacyBadge value={gone ? str(a.informationPrivacy) : shownPrivacy(cat, name, a)} showNone />
            {importantColumns(latest.table).includes(name) && <ImportantBadge />}
            <StatusBadge status={columnStatus(ctx, name)} count={changes.length} />
            <ColumnGov col={col} />
          </div>
          <div className="tprof-colview__nav">
            <Button size="small" variant="secondary" disabled={!prevName} title={prevName ? `Previous: ${nameLabel(prevName)}` : undefined} onClick={() => step(prevName)}>
              <span aria-hidden="true">‹ </span>
              <span className="tprof-stepname">Previous{prevName ? `: ${nameLabel(prevName)}` : ''}</span>
            </Button>
            <label className="tprof-field tprof-field--inline" htmlFor={`${id}-sel`}>
              <span>Column</span>
              <select id={`${id}-sel`} className="sas-input" value={name} onChange={(e) => step(e.target.value)}>
                {(idx >= 0 ? list : [name, ...list]).map((n) => <option key={n} value={n}>{nameLabel(n)}</option>)}
              </select>
            </label>
            <span className="tstats__muted">{idx >= 0 ? `${idx + 1} of ${list.length}` : ''}</span>
            <Button size="small" variant="secondary" disabled={!nextName} title={nextName ? `Next: ${nameLabel(nextName)}` : undefined} onClick={() => step(nextName)}>
              <span className="tprof-stepname">Next{nextName ? `: ${nameLabel(nextName)}` : ''}</span>
              <span aria-hidden="true"> ›</span>
            </Button>
          </div>
          <p className="tprof-note">
            {before && ctx.compare ? (
              <>Comparing {versionName(ctx.compare, ctx.current)} ({formatWhen(before.analysedAt)}) with the latest analysis ({formatWhen(latest.analysedAt)}).</>
            ) : (
              <>Latest analysis, {formatWhen(latest.analysedAt)} <SourceBadge source={latest.source} />.</>
            )}{' '}
            <span className="tprof-kbd">Keys: <kbd>←</kbd> <kbd>→</kbd> previous / next column, <kbd>Esc</kbd> close.</span>{' '}
            {cid && (
              <GovernanceLink instanceId={cid} title="The column link pattern is not yet confirmed: it uses the table link pattern with the column's instance id.">
                Open column in SAS Data Governance
              </GovernanceLink>
            )}
          </p>
          <span className="sr-only" role="status" aria-live="polite">{said}</span>
        </div>

        <div className="tprof-cgrid">
          <Section
            id={`${id}-sum`}
            level={4}
            title="Summary"
            copy={() => ({ header: ['Metric', 'Value', ...(y ? ['Before'] : [])], rows: ['completenessPercent', ...SUMMARY].filter((k) => a[k] !== undefined).map((k) => [cat.metricLabel(k), (a[k] as string | number) ?? null, ...(y ? [(y[k] as string | number) ?? null] : [])]) })}
          >
            <Meter a={a} rows={rows} prev={y} since={pa ? <Since k="completenessPercent" now={a.completenessPercent} then={pa.completenessPercent} since={since} better="up" /> : null} />
            <dl className="tprof-facts">
              {SUMMARY.filter((k) => a[k] !== undefined).map((k) => (
                <div key={k}>
                  <dt>{cat.metricLabel(k)}{help(k)}</dt>
                  <dd>
                    {valueText(k, a[k], a) || '–'}
                    {pa && <Since k={k} now={a[k]} then={pa[k]} col={a} since={since} better={BETTER[k]} />}
                    {y && !same(a[k], y[k]) && (
                      <>
                        <br />
                        <Was k={k} now={a[k]} then={y[k]} col={a} /> <Delta k={k} now={a[k]} then={y[k]} col={a} better={BETTER[k]} />
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            {gone && before && <p className="tprof-note">Removed: this column is not in the latest analysis. Values are from {shortDate(before.analysedAt)}.</p>}
          </Section>

          <Section
            id={`${id}-cls`}
            level={4}
            title="Classification and privacy"
            copy={() => ({
              header: ['Classification', 'Id', 'In use', 'Set by a user', 'Score', 'Privacy', 'Description'],
              rows: links.map((l) => [l.label, l.id, isShown(l) ? 'yes' : 'no', l.userAssigned ? 'yes' : 'no', l.score ?? null, l.privacy ?? '', l.description ?? '']),
            })}
          >
            <p className="tprof-small">
              In use: <ClassChip cat={cat} name={name} a={a} choices={ctx.choices} />
              {shown && <span className="tprof-mono tstats__muted"> {shown.id}</span>} · Privacy: <PrivacyBadge value={gone ? str(a.informationPrivacy) : shownPrivacy(cat, name, a)} showNone />
              {y && !same(a.informationPrivacy, y.informationPrivacy) && <span className="tprof-was"> suggestion was {valueText('informationPrivacy', y.informationPrivacy) || 'none'}</span>}
            </p>
            {links.length > 0 ? (
              <>
                <h5 className="tprof-sub__title tprof-sub__title--small">Suggestions and choice</h5>
                <ul className="tprof-clslist">
                  {links.map((l) => (
                    <li key={l.linkId} className={isShown(l) ? 'tprof-clslist--on' : undefined}>
                      <div>
                        <strong>{l.label}</strong> <span className="tprof-mono tstats__muted">{l.id}</span>
                        {isShown(l) && <> <span className="tprof-badge tprof-badge--cat">in use</span></>}
                        {l.userAssigned && <> <span className="tprof-badge tprof-badge--info"><span aria-hidden="true">✎ </span>set by a user</span></>}{' '}
                        <PrivacyBadge value={l.privacy} showNone />
                        {l.score !== undefined && <span className="tstats__muted"> score {formatStat(l.score)}</span>}
                      </div>
                      {l.description && <div className="tstats__muted">{l.description}</div>}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="tprof-note">No classification was suggested.</p>
            )}
            <p className="tprof-note"><SampleNote what="Classifications" />. The analysis assigns its best match when it is sure enough; a classification a user set wins over it.{!shown && links.length > 0 ? ' The analysis did not assign any of these suggestions.' : ''}</p>
            {!gone && cid && (
              <Button size="small" variant="secondary" onClick={() => onChangeClassification(name)}>
                <span aria-hidden="true">✎ </span>Change classification…
              </Button>
            )}
          </Section>

          {boxRows.length > 0 && str(a.statisticalScale) !== 'binary' && (
            <Section
              id={`${id}-dist`}
              level={4}
              title="Distribution"
              className="tprof-wide"
              copy={() => ({ header: ['Statistic', ...(y ? ['Before'] : []), 'Now'], rows: DIST.map((k) => [cat.metricLabel(k), ...(y ? [num(y[k])] : []), num(a[k])]) })}
            >
              <BoxPlots rows={boxRows} format={fmtD} tick={dk ? (v) => valueText('min', v, a).slice(-4) : undefined} label={`Box plot of ${name}`} />
              <p className="tprof-note">Box: 25th to 75th percentile · thick line: median · ◆ mean · whiskers: minimum and maximum.</p>
              <details className="tprof-details">
                <summary>Show distribution as a table</summary>
                <table className="tprof-table">
                  <caption className="sr-only">Distribution of {name}</caption>
                  <thead>
                    <tr><th scope="col">Statistic</th>{y && <th scope="col" className="tprof-num">Before</th>}<th scope="col" className="tprof-num">Now</th>{y && <th scope="col">Change</th>}</tr>
                  </thead>
                  <tbody>
                    {DIST.map((k) => (
                      <tr key={k}>
                        <th scope="row">{cat.metricLabel(k)}</th>
                        {y && <td className="tprof-num">{valueText(k, y[k], a) || '–'}</td>}
                        <td className="tprof-num">{valueText(k, a[k], a) || '–'}</td>
                        {y && <td><Delta k={k} now={a[k]} then={y[k]} col={a} /></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </Section>
          )}

          <ValuePanel ctx={ctx} name={name} title="Most frequent values" kind="top" detail={detail} a={a} gone={gone} />
          <ValuePanel ctx={ctx} name={name} title="Least frequent values" kind="bottom" detail={detail} a={a} gone={gone} />
          {!isNumeric(a) && <ValuePanel ctx={ctx} name={name} title="Patterns" kind="patterns" detail={detail} a={a} gone={gone} />}

          {(text || sentiment) && (
            <Section
              id={`${id}-text`}
              level={4}
              title="Text"
              className="tprof-wide"
              copy={() => ({
                header: ['Kind', 'Item', 'Count', 'Percent'],
                rows: [
                  ...(detail.detail?.languages ?? []).map((l) => ['Language', l.language, l.count, l.pct]),
                  ...(sentiment ? [['Sentiment', 'Positive', num(a.nRowsPositiveSentiment), num(a.pctRowsPositiveSentiment)], ['Sentiment', 'Negative', num(a.nRowsNegativeSentiment), num(a.pctRowsNegativeSentiment)]] : []),
                  ...(detail.detail?.keywords ?? []).map((k) => ['Keyword', k.term, k.count, k.pct]),
                ],
              })}
            >
              <div className="tprof-grid2">
                <div>
                  {detail.detail && detail.detail.languages.length > 0 && (
                    <>
                      <h5 className="tprof-sub__title tprof-sub__title--small">Languages</h5>
                      <Bars label={`Languages in ${name}`} items={detail.detail.languages.map((l) => ({ key: l.language, label: languageName(l.language), value: l.count, text: <>{formatStat(l.count)} <span className="tstats__muted">{formatStat(Math.round(l.pct * 10) / 10)}%</span></> }))} />
                    </>
                  )}
                  {sentiment && (
                    <>
                      <h5 className="tprof-sub__title tprof-sub__title--small">Sentiment{help('pctRowsPositiveSentiment')}</h5>
                      <Bars
                        label={`Sentiment of ${name}`}
                        max={100}
                        items={[
                          { key: 'p', label: 'Positive', value: num(a.pctRowsPositiveSentiment) ?? 0, text: <>{valueText('pctRowsPositiveSentiment', a.pctRowsPositiveSentiment)} <span className="tstats__muted">{formatStat(num(a.nRowsPositiveSentiment))} rows</span>{y && <> <Was k="pctRowsPositiveSentiment" now={a.pctRowsPositiveSentiment} then={y.pctRowsPositiveSentiment} /></>}</> },
                          { key: 'n', label: 'Negative', value: num(a.pctRowsNegativeSentiment) ?? 0, text: <>{valueText('pctRowsNegativeSentiment', a.pctRowsNegativeSentiment)} <span className="tstats__muted">{formatStat(num(a.nRowsNegativeSentiment))} rows</span>{y && <> <Was k="pctRowsNegativeSentiment" now={a.pctRowsNegativeSentiment} then={y.pctRowsNegativeSentiment} /></>}</> },
                        ]}
                      />
                      <p className="tprof-note">Percent of rows; the rest have no clear sentiment.</p>
                    </>
                  )}
                </div>
                <div>
                  {detail.detail && detail.detail.keywords.length > 0 && (
                    <>
                      <h5 className="tprof-sub__title tprof-sub__title--small">Keywords ({detail.detail.keywords.length})</h5>
                      <Bars label={`Keywords in ${name}`} items={detail.detail.keywords.slice(0, 15).map((k) => ({ key: k.term, label: k.term, value: k.count, text: <>{formatStat(k.count)} <span className="tstats__muted">{formatStat(Math.round(k.pct * 10) / 10)}%</span></> }))} />
                      {detail.detail.keywords.length > 15 && <p className="tprof-note">{detail.detail.keywords.length - 15} more.</p>}
                    </>
                  )}
                </div>
              </div>
            </Section>
          )}

          <Section
            id={`${id}-corr`}
            level={4}
            title="Related columns"
            copy={mine.length ? () => ({ header: ['Column', 'Score', 'Statistic'], rows: mine.map((c) => [c.other, c.score, c.stat]) }) : undefined}
          >
            {corr === null ? (
              <p className="tstats__muted">Reading…</p>
            ) : mine.length === 0 ? (
              <p className="tprof-note">No correlations on record for this column.</p>
            ) : (
              <>
                <Bars
                  wide
                  max={1}
                  label={`Columns related to ${name}`}
                  onPick={(k) => step(mine.find((c) => c.other === k)?.other ?? null)}
                  items={mine.slice(0, 8).map((c) => ({
                    key: c.other,
                    label: <>{c.other} <span className="tstats__muted">{c.stat === 'Pearson' ? 'r' : 'MI'}</span></>,
                    value: Math.min(1, Math.abs(c.score)),
                    text: <>{scoreText(c.score)}{c.stat === 'Pearson' && <span className="tstats__muted"> {c.score < 0 ? 'negative' : 'positive'}</span>}</>,
                    tip: `${name} and ${c.other}: ${c.stat === 'Pearson' ? 'Pearson r' : 'normalised mutual information'} = ${scoreText(c.score)}`,
                  }))}
                />
                <p className="tprof-note">r = Pearson (−1 to 1), MI = normalised mutual information (0 to 1). From the latest analysis. Select one to open it.</p>
              </>
            )}
          </Section>

          <Section id={`${id}-gov`} level={4} title="Terms and notes on this column">
            {col && (col.terms.length || col.notes.length) ? (
              <ul className="tprof-govlist">
                {col.terms.map((t) => <li key={t.relId}><TermLine term={t} full /></li>)}
                {col.notes.map((n) => <li key={n.relId}><NoteLine text={n.contents} by={n.createdBy} at={n.createdAt} /></li>)}
              </ul>
            ) : (
              <p className="tprof-note">None.</p>
            )}
            <p className="tprof-note">Change them in the Governance tab.</p>
          </Section>

          <Section id={`${id}-hist`} level={4} title={`History across ${hist.length} ${hist.length === 1 ? 'analysis' : 'analyses'}`} className="tprof-wide"
            copy={hist.length > 1 ? () => ({ header: ['Metric', ...hist.map((an) => an.analysedAt)], rows: [...varying, ...constant].map((k) => [cat.metricLabel(k), ...hist.map((an) => num(colOf(an, name)?.[k]))]) }) : undefined}
          >
            {hist.length < 2 ? (
              <p className="tprof-note">History needs at least two analyses with this column.</p>
            ) : (
              <details className="tprof-details" open={!!before}>
                <summary>Show the history charts</summary>
                {varying.length === 0 ? (
                  <p className="tprof-note">No metric changed between the analyses.</p>
                ) : (
                  <div className="tprof-figs">
                    {varying.map((k) => {
                      const labels = axisLabels(hist.map((an) => an.analysedAt));
                      const pts = hist.map((an, i) => ({ at: Date.parse(an.analysedAt), value: num(colOf(an, name)?.[k]), label: labels[i], when: formatWhen(an.analysedAt) }));
                      const earlier = pts.slice(0, -1).map((p) => p.value).filter((v): v is number => v !== null);
                      return (
                        <figure key={k} className="tprof-fig">
                          <figcaption><span>{cat.metricLabel(k)}</span><strong>{valueText(k, a[k], a) || '–'}</strong></figcaption>
                          {y && !same(a[k], y[k]) && <div className="tprof-fig__sub"><Was k={k} now={a[k]} then={y[k]} col={a} /> <Delta k={k} now={a[k]} then={y[k]} col={a} better={BETTER[k]} /></div>}
                          <LineChart
                            points={pts}
                            format={(v) => valueText(k, v, a)}
                            tick={dk && ['min', 'max', 'mean', 'median', 'quantiles25', 'quantiles75'].includes(k) ? (v) => valueText(k, v, a).slice(-4) : undefined}
                            title={cat.metricLabel(k)}
                            label={`${cat.metricLabel(k)} of ${name} across analyses`}
                            width={260}
                            height={110}
                            current={Date.parse(latest.analysedAt)}
                            compare={before ? Date.parse(before.analysedAt) : undefined}
                            band={earlier.length ? [Math.min(...earlier), Math.max(...earlier)] : null}
                            marks={marks}
                            hoverAt={hover}
                            onHover={setHover}
                          />
                        </figure>
                      );
                    })}
                  </div>
                )}
                <LineLegend band marks={marks.length > 0} rings={!!before} />
                <p className="tprof-note">Shaded band: the lowest to highest value of the earlier analyses (not the latest). It shows the range seen so far, not an expected range.</p>
                {constant.length > 0 && (
                  <p className="tprof-note"><strong>Same in every analysis:</strong> {constant.map((k) => `${cat.metricLabel(k)} ${valueText(k, a[k], a) || '–'}`).join(' · ')}</p>
                )}
                <div className="tprof-scroll">
                  <table className="tprof-table">
                    <caption className="sr-only">{name} per analysis</caption>
                    <thead>
                      <tr>
                        <th scope="col">Metric</th>
                        {hist.map((an) => {
                          const at = Date.parse(an.analysedAt);
                          return (
                            <th
                              key={an.analysedAt}
                              scope="col"
                              className={`tprof-num${hover === at ? ' tprof-col--on' : ''}`}
                              tabIndex={0}
                              onMouseEnter={() => setHover(at)}
                              onMouseLeave={() => setHover(null)}
                              onFocus={() => setHover(at)}
                              onBlur={() => setHover(null)}
                            >
                              {formatWhen(an.analysedAt)}
                              <br />
                              <SourceBadge source={an.source} />
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {[...varying, ...constant].map((k) => (
                        <tr key={k}>
                          <th scope="row">{cat.metricLabel(k)}</th>
                          {hist.map((an) => (
                            <td key={an.analysedAt} className={`tprof-num${hover === Date.parse(an.analysedAt) ? ' tprof-col--on' : ''}`}>{valueText(k, colOf(an, name)?.[k], a) || '–'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {marks.length > 0 && <ul className="tprof-note tprof-list">{marks.map((m) => <li key={`${m.at}${m.tip}`}>{m.tip}</li>)}</ul>}
              </details>
            )}
          </Section>

          <Section
            id={`${id}-all`}
            level={4}
            title={<>All metrics <span className="tprof-badge tprof-badge--muted">{allKeys.length}</span></>}
            className="tprof-wide"
            tools={
              y && (
                <label className="tview__check">
                  <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> Only changed metrics
                </label>
              )
            }
            copy={() => ({ header: ['Metric', 'Attribute', ...(y ? ['Before'] : []), 'Value', 'Description'], rows: allKeys.map((k) => [cat.metricLabel(k), k, ...(y ? [valueText(k, y[k], a)] : []), valueText(k, a[k], a), cat.metricHelp(k) ?? '']) })}
          >
            <div className="tprof-scroll">
              <table className="tprof-table tprof-allm">
                <caption className="sr-only">All metrics of {name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    {y ? <><th scope="col" className="tprof-num">Before</th><th scope="col" className="tprof-num">Now</th><th scope="col">Change</th></> : <th scope="col" className="tprof-num">Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {shownKeys.map((k) => {
                    const chg = !!y && !same(a[k], y[k]);
                    const v = k === 'keywords' && a[k] ? `${str(a[k]).split(',').length} keywords` : valueText(k, a[k], a);
                    return (
                      <tr key={k} className={chg ? 'tprof-row--changed' : undefined}>
                        <th scope="row">
                          {cat.metricLabel(k)}
                          {cat.metricHelp(k) && <span className="tprof-allm__desc">{cat.metricHelp(k)}</span>}
                        </th>
                        {y ? (
                          <>
                            <td className="tprof-num">{k === 'keywords' && y[k] ? `${str(y[k]).split(',').length} keywords` : valueText(k, y[k], a) || '–'}</td>
                            <td className="tprof-num">{chg ? <strong>{v || '–'}</strong> : v || '–'}</td>
                            <td>{chg ? typeof a[k] === 'number' && typeof y[k] === 'number' ? <Delta k={k} now={a[k]} then={y[k]} col={a} /> : <span className="tprof-badge tprof-badge--chg">changed</span> : <span className="tprof-same">no change</span>}</td>
                          </>
                        ) : (
                          <td className="tprof-num tprof-wrap">{v || '–'}</td>
                        )}
                      </tr>
                    );
                  })}
                  {shownKeys.length === 0 && <tr><td colSpan={4} className="tstats__muted">No metric changed.</td></tr>}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      </div>
    </Modal>
  );
};
