// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the data covers and holds: the languages its text is in, the time
 * period of its date columns, the areas its place columns name, what its
 * text says (sentiment, keywords), each column's classification and
 * privacy, and the strongest relationships between columns.
 *
 * "Areas covered" is not a catalog attribute: it is derived here from the
 * columns classified as a country, state or province, city, postal code,
 * latitude or longitude, and says so.
 */

import React, { useEffect, useState } from 'react';
import { correlations, GEO_CLASSES, num, str, tableLanguages, type Correlation, type LanguageShare } from '../../../api/tables/profile';
import { PrivacyBadge, SampleNote } from '../catalogBits';
import { formatStat } from '../format';
import { Bars, BoundingBox, RangeBars } from '../profileCharts';
import type { ProfileCtx } from './context';
import { ClassChip, Help, Section, Was } from './bits';
import { useColumnDetail, valueLabel } from './Columns';
import { colOf, columnId, dateKind, inUseClass, namesOf, PRIVACY_ORDER, privacyCounts, privacyGroup, sasToMs, shownPrivacy, tablePrivacy, valueText, versionName } from './model';

const LANGS: Record<string, string> = {
  en: 'English', de: 'German', fr: 'French', it: 'Italian', es: 'Spanish', nl: 'Dutch', da: 'Danish', sv: 'Swedish', pl: 'Polish', pt: 'Portuguese',
  no: 'Norwegian', nb: 'Norwegian', fi: 'Finnish', cs: 'Czech', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', ar: 'Arabic', ru: 'Russian', tr: 'Turkish',
};
export const languageName = (code: string) => (LANGS[code] ? `${LANGS[code]} (${code})` : code);

const pct = (n: number | null) => (n === null ? '–' : `${formatStat(Math.round(n * 10) / 10)}%`);

/** Place classifications: a country, state or province, county, city, postal code, latitude or longitude (also country-specific ones). */
const isPlace = (id: string) =>
  (GEO_CLASSES.has(id) && !/ADDRESS/.test(id)) || /(^|\s)(COUNTRY|CITY|STATE\/PROVINCE|COUNTY|POSTAL CODE)$/.test(id);

const ColBtn: React.FC<{ ctx: ProfileCtx; name: string }> = ({ ctx, name }) => (
  <button type="button" className="tables-link" onClick={() => ctx.openColumn(name)}>{name}</button>
);

// --- Coverage ---

const TopValues: React.FC<{ ctx: ProfileCtx; name: string; render: (vals: Array<{ value: string | number | null; count: number }>) => React.ReactNode }> = ({ ctx, name, render }) => {
  const { detail, error } = useColumnDetail(columnId(ctx.cat, name), ctx.latest.analysedAt);
  if (error) return <span className="tstats__muted">(values could not be read)</span>;
  if (!detail) return <span className="tstats__muted">Reading…</span>;
  return <>{render(detail.top[0]?.values ?? [])}</>;
};

const Keywords: React.FC<{ ctx: ProfileCtx; name: string }> = ({ ctx, name }) => {
  const { detail } = useColumnDetail(columnId(ctx.cat, name), ctx.latest.analysedAt);
  const kw = detail?.keywords ?? [];
  if (!detail) return <p className="tstats__muted">Reading keywords…</p>;
  if (kw.length === 0) return null;
  return (
    <>
      <h5 className="tprof-sub__title tprof-sub__title--small">Keywords</h5>
      <Bars label={`Keywords in ${name}`} items={kw.slice(0, 8).map((k) => ({ key: k.term, label: k.term, value: k.count, text: <>{formatStat(k.count)} <span className="tstats__muted">{pct(k.pct)}</span></>, tip: `${k.term}: ${formatStat(k.count)} (${pct(k.pct)})` }))} />
      {kw.length > 8 && <p className="tprof-note">{kw.length - 8} more in the column profile.</p>}
    </>
  );
};

export const CoverageSection: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const { latest, before, cat, g } = ctx;
  const t = latest.table;
  const bt = before?.table;
  const [langs, setLangs] = useState<LanguageShare[] | null>(null);
  const tableId = g.table?.id;

  useEffect(() => {
    if (!tableId) return;
    let active = true;
    tableLanguages(tableId, latest.analysedAt)
      .then((l) => active && setLangs(l))
      .catch(() => active && setLangs([]));
    return () => {
      active = false;
    };
  }, [tableId, latest.analysedAt]);

  const names = namesOf(latest);
  const attrs = (n: string) => colOf(latest, n) ?? {};
  const tl = str(t.languagesIdentified).split(',').filter(Boolean);
  const textCols = names.filter((n) => str(attrs(n).languagesIdentified));
  const dateCols = names.filter((n) => dateKind(attrs(n)) && num(attrs(n).min) !== null && num(attrs(n).max) !== null);
  const inUse = (n: string) => inUseClass(cat, n, attrs(n), ctx.choices);
  const geoId = (n: string) => inUse(n)?.id ?? str(attrs(n).semanticTypeId);
  const geo = names.filter((n) => isPlace(geoId(n)));
  const country = geo.find((n) => geoId(n) === 'COUNTRY');
  const lat = geo.find((n) => geoId(n) === 'LATITUDE');
  const lon = geo.find((n) => geoId(n) === 'LONGITUDE');
  const sentiment = names.filter((n) => num(attrs(n).pctRowsPositiveSentiment) !== null || str(attrs(n).keywords));
  const rows = num(t.rowCount) ?? 0;
  const dateText = (n: string, v: unknown) => valueText('min', v, attrs(n));

  return (
    <Section
      id="tprof-coverage"
      title="Coverage"
      description={`Which languages, time period and areas the data covers, and what its text says.${before && ctx.compare ? ` Earlier values from ${versionName(ctx.compare, ctx.current)} where they differ.` : ''}`}
    >
      <div className="tprof-grid2">
        <Section
          id="tprof-cov-lang"
          level={4}
          title={<>Languages<Help text={cat.metricHelp('languagesIdentified')} name={cat.metricLabel('languagesIdentified')} /></>}
          copy={() => ({ header: ['Language', 'Code', 'Texts', 'Percent'], rows: (langs ?? []).map((l) => [LANGS[l.language] ?? l.language, l.language, l.count, l.pct]) })}
        >
          <p className="tprof-small">
            <strong>{tl.length} {tl.length === 1 ? 'language' : 'languages'}</strong> identified in the table
            {bt && <> <Was k="languagesIdentified" now={t.languagesIdentified} then={bt.languagesIdentified} /></>}.
          </p>
          {langs === null ? (
            <p className="tstats__muted">Reading…</p>
          ) : (
            <Bars
              label="Texts per language"
              items={langs.map((l) => ({ key: l.language, label: languageName(l.language), value: l.count, text: <>{formatStat(l.count)} <span className="tstats__muted">{pct(l.pct)}</span></>, tip: `${languageName(l.language)}: ${formatStat(l.count)} texts, ${pct(l.pct)}` }))}
            />
          )}
          {textCols.length > 0 && (
            <p className="tprof-note">
              Counted in {textCols.map((n, i) => <React.Fragment key={n}>{i ? ', ' : ''}<ColBtn ctx={ctx} name={n} /></React.Fragment>)}
              {textCols.length === 1 ? ', the only column with language detection' : ''}. Percent = share of texts with an identified language.
            </p>
          )}
        </Section>

        <Section
          id="tprof-cov-time"
          level={4}
          title="Time period"
          copy={() => ({
            header: ['Item', 'Value'],
            rows: [
              [cat.metricLabel('minTimeStamp'), str(t.minTimeStamp)],
              [cat.metricLabel('maxTimeStamp'), str(t.maxTimeStamp)],
              [cat.metricLabel('dateFieldCount'), num(t.dateFieldCount)],
              [cat.metricLabel('observationFrequency'), `${str(t.observationFrequency)}${t.observationFrequencyField ? ` in ${str(t.observationFrequencyField)}` : ''}`],
              ...dateCols.map((n) => [n, `${dateText(n, attrs(n).min)} to ${dateText(n, attrs(n).max)}`]),
            ],
          })}
        >
          <dl className="tprof-facts">
            {(['minTimeStamp', 'maxTimeStamp'] as const).map((k) => (
              <div key={k}>
                <dt>{cat.metricLabel(k)}</dt>
                <dd>
                  {str(t[k]) ? new Date(str(t[k])).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '–'}
                  {bt && str(bt[k]) && str(bt[k]) !== str(t[k]) && <span className="tprof-was"> (was {new Date(str(bt[k])).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })})</span>}
                </dd>
              </div>
            ))}
            <div>
              <dt>{cat.metricLabel('dateFieldCount')}</dt>
              <dd>{formatStat(num(t.dateFieldCount)) || '–'}</dd>
            </div>
            <div>
              <dt>{cat.metricLabel('observationFrequency')}</dt>
              <dd>
                {str(t.observationFrequency) ? str(t.observationFrequency)[0].toUpperCase() + str(t.observationFrequency).slice(1) : '–'}
                {str(t.observationFrequencyField) && <span className="tstats__muted"> in {str(t.observationFrequencyField)}</span>}
              </dd>
            </div>
          </dl>
          {dateCols.length > 0 && (
            <>
              <RangeBars
                label="Range of each date column"
                rows={dateCols.map((n) => {
                  const k = dateKind(attrs(n))!;
                  return { key: n, label: n, lo: sasToMs(num(attrs(n).min)!, k), hi: sasToMs(num(attrs(n).max)!, k), tip: `${n}: ${dateText(n, attrs(n).min)} to ${dateText(n, attrs(n).max)}` };
                })}
              />
              <ul className="tprof-list tprof-small">
                {dateCols.map((n) => (
                  <li key={n}><ColBtn ctx={ctx} name={n} />: {dateText(n, attrs(n).min)} to {dateText(n, attrs(n).max)}</li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <Section
          id="tprof-cov-area"
          level={4}
          title="Areas covered"
          copy={() => ({
            header: ['Column', 'Classification', 'Distinct values', 'Minimum', 'Maximum'],
            rows: geo.map((n) => [n, inUse(n)?.label ?? geoId(n), num(attrs(n).cardinalityCount), num(attrs(n).min), num(attrs(n).max)]),
          })}
        >
          {geo.length === 0 ? (
            <p className="tprof-note">No column is classified as a place.</p>
          ) : (
            <>
              {country && (
                <>
                  <p className="tprof-small"><strong>{formatStat(num(attrs(country).cardinalityCount))} countries</strong> in <ColBtn ctx={ctx} name={country} /></p>
                  <TopValues
                    ctx={ctx}
                    name={country}
                    render={(vals) => (
                      <Bars
                        label="Rows per country"
                        items={vals.slice(0, 8).map((v, i) => ({
                          key: String(i), label: valueLabel(v.value), value: v.count,
                          text: <>{formatStat(v.count)} <span className="tstats__muted">{rows ? pct((v.count / rows) * 100) : ''}</span></>, tip: `${v.value ?? '(missing)'}: ${formatStat(v.count)} rows`,
                        }))}
                      />
                    )}
                  />
                </>
              )}
              <ul className="tprof-list tprof-small">
                {geo.filter((n) => n !== country && n !== lat && n !== lon).map((n) => (
                  <li key={n}>
                    <ColBtn ctx={ctx} name={n} /> <span className="tstats__muted">{inUse(n)?.label ?? geoId(n)}</span>: {formatStat(num(attrs(n).cardinalityCount))} distinct
                    <TopValues ctx={ctx} name={n} render={(vals) => (vals.length ? `; most rows: ${vals.slice(0, 3).map((v) => `${v.value ?? '(missing)'} (${formatStat(v.count)})`).join(', ')}` : '')} />
                  </li>
                ))}
              </ul>
              {lat && lon && num(attrs(lat).min) !== null && num(attrs(lon).min) !== null && (
                <div className="tprof-bbox">
                  <BoundingBox
                    lat={[num(attrs(lat).min)!, num(attrs(lat).max)!]}
                    lon={[num(attrs(lon).min)!, num(attrs(lon).max)!]}
                    label={`Bounding box on a plain latitude and longitude grid: ${lat} ${formatStat(num(attrs(lat).min))} to ${formatStat(num(attrs(lat).max))}, ${lon} ${formatStat(num(attrs(lon).min))} to ${formatStat(num(attrs(lon).max))}`}
                  />
                  <div className="tprof-small">
                    <strong>Bounding box</strong>
                    <br />{lat} {formatStat(num(attrs(lat).min))} to {formatStat(num(attrs(lat).max))}
                    <br />{lon} {formatStat(num(attrs(lon).min))} to {formatStat(num(attrs(lon).max))}
                    <br /><span className="tstats__muted">Plain latitude/longitude grid, no map.</span>
                  </div>
                </div>
              )}
              <p className="tprof-derived">
                Derived here from the columns classified as a country, state or province, city, postal code, latitude or longitude ({geo.join(', ')}). The
                catalog stores no geography attribute for the table.
              </p>
            </>
          )}
        </Section>

        <Section
          id="tprof-cov-text"
          level={4}
          title="Text"
          copy={() => ({
            header: ['Column', 'Texts', 'Positive %', 'Positive rows', 'Negative %', 'Negative rows', 'Keywords'],
            rows: sentiment.map((n) => {
              const x = attrs(n);
              return [n, rows - (num(x.missingCount) ?? 0), num(x.pctRowsPositiveSentiment), num(x.nRowsPositiveSentiment), num(x.pctRowsNegativeSentiment), num(x.nRowsNegativeSentiment), str(x.keywords)];
            }),
          })}
        >
          {sentiment.length === 0 && <p className="tprof-note">No text column with sentiment or keywords.</p>}
          {sentiment.map((n) => {
            const x = attrs(n);
            const y = before ? colOf(before, n) : undefined;
            const texts = rows - (num(x.missingCount) ?? 0);
            return (
              <div key={n} className="tprof-textcol">
                <p className="tprof-small"><ColBtn ctx={ctx} name={n} /> · {formatStat(texts)} texts</p>
                {num(x.pctRowsPositiveSentiment) !== null && (
                  <>
                    <h5 className="tprof-sub__title tprof-sub__title--small">Sentiment<Help text={cat.metricHelp('pctRowsPositiveSentiment')} name="sentiment" /></h5>
                    <Bars
                      label={`Sentiment of ${n}`}
                      max={100}
                      items={[
                        { key: 'pos', label: 'Positive', value: num(x.pctRowsPositiveSentiment)!, text: <>{pct(num(x.pctRowsPositiveSentiment))} <span className="tstats__muted">{formatStat(num(x.nRowsPositiveSentiment))} rows</span>{y && <> <Was k="pctRowsPositiveSentiment" now={x.pctRowsPositiveSentiment} then={y.pctRowsPositiveSentiment} /></>}</> },
                        { key: 'neg', label: 'Negative', value: num(x.pctRowsNegativeSentiment) ?? 0, text: <>{pct(num(x.pctRowsNegativeSentiment))} <span className="tstats__muted">{formatStat(num(x.nRowsNegativeSentiment))} rows</span>{y && <> <Was k="pctRowsNegativeSentiment" now={x.pctRowsNegativeSentiment} then={y.pctRowsNegativeSentiment} /></>}</> },
                      ]}
                    />
                    <p className="tprof-note">Percent of rows; the rest have no clear sentiment.</p>
                  </>
                )}
                <Keywords ctx={ctx} name={n} />
              </div>
            );
          })}
        </Section>
      </div>
    </Section>
  );
};

// --- Classification and privacy ---

const PRIVACY_TEXT: Record<string, string> = { private: 'Private', sensitive: 'Sensitive', candidate: 'Candidate', notSensitive: 'Not sensitive', none: 'None' };

export const PrivacySection: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const { latest, before, cat } = ctx;
  const names = namesOf(latest);
  const pc = privacyCounts(cat, latest);
  const pb = before ? privacyCounts(cat, before) : null;
  const multi = names.filter((n) => cat.classificationLinks(n).length > 1).length;
  const levels = PRIVACY_ORDER.filter((k) => pc[k] || pb?.[k]);
  const groupOf = (n: string) => privacyGroup(shownPrivacy(cat, n, colOf(latest, n)));
  return (
    <Section
      id="tprof-privacy"
      title="Classification and privacy"
      description={
        <>
          Each column&rsquo;s classification (formerly semantic type) and its privacy, <SampleNote what="Classification and privacy" />. A classification set
          by a user wins over the suggestions. The table as a whole: <strong>{valueText('informationPrivacy', tablePrivacy(cat, latest)) || 'None'}</strong>.
        </>
      }
      copy={() => ({
        header: ['Column', 'Classification', 'Classification id', 'Set by a user', 'Score', 'Privacy'],
        rows: names.map((n) => {
          const l = inUseClass(cat, n, colOf(latest, n), ctx.choices);
          return [n, l?.label ?? '', l?.id ?? str(colOf(latest, n)?.semanticTypeId), l?.userAssigned ? 'yes' : 'no', l?.score ?? null, shownPrivacy(cat, n, colOf(latest, n))];
        }),
      })}
    >
      <div className="tprof-grid2 tprof-grid2--narrow-first">
        <section className="tprof-sub" aria-labelledby="tprof-priv-levels">
          <h4 id="tprof-priv-levels" className="tprof-sub__title">Columns per privacy level<Help text={cat.metricHelp('informationPrivacy')} name={cat.metricLabel('informationPrivacy')} /></h4>
          <Bars
            label="Columns per privacy level"
            max={names.length}
            items={levels.map((k) => ({
              key: k,
              label: <PrivacyBadge value={k} showNone />,
              value: pc[k],
              ghost: pb ? pb[k] : undefined,
              text: <>{pc[k]}{pb && pb[k] !== pc[k] && <span className="tprof-was"> (was {pb[k]})</span>}</>,
              tip: `${PRIVACY_TEXT[k]}: ${pc[k]} columns${pb && ctx.compare ? `; ${versionName(ctx.compare, ctx.current)}: ${pb[k]}` : ''}`,
            }))}
          />
          {pb && ctx.compare && <p className="tprof-note">Outline = {versionName(ctx.compare, ctx.current)}.</p>}
          <p className="tprof-note">
            {multi} of {names.length} columns matched more than one classification; the chip shows the one in use (open a column for all matches and their scores).
          </p>
        </section>
        <section className="tprof-sub" aria-labelledby="tprof-priv-cols">
          <h4 id="tprof-priv-cols" className="tprof-sub__title">Classified columns</h4>
          {PRIVACY_ORDER.map((k) => {
            const cols = names.filter((n) => groupOf(n) === k);
            if (!cols.length) return null;
            return (
              <div key={k} className="tprof-privgroup">
                <p className="tprof-small"><PrivacyBadge value={k} showNone /> <span className="tstats__muted">{cols.length} {cols.length === 1 ? 'column' : 'columns'}</span></p>
                <div className="tprof-implist">
                  {cols.map((n) => (
                    <span key={n} className="tprof-nowrap">
                      <button type="button" className="tprof-chipbtn" onClick={() => ctx.openColumn(n)}>{n}</button>{' '}
                      <ClassChip cat={cat} name={n} a={colOf(latest, n)} choices={ctx.choices} />
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </Section>
  );
};

// --- Related columns ---

export const scoreText = (v: number) => {
  const a = Math.abs(v);
  return `${v < 0 ? '−' : ''}${a >= 0.01 || a === 0 ? a.toFixed(2) : a.toPrecision(1)}`;
};

/** The correlations of the latest analysis (read once per analysis). */
export function useCorrelations(ctx: ProfileCtx): Correlation[] | null {
  const [corr, setCorr] = useState<Correlation[] | null>(null);
  const tableId = ctx.g.table?.id;
  const at = ctx.latest.analysedAt;
  useEffect(() => {
    if (!tableId) return;
    let active = true;
    correlations(tableId, at)
      .then((c) => active && setCorr(c))
      .catch(() => active && setCorr([]));
    return () => {
      active = false;
    };
  }, [tableId, at]);
  return corr;
}

export const RelatedSection: React.FC<{ ctx: ProfileCtx }> = ({ ctx }) => {
  const corr = useCorrelations(ctx);
  const groups: Array<[string, string]> = [['Pearson', 'Pearson r, numeric pairs (−1 to 1)'], ['NormMI', 'Normalised mutual information (0 to 1)']];
  return (
    <Section
      id="tprof-corr"
      title="Related columns"
      description={`The strongest relationships between pairs of columns, from the catalog's correlation record of the latest analysis${corr ? ` (${corr.length} pairs)` : ''}. Bars use a fixed 0–1 scale.`}
    >
      {corr === null && <p className="tstats__muted">Reading…</p>}
      {corr && corr.length === 0 && <p className="tprof-note">The analysis recorded no correlations.</p>}
      {corr && corr.length > 0 && (
        <div className="tprof-grid2">
          {groups.map(([stat, title]) => {
            const list = corr.filter((c) => (stat === 'Pearson' ? c.stat === 'Pearson' : c.stat !== 'Pearson')).sort((p, q) => Math.abs(q.score) - Math.abs(p.score)).slice(0, 8);
            return (
              <Section
                key={stat}
                id={`tprof-corr-${stat}`}
                level={4}
                title={title}
                copy={() => ({ header: ['Column', 'Column', 'Score', 'Statistic'], rows: list.map((c) => [c.a, c.b, c.score, c.stat]) })}
              >
                <Bars
                  wide
                  max={1}
                  label={title}
                  items={list.map((c) => ({
                    key: `${c.a}|${c.b}`,
                    label: <><ColBtn ctx={ctx} name={c.a} /> · <ColBtn ctx={ctx} name={c.b} /></>,
                    value: Math.min(1, Math.abs(c.score)),
                    text: <>{scoreText(c.score)}{stat === 'Pearson' && <span className="tstats__muted"> {c.score < 0 ? 'negative' : 'positive'}</span>}</>,
                    tip: `${c.a} and ${c.b}: ${stat === 'Pearson' ? 'Pearson r' : 'normalised mutual information'} = ${scoreText(c.score)}`,
                  }))}
                />
              </Section>
            );
          })}
        </div>
      )}
    </Section>
  );
};
