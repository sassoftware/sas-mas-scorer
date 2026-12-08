// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Compare mode: the versions of the catalog record (one row per version,
 * grouped by the analysis it carries, with what happened in it), what
 * changed between the compared version and now (table figures, columns
 * added and removed, review status and description, and the terms, notes
 * and contacts added since, worked out from when they were added), and the
 * table's figures across every analysis on record.
 *
 * Honest limits: the catalog keeps review status and description in every
 * record version, but not the links to terms, notes and contacts; removed
 * ones leave no trace, and tags have no dates at all.
 */

import React, { useState } from 'react';
import { num, str, type ProfileVersion } from '../../../api/tables/profile';
import { Button } from '../../common';
import { formatBytes, formatStat, formatWhen } from '../format';
import { LineChart, LineLegend } from '../profileCharts';
import type { ProfileCtx } from './context';
import { Delta, Help, NoteLine, ReviewBadge, Section, SourceBadge, TermLine } from './bits';
import { columnStatus } from './Columns';
import { kindLabel } from './Header';
import { axisLabels, bytesTick, governanceItems, namesOf, privacyCounts, versionName, type GovItem, type VersionRow } from './model';

// --- Versions ---

const KIND_ICON: Record<VersionRow['what'], string> = { analysis: '▥', reload: '↻', edit: '✎', first: '•' };

export const VersionsTable: React.FC<{ ctx: ProfileCtx; onPick: (id: string) => void }> = ({ ctx, onPick }) => {
  const { rows, current, compare } = ctx;
  const groups: Array<{ at?: string; analysis: ProfileVersion | null; items: VersionRow[] }> = [];
  for (const v of rows) {
    const last = groups[groups.length - 1];
    if (last && last.at === v.analysedAt) last.items.push(v);
    else groups.push({ at: v.analysedAt, analysis: v.analysis, items: [v] });
  }
  const copy = () => ({
    header: ['Version', 'Time', 'By', 'What happened', 'Changes', 'Rows', 'Columns', 'Review status', 'Description', 'Analysis'],
    rows: rows.map((v) => [v.no, v.time, v.recordedBy ?? 'the system', kindLabel(v), v.changes.join('; '), v.rowCount, v.columnCount, v.reviewStatus ?? 'none', v.description ?? '', v.analysedAt ?? '']),
  });
  return (
    <Section
      id="tprof-versions"
      title="Choose a version to compare with"
      description="Every version of the catalog record, newest first, grouped by the analysis it carries. An analysis writes a new profile; a reload or an edit keeps the profile of the analysis before it."
      copy={copy}
    >
      <div className="tprof-scroll">
        <table className="tprof-table tprof-versions">
          <caption className="sr-only">Record versions. Use a row's Compare button to compare it with the current version.</caption>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Time</th>
              <th scope="col">What happened</th>
              <th scope="col" className="tprof-num">Table shape</th>
              <th scope="col">Review status</th>
              <th scope="col">Description</th>
              <th scope="col">Source</th>
              <th scope="col"><span className="sr-only">Action</span></th>
            </tr>
          </thead>
          {groups.map((grp) => (
            <tbody key={grp.at ?? 'none'}>
              <tr>
                <th scope="colgroup" colSpan={8} className="tprof-grp">
                  {grp.at ? `Analysis of ${formatWhen(grp.at)}` : 'No profile yet'}
                </th>
              </tr>
              {grp.items.map((v) => {
                const isCur = v === current;
                const isCmp = v === compare;
                return (
                  <tr key={v.id} className={isCmp ? 'tprof-row--on' : undefined}>
                    <th scope="row" className="tprof-nowrap">
                      <strong>{v.no}</strong>
                      {isCur && <> <span className="tprof-badge tprof-badge--cat">current</span></>}
                      {isCmp && <> <span className="tprof-badge tprof-badge--chg">compared</span></>}
                    </th>
                    <td className="tprof-nowrap">
                      {formatWhen(v.time)}
                      <br />
                      <span className="tstats__muted">by {v.recordedBy ?? 'the system'}</span>
                    </td>
                    <td>
                      <span className={`tprof-kind tprof-kind--${v.what}`}><span aria-hidden="true">{KIND_ICON[v.what]} </span>{kindLabel(v)}</span>
                      {v.changes.length > 0 && <ul className="tprof-vchanges">{v.changes.map((c) => <li key={c}>{c}</li>)}</ul>}
                    </td>
                    <td className="tprof-num">
                      {formatStat(v.rowCount)} × {formatStat(v.columnCount)}
                      <br />
                      <span className="tstats__muted">rows × columns</span>
                    </td>
                    <td><ReviewBadge value={v.reviewStatus} /></td>
                    <td>
                      {v.descChanged ? (
                        <span className="tprof-badge tprof-badge--chg" title={v.description || '(no description)'}><span aria-hidden="true">✎ </span>Changed</span>
                      ) : (
                        <span className="tstats__muted">{v.description ? 'Same' : 'None'}</span>
                      )}
                    </td>
                    <td><SourceBadge source="catalog" /></td>
                    <td className="tprof-nowrap">
                      {isCur ? (
                        <span className="tstats__muted">This is the current version</span>
                      ) : (
                        <Button size="small" variant={isCmp ? 'primary' : 'secondary'} aria-pressed={isCmp} aria-label={`Compare with version ${v.no}`} onClick={() => onPick(v.id)}>
                          {isCmp ? 'Comparing' : 'Compare'}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      <p className="tprof-note">Time = the latest of the version&rsquo;s recorded, analysed and modified times. The catalog keeps about the last ten versions of a table&rsquo;s record.</p>
    </Section>
  );
};

// --- What changed ---

const langCount = (t: Record<string, unknown>) => str(t.languagesIdentified).split(',').filter(Boolean).length;

const Row: React.FC<{ label: React.ReactNode; before: React.ReactNode; after: React.ReactNode; changed: boolean; delta?: React.ReactNode }> = ({ label, before, after, changed, delta }) => (
  <tr className={changed ? 'tprof-row--changed' : undefined}>
    <th scope="row">{label}</th>
    <td className="tprof-num tstats__muted">{before}</td>
    <td className="tprof-num">{changed ? <strong>{after}</strong> : after}</td>
    <td>{changed ? delta ?? 'changed' : <span className="tprof-same">no change</span>}</td>
  </tr>
);

export const WhatChanged: React.FC<{ ctx: ProfileCtx; onShowChanged: () => void }> = ({ ctx, onShowChanged }) => {
  const { compare: v, current: c, latest: a, before: b, cat, g } = ctx;
  if (!v || !c) return null;
  const vn = versionName(v, c).replace(' (current)', '');
  const help = (k: string) => <Help text={cat.metricHelp(k)} name={cat.metricLabel(k)} />;
  const t = a.table;
  const bt = b?.table ?? {};
  const added = b ? namesOf(a).filter((n) => !b.columns.has(n.toUpperCase())) : [];
  const gone = b ? namesOf(b).filter((n) => !a.columns.has(n.toUpperCase())) : [];
  const pa = privacyCounts(cat, a);
  const pb = privacyCounts(cat, b);
  const changedCols = b ? namesOf(a).filter((n) => columnStatus(ctx, n) === 'changed').length : 0;
  const colBtns = (ns: string[]) =>
    ns.length ? ns.map((n, i) => <React.Fragment key={n}>{i ? ', ' : ''}<button type="button" className="tables-link" onClick={() => ctx.openColumn(n)}>{n}</button></React.Fragment>) : 'none';
  const maxDays = b ? Math.round((Date.parse(str(t.maxTimeStamp)) - Date.parse(str(bt.maxTimeStamp))) / 864e5) : 0;

  const items = governanceItems(g);
  const cut = Date.parse(v.time);
  const after = items.filter((i) => i.addedAt && Date.parse(i.addedAt) > cut);
  const earlier = items.filter((i) => !i.addedAt || Date.parse(i.addedAt) <= cut);
  const on = (n?: string) => (n ? <button type="button" className="tables-link" onClick={() => ctx.openColumn(n)}>{n}</button> : 'the table');
  const item = (i: GovItem, k: number) => (
    <li key={k}>
      {i.kind === 'term' && <TermLine term={i.term!} on={on(i.on)} />}
      {i.kind === 'note' && <NoteLine text={i.note!.contents} by={i.addedBy} at={i.addedAt} on={on(i.on)} />}
      {i.kind === 'contact' && (
        <div className="tprof-item">
          <div className="tprof-item__head"><span className="tprof-badge tprof-badge--muted">Contact</span><strong>{i.contact!.name}</strong><span className="tprof-item__on">on the table</span></div>
          <p className="tprof-item__meta">Added {i.addedAt ? formatWhen(i.addedAt) : ''}{i.addedBy ? ` by ${i.addedBy}` : ''}</p>
        </div>
      )}
    </li>
  );

  const copy = () => ({
    header: ['What', vn, 'Current'],
    rows: [
      ['Rows', v.rowCount, c.rowCount],
      ['Columns', v.columnCount, c.columnCount],
      ...(b
        ? [
            ['Completeness %', num(bt.completenessPercent), num(t.completenessPercent)],
            ['Data size (bytes)', num(bt.dataSize), num(t.dataSize)],
            ['Columns added', '', added.join(', ')],
            ['Columns removed', gone.join(', '), ''],
            ['Private columns', pb.private, pa.private],
            ['Candidate columns', pb.candidate, pa.candidate],
            ['Latest timestamp', str(bt.maxTimeStamp), str(t.maxTimeStamp)],
            ['Languages', langCount(bt), langCount(t)],
          ]
        : []),
      ['Review status', v.reviewStatus ?? 'none', c.reviewStatus ?? 'none'],
      ['Description', v.description ?? '', c.description ?? ''],
      ...after.map((i) => [`${i.kind} added`, '', `${i.term?.name ?? i.note?.contents ?? i.contact?.name ?? ''}${i.on ? ` (on ${i.on})` : ''} · ${i.addedAt ?? ''}`]),
    ],
  });

  return (
    <Section id="tprof-changes" title="What changed" description={`From ${vn} (${formatWhen(v.time)}) to the current version.`} copy={copy}>
      <div className="tprof-grid2">
        <section className="tprof-sub" aria-labelledby="tprof-changes-table">
          <h4 id="tprof-changes-table" className="tprof-sub__title">Table</h4>
          {!b && (
            <p className="tprof-note">
              {v.analysis
                ? `Both versions carry the analysis of ${formatWhen(v.analysis.analysedAt)}, so every profile metric is the same. Only the record changed.`
                : `${vn} has no profile; only the table shape and governance can be compared.`}
            </p>
          )}
          <table className="tprof-table tprof-chg">
            <caption className="sr-only">Table changes</caption>
            <thead>
              <tr><th scope="col">Metric</th><th scope="col" className="tprof-num">{vn}</th><th scope="col" className="tprof-num">Current</th><th scope="col">Change</th></tr>
            </thead>
            <tbody>
              <Row label={<>Rows{help('rowCount')}</>} before={formatStat(v.rowCount)} after={formatStat(c.rowCount)} changed={v.rowCount !== c.rowCount} delta={<Delta k="rowCount" now={c.rowCount} then={v.rowCount} />} />
              <Row label={<>Columns{help('columnCount')}</>} before={formatStat(v.columnCount)} after={formatStat(c.columnCount)} changed={v.columnCount !== c.columnCount} delta={<Delta k="columnCount" now={c.columnCount} then={v.columnCount} />} />
              {b && (
                <>
                  <Row
                    label={<>Completeness{help('completenessPercent')}</>}
                    before={`${formatStat(num(bt.completenessPercent))}%`}
                    after={`${formatStat(num(t.completenessPercent))}%`}
                    changed={num(bt.completenessPercent) !== num(t.completenessPercent)}
                    delta={<Delta k="completenessPercent" now={t.completenessPercent} then={bt.completenessPercent} better="up" />}
                  />
                  <Row
                    label={<>Data size{help('dataSize')}</>}
                    before={num(bt.dataSize) === null ? '–' : formatBytes(num(bt.dataSize)!)}
                    after={num(t.dataSize) === null ? '–' : formatBytes(num(t.dataSize)!)}
                    changed={num(bt.dataSize) !== num(t.dataSize)}
                    delta={<Delta k="dataSize" now={t.dataSize} then={bt.dataSize} />}
                  />
                  <Row label="Columns added" before="–" after={colBtns(added)} changed={added.length > 0} delta={<span className="tprof-badge tprof-badge--new"><span aria-hidden="true">＋ </span>{added.length} new</span>} />
                  <Row label="Columns removed" before={colBtns(gone)} after="–" changed={gone.length > 0} delta={<span className="tprof-badge tprof-badge--gone"><span aria-hidden="true">✕ </span>{gone.length} removed</span>} />
                  <Row label="Private columns" before={pb.private} after={pa.private} changed={pa.private !== pb.private} delta={<Delta k="x" now={pa.private} then={pb.private} />} />
                  <Row label="Candidate columns" before={pb.candidate} after={pa.candidate} changed={pa.candidate !== pb.candidate} delta={<Delta k="x" now={pa.candidate} then={pb.candidate} />} />
                  {(str(t.maxTimeStamp) || str(bt.maxTimeStamp)) && (
                    <Row
                      label={<>{cat.metricLabel('maxTimeStamp')}{help('maxTimeStamp')}</>}
                      before={str(bt.maxTimeStamp) ? new Date(str(bt.maxTimeStamp)).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '–'}
                      after={str(t.maxTimeStamp) ? new Date(str(t.maxTimeStamp)).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '–'}
                      changed={str(t.maxTimeStamp) !== str(bt.maxTimeStamp)}
                      delta={<span className="tprof-delta-word">{maxDays > 0 ? `${maxDays} ${maxDays === 1 ? 'day' : 'days'} later` : `${-maxDays} ${maxDays === -1 ? 'day' : 'days'} earlier`}</span>}
                    />
                  )}
                  <Row label={<>Languages{help('languagesIdentified')}</>} before={langCount(bt)} after={langCount(t)} changed={langCount(bt) !== langCount(t)} delta={<Delta k="x" now={langCount(t)} then={langCount(bt)} />} />
                  <tr>
                    <th scope="row">Columns with changed metrics</th>
                    <td className="tprof-num tstats__muted">–</td>
                    <td className="tprof-num"><strong>{changedCols}</strong> of {namesOf(a).length}</td>
                    <td>{changedCols > 0 && <button type="button" className="tables-link" onClick={onShowChanged}>Show them</button>}</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </section>
        <section className="tprof-sub" aria-labelledby="tprof-changes-gov">
          <h4 id="tprof-changes-gov" className="tprof-sub__title">Governance</h4>
          <p className="tprof-govchg">
            <strong>Review status</strong> <ReviewBadge value={v.reviewStatus} />
            <span aria-hidden="true">→</span>
            <span className="sr-only">to</span>
            <ReviewBadge value={c.reviewStatus} />
            {(v.reviewStatus ?? 'none') === (c.reviewStatus ?? 'none') ? <span className="tprof-same">no change</span> : <span className="tprof-badge tprof-badge--chg">changed</span>}
          </p>
          <p className="tprof-govchg">
            <strong>Description</strong>{' '}
            {(v.description ?? '') === (c.description ?? '') ? <span className="tprof-same">no change</span> : <span className="tprof-badge tprof-badge--chg"><span aria-hidden="true">✎ </span>changed</span>}
          </p>
          <div className="tprof-descdiff">
            <div><span className="tprof-descdiff__lbl">{vn}</span>{v.description || <em className="tstats__muted">No description</em>}</div>
            <div><span className="tprof-descdiff__lbl">Current</span>{c.description || <em className="tstats__muted">No description</em>}</div>
          </div>
          <h5 className="tprof-sub__title tprof-sub__title--small">Added after {vn} ({after.length})</h5>
          {after.length ? <ul className="tprof-govlist">{after.map(item)}</ul> : <p className="tprof-note">No terms, notes or contacts were added after this version.</p>}
          {earlier.length > 0 && (
            <details className="tprof-details">
              <summary>Already linked at that version ({earlier.length})</summary>
              <ul className="tprof-govlist">{earlier.map(item)}</ul>
            </details>
          )}
          <p className="tprof-derived">
            Review status and description are kept in every record version. Terms, notes and contacts are not: their links only record who added them
            and when, so this list is worked out from those dates. The catalog keeps no record of removed terms, notes or contacts, so removals cannot be
            shown. Tags have no dates, so they are not compared.
          </p>
        </section>
      </div>
    </Section>
  );
};

// --- The table across analyses ---

export const TableTrends: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const { chrono, latest, before, marks, cat } = ctx;
  const [hover, setHover] = useState<number | null>(null);
  const labels = axisLabels(chrono.map((an) => an.analysedAt));
  const series: Array<{ key: string; title: string; get: (an: ProfileVersion) => number | null; fmt: (n: number) => string; minSpan?: number; ceiling?: number; tick?: (n: number) => string }> = [
    { key: 'rowCount', title: 'Rows', get: (an) => num(an.table.rowCount), fmt: (n) => formatStat(Math.round(n)) },
    { key: 'completenessPercent', title: 'Completeness', get: (an) => num(an.table.completenessPercent), fmt: (n) => `${formatStat(Math.round(n * 10) / 10)}%`, minSpan: 4, ceiling: 100 },
    { key: 'dataSize', title: 'Data size', get: (an) => num(an.table.dataSize), fmt: (n) => formatBytes(n), tick: bytesTick },
    { key: 'privateCols', title: 'Private columns', get: (an) => privacyCounts(cat, an).private, fmt: (n) => formatStat(Math.round(n)), minSpan: 2 },
  ];
  const copy = () => ({
    header: ['Analysis', 'Source', ...series.map((s) => s.title)],
    rows: [...chrono].reverse().map((an) => [an.analysedAt, an.source, ...series.map((s) => s.get(an))]),
  });
  return (
    <Section
      id="tprof-trends"
      title="The table across analyses"
      description={`${chrono.length} ${chrono.length === 1 ? 'analysis' : 'analyses'} on record. Ringed points: the current and the compared analysis.`}
      copy={copy}
    >
      {chrono.length < 2 ? (
        <p className="tprof-note">Trends need at least two analyses.</p>
      ) : (
        <>
          <div className="tprof-figs">
            {series.map((s) => (
              <figure key={s.key} className="tprof-fig">
                <figcaption><span>{s.title}</span><strong>{s.get(latest) === null ? '–' : s.fmt(s.get(latest)!)}</strong></figcaption>
                <LineChart
                  points={chrono.map((an, i) => ({ at: Date.parse(an.analysedAt), value: s.get(an), label: labels[i], when: formatWhen(an.analysedAt) }))}
                  format={s.fmt}
                  tick={s.tick}
                  title={s.title}
                  label={`${s.title} across analyses`}
                  width={280}
                  current={Date.parse(latest.analysedAt)}
                  compare={before ? Date.parse(before.analysedAt) : undefined}
                  marks={marks}
                  minSpan={s.minSpan}
                  ceiling={s.ceiling}
                  hoverAt={hover}
                  onHover={setHover}
                />
              </figure>
            ))}
          </div>
          <LineLegend marks={marks.length > 0} rings />
          <details className="tprof-details">
            <summary>Show as a table</summary>
            <div className="tprof-scroll">
              <table className="tprof-table">
                <caption className="sr-only">Table figures per analysis</caption>
                <thead>
                  <tr><th scope="col">Analysis</th><th scope="col">Source</th>{series.map((s) => <th key={s.key} scope="col" className="tprof-num">{s.title}</th>)}</tr>
                </thead>
                <tbody>
                  {[...chrono].reverse().map((an) => {
                    const at = Date.parse(an.analysedAt);
                    return (
                      <tr
                        key={an.analysedAt}
                        tabIndex={0}
                        className={hover === at ? 'tprof-row--on' : undefined}
                        onMouseEnter={() => setHover(at)}
                        onMouseLeave={() => setHover(null)}
                        onFocus={() => setHover(at)}
                        onBlur={() => setHover(null)}
                      >
                        <th scope="row">{formatWhen(an.analysedAt)}</th>
                        <td><SourceBadge source={an.source} /></td>
                        {series.map((s) => <td key={s.key} className="tprof-num">{s.get(an) === null ? '–' : s.fmt(s.get(an)!)}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {marks.length > 0 && (
              <>
                <p className="tprof-note"><strong>Record changes marked on the charts:</strong></p>
                <ul className="tprof-note tprof-list">{marks.map((m) => <li key={`${m.at}${m.tip}`}>{m.tip}</li>)}</ul>
              </>
            )}
          </details>
        </>
      )}
    </Section>
  );
};
