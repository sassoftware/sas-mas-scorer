// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * How a table's catalog record changed over time, as far as SAS MAS Scorer
 * recorded it. The catalog keeps only the last few versions of a record, so
 * this history starts at the first snapshot the app took and says so;
 * nothing earlier is shown or guessed. Recording is opt-in and goes to a CAS table the user
 * chooses the caslib of.
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button, Loading } from '../common';
import type { Governance } from '../../api/tables/catalog';
import {
  appendSnapshot, changesBetween, differsFrom, HISTORY_TABLE, historySettings, readHistory, saveHistorySettings,
  snapshotOf, type HistorySettings, type Snapshot,
} from '../../api/tables/history';
import { getCurrentUser } from '../../api/identities';
import { formatStat, formatWhen } from './format';
import { useCaslibNames } from './useCaslibNames';

// One sync per table and caslib at a time, shared by every view of it.
const syncing = new Map<string, Promise<Snapshot[]>>();

async function sync(caslib: string, key: string, g: Governance): Promise<Snapshot[]> {
  const user = await getCurrentUser().then((u) => u.id).catch(() => '');
  const snap = snapshotOf(key, user, g);
  const past = await readHistory(caslib, key);
  if (!snap || !differsFrom(past[past.length - 1], snap)) return past;
  await appendSnapshot(caslib, snap);
  return [...past, snap];
}

function syncOnce(caslib: string, key: string, g: Governance): Promise<Snapshot[]> {
  const id = `${caslib}|${key}`;
  let p = syncing.get(id);
  if (!p) {
    p = sync(caslib, key, g).finally(() => syncing.delete(id));
    syncing.set(id, p);
  }
  return p;
}

interface SparkProps {
  title: string;
  points: Array<{ at: number; value: number }>;
  unit?: string;
}

/** One measure over time: a 2px line, markers with their value on hover, first and latest as text. */
const Spark: React.FC<SparkProps> = ({ title, points, unit = '' }) => {
  const W = 240;
  const H = 64;
  const P = 8;
  const pts = points.filter((p) => Number.isFinite(p.value) && Number.isFinite(p.at));
  if (pts.length === 0) return null;
  const t0 = pts[0].at;
  const t1 = pts[pts.length - 1].at;
  const lo = Math.min(...pts.map((p) => p.value));
  const hi = Math.max(...pts.map((p) => p.value));
  const x = (t: number) => (t1 === t0 ? W / 2 : P + ((t - t0) / (t1 - t0)) * (W - 2 * P));
  const y = (v: number) => (hi === lo ? H / 2 : H - P - ((v - lo) / (hi - lo)) * (H - 2 * P));
  const last = pts[pts.length - 1];
  return (
    <figure className="thist__spark">
      <figcaption>
        <span className="thist__spark-title">{title}</span>
        <span className="thist__spark-value">{formatStat(last.value)}{unit}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`${title}: from ${formatStat(pts[0].value)}${unit} to ${formatStat(last.value)}${unit} over ${pts.length} snapshots`}>
        <line x1={P} x2={W - P} y1={H - P} y2={H - P} className="thist__axis" />
        {pts.length > 1 && <polyline className="thist__line" points={pts.map((p) => `${x(p.at)},${y(p.value)}`).join(' ')} />}
        {pts.map((p, i) => (
          <circle key={i} cx={x(p.at)} cy={y(p.value)} r={4} className="thist__dot">
            <title>{`${formatWhen(new Date(p.at).toISOString())}: ${formatStat(p.value)}${unit}`}</title>
          </circle>
        ))}
      </svg>
      <span className="thist__spark-range">
        {lo === hi ? 'unchanged' : `${formatStat(lo)}${unit} – ${formatStat(hi)}${unit}`}
      </span>
    </figure>
  );
};

interface Props {
  tableKey: string;
  governance: Governance;
}

export const HistorySection: React.FC<Props> = ({ tableKey, governance }) => {
  const formId = useId();
  const [settings, setSettings] = useState<HistorySettings>(historySettings);
  const [draft, setDraft] = useState<HistorySettings>(historySettings);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const libs = useCaslibNames(draft.caslib, !settings.enabled || editing);

  useEffect(() => {
    if (!settings.enabled || !governance.table) return;
    let active = true;
    setHistory(null);
    setError(null);
    syncOnce(settings.caslib, tableKey, governance)
      .then((h) => active && setHistory(h))
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [settings, tableKey, governance]);

  // What changed between snapshots: worked out when the history is read, not
  // on every render (typing a note re-renders this section).
  const changes = useMemo(
    () =>
      (history ?? [])
        .map((s, i, all) => ({ s, text: i === 0 ? ['First snapshot recorded'] : changesBetween(all[i - 1], s) }))
        .filter((c) => c.text.length > 0)
        .reverse(),
    [history],
  );

  const save = () => {
    const next = { enabled: draft.enabled, caslib: draft.caslib.trim().toUpperCase() || 'CASUSER' };
    saveHistorySettings(next);
    setSettings(next);
    setEditing(false);
  };

  const form = (
    <form
      className="thist__settings thist__settings--row"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="tview__check">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
        Record the history of the tables I open
      </label>
      <span className="thist__caslib-field">
        <label htmlFor={`${formId}-caslib`} className="tables-field-label">In caslib</label>
        <select
          id={`${formId}-caslib`}
          className="sas-input thist__caslib"
          value={draft.caslib.trim().toUpperCase() || 'CASUSER'}
          onChange={(e) => setDraft({ ...draft, caslib: e.target.value })}
          disabled={!draft.enabled}
          aria-describedby={`${formId}-hint`}
        >
          {libs.options.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </span>
      <span className="thist__settings-actions">
        <Button type="submit" size="small" variant="secondary">Save</Button>
        {editing && <Button type="button" size="small" variant="tertiary" onClick={() => { setDraft(settings); setEditing(false); }}>Cancel</Button>}
      </span>
      <p id={`${formId}-hint`} className="tables-field-hint thist__hint">
        Snapshots go to {(draft.caslib.trim() || 'CASUSER').toUpperCase()}.{HISTORY_TABLE}, saved so they outlive a CAS restart. CASUSER
        keeps a history only you see; a shared caslib makes it one the team adds to, and needs write access.
        {libs.loading && ' Loading caslibs…'}
        {libs.error && ` Could not list the caslibs: ${libs.error}`}
      </p>
    </form>
  );

  if (!settings.enabled || editing) {
    return (
      <div className="thist">
        <p className="thist__intro">
          The catalog keeps only the last few versions of a record, and reloads and edits use them up too. To follow rows, columns,
          completeness, column profiles, terms, tags and contacts for longer, SAS MAS Scorer can write a snapshot whenever it sees the
          record change. Nothing from before the first snapshot is added.
        </p>
        {form}
        {!editing && <p className="tstats__muted" role="status">Not recording.</p>}
      </div>
    );
  }

  if (!governance.table) return <p className="tstats__muted">The table is not in the catalog, so there is no history to record.</p>;

  const pts = (f: (s: Snapshot) => number) =>
    (history ?? []).map((s) => ({ at: Date.parse(s.snapshot_at), value: Number(f(s)) }));

  return (
    <div className="thist">
      <div className="thist__head">
        <p className="tstats__muted">
          {history && history.length > 0
            ? `History recorded by SAS MAS Scorer since ${formatWhen(history[0].snapshot_at)}, in ${settings.caslib}.${HISTORY_TABLE}. ${history.length} ${history.length === 1 ? 'snapshot' : 'snapshots'}.`
            : `Recording to ${settings.caslib}.${HISTORY_TABLE}.`}
        </p>
        <Button size="small" variant="tertiary" onClick={() => { setDraft(settings); setEditing(true); }}>Change…</Button>
      </div>
      {error && <Alert variant="error">The history could not be read or written: {error}</Alert>}
      {!history && !error && <Loading message="Reading the history…" size="small" />}
      {history && history.length < 2 && (
        <p className="tstats__muted">One snapshot so far. The charts appear once the catalog record changes (a new analysis, a term, a tag…).</p>
      )}
      {history && history.length >= 2 && (
        <div className="thist__sparks">
          <Spark title="Rows" points={pts((s) => s.row_count)} />
          <Spark title="Columns" points={pts((s) => s.column_count)} />
          <Spark title="Completeness" points={pts((s) => s.completeness)} unit="%" />
        </div>
      )}
      {history && changes.length > 0 && (
        <ol className="thist__changes">
          {changes.map(({ s, text }) => (
            <li key={s.snapshot_at}>
              <span className="thist__when">{formatWhen(s.snapshot_at)}{s.user_id ? ` · seen by ${s.user_id}` : ''}</span>
              <ul>{text.map((t) => <li key={t}>{t}</li>)}</ul>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

export default HistorySection;
