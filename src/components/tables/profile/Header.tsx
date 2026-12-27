// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The top of the Profile view. By default it names the latest analysis and
 * says whether the table changed since ("Up to date" or "Table changed since
 * analysis"); comparing is opt-in. In compare mode it names the two versions
 * and offers the compact version list, the full versions table and a way
 * back.
 */

import React, { useId } from 'react';
import { Alert, Button } from '../../common';
import { num } from '../../../api/tables/profile';
import { formatStat, formatWhen } from '../format';
import type { ProfileCtx } from './context';
import { SourceBadge } from './bits';
import { versionName, type VersionRow } from './model';
import type { AnalysisRun } from '../useAnalysisRun';
import { AnalysisButton, AnalysisStatus } from '../analysisBits';

const KIND: Record<VersionRow['what'], string> = { analysis: 'Analysis', reload: 'Reload', edit: 'Edit', first: 'First version' };

/** "Version 7 · 8 Dec 10:00 · Edit · 2,000 × 29 · Needs review" for the compact list. */
export const versionOption = (v: VersionRow, current: VersionRow | null) =>
  `${versionName(v, current)} · ${formatWhen(v.time)} · ${KIND[v.what]} · ${formatStat(v.rowCount)} × ${formatStat(v.columnCount)}`;

export const kindLabel = (v: VersionRow) => KIND[v.what];

const Freshness: React.FC<{ stale: boolean }> = ({ stale }) =>
  stale ? (
    <span className="tprof-badge tprof-badge--warn"><span aria-hidden="true">⚠ </span>Table changed since analysis</span>
  ) : (
    <span className="tprof-badge tprof-badge--ok"><span aria-hidden="true">✓ </span>Up to date</span>
  );

export const Header: React.FC<{
  ctx: ProfileCtx;
  onCompare: (versionId: string | null) => void;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  analysis: AnalysisRun;
  onSave: () => void;
}> = ({ ctx, onCompare, pickerOpen, onTogglePicker, analysis, onSave }) => {
  const id = useId();
  const { latest, g, rows, current, compare } = ctx;
  const stale = !!g.stale;

  if (!compare) {
    return (
      <div className="tprof-top">
        <div className="tprof-top__info">
          <h3 className="tprof-top__title">Profile</h3>
          <p className="tprof-top__line">
            Latest analysis <strong>{formatWhen(latest.analysedAt)}</strong> <SourceBadge source={latest.source} />
            <span>· {formatStat(num(latest.table.rowCount))} rows × {formatStat(num(latest.table.columnCount))} columns</span>
            <Freshness stale={stale} />
          </p>
        </div>
        <div className="tprof-top__actions">
          <Button
            variant="secondary"
            size="small"
            disabled={rows.length < 2}
            title={rows.length < 2 ? 'The catalog keeps only one version of this table so far.' : undefined}
            onClick={() => onCompare(null)}
          >
            <span aria-hidden="true">⇄ </span>Compare with an earlier version…
          </Button>
          <AnalysisButton run={analysis} again variant="tertiary" />
          <Button variant="tertiary" size="small" onClick={onSave}>
            Save history as CAS table…
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="tprof-top tprof-top--compare">
      <div className="tprof-top__info">
        <h3 className="tprof-top__title">Profile · comparing two versions</h3>
        <p className="tprof-top__line">
          <span>{versionName(compare, current)}, {formatWhen(compare.time)}</span>
          <span aria-hidden="true">→</span>
          <span className="sr-only">compared with</span>
          <span><strong>{current ? versionName(current, current) : 'Current'}</strong>, {formatWhen(current?.time)}</span>
          <Freshness stale={stale} />
        </p>
      </div>
      <div className="tprof-top__actions">
        <label className="tprof-field" htmlFor={`${id}-cmp`}>
          <span>Compare with</span>
          <select id={`${id}-cmp`} className="sas-input" value={compare.id} onChange={(e) => onCompare(e.target.value)}>
            {rows.slice(1).map((v) => (
              <option key={v.id} value={v.id}>{versionOption(v, current)}</option>
            ))}
          </select>
        </label>
        <Button variant="tertiary" size="small" aria-expanded={pickerOpen} onClick={onTogglePicker}>
          {pickerOpen ? 'Hide versions' : 'Show versions'}
        </Button>
        <Button variant="tertiary" size="small" onClick={onSave}>
          Save history…
        </Button>
        <Button variant="secondary" size="small" onClick={() => onCompare('')}>
          <span aria-hidden="true">✕ </span>Close comparison
        </Button>
      </div>
    </div>
  );
};

/** Notes under the header: the table changed after the analysis; only one analysis on record; earlier analyses still loading. */
export const HeaderAlerts: React.FC<{ ctx: ProfileCtx; analysis: AnalysisRun }> = ({ ctx, analysis }) => {
  const { g, latest, cat, rows } = ctx;
  const modified = String(g.table?.attributes?.dateModified ?? '');
  return (
    <>
      {g.stale && (
        <Alert variant="warning" title="The table changed after its latest analysis.">
          {modified ? `Table modified ${formatWhen(modified)}; ` : ''}analysed {formatWhen(latest.analysedAt)}. The profile describes the table as it was at
          the analysis.{' '}
          {analysis.canRun && !analysis.running && (
            <button type="button" className="tables-link" onClick={analysis.start}>Run a new analysis</button>
          )}
        </Alert>
      )}
      <AnalysisStatus run={analysis} />
      {cat.loading && <p className="tstats__muted" role="status">Reading earlier versions and classifications…</p>}
      {cat.error && <Alert variant="warning">Earlier versions could not be read: {cat.error}</Alert>}
      {!cat.loading && cat.analyses.length === 1 && (
        <Alert variant="info" title="Only one analysis on record.">
          There is no earlier profile to compare the metrics with.
          {rows.length > 1 ? ` The record has ${rows.length} versions, so review status and description changes can still be compared.` : ''} Each new
          analysis adds history; Save history as CAS table keeps your own copy.
        </Alert>
      )}
    </>
  );
};
