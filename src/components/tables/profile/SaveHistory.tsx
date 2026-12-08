// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Saves the profile history (one row per analysis and column, plus a table
 * row per analysis) as a CAS table, written as the signed-in user, or
 * downloads it as CSV. The history can then be charted in SAS Visual
 * Analytics, or kept longer than the catalog keeps its versions. Replacing
 * an existing table is asked for first.
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button, Modal } from '../../common';
import { casAction, listCaslibs, listCasServers } from '../../../api/tables/casViewer';
import { SAS_NAME } from '../../../api/casSession';
import { exportColumns, exportRows, saveExportTable, tableNameProblem, toExportCsv } from '../../../api/tables/profileExport';
import { saveTextFile } from '../../../utils/download';
import { formatStat, formatWhen } from '../format';
import type { ProfileCtx } from './context';

const SUFFIX = '_PROFILE_HISTORY';

/** <TABLE>_PROFILE_HISTORY, or <TABLE>_HIST when that does not fit SAS's 32 characters. */
const defaultName = (table: string) => {
  const base = table.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
  return (base.length + SUFFIX.length <= 32 ? `${base}${SUFFIX}` : `${base.slice(0, 27)}_HIST`).toUpperCase();
};

export const SaveHistory: React.FC<{ ctx: ProfileCtx; onClose: () => void }> = ({ ctx, onClose }) => {
  const id = useId();
  const { table, cat, g } = ctx;
  const [caslib, setCaslib] = useState('CASUSER');
  const [name, setName] = useState(() => defaultName(table.name));
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [caslibs, setCaslibs] = useState<string[] | null>(null);
  const [libError, setLibError] = useState<string | null>(null);

  // The server's caslibs; CASUSER(<user>) shows as CASUSER, which every user can write to.
  useEffect(() => {
    let live = true;
    listCasServers()
      .then((servers) => (servers[0] ? listCaslibs(servers[0].name) : []))
      .then((libs) => { if (live) setCaslibs(libs.map((l) => l.name).filter((n) => SAS_NAME.test(n))); })
      .catch((e) => { if (live) setLibError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, []);
  const libOptions = [...new Set(['CASUSER', ...(caslibs ?? []), caslib])];

  const path = table.provider === 'cas' ? `${table.caslib}.${table.name}` : `${table.libref}.${table.name}`;
  const cols = useMemo(() => exportColumns(), []);
  const rows = useMemo(() => exportRows(path, cat.analyses, cat.versions, g, cat.classes), [path, cat.analyses, cat.versions, g, cat.classes]);
  const problem = tableNameProblem(name.trim()) ?? (!caslib.trim() ? 'Give a caslib.' : null);
  // What a row is about first (the table path is the same in every row).
  const FIRST = ['ANALYSED_AT', 'SOURCE', 'COLUMN_NAME', 'COLUMN_LABEL', 'CLASSIFICATION', 'INFORMATION_PRIVACY', 'COMPLETENESS_PERCENT', 'MISSING_COUNT', 'CARDINALITY_COUNT'];
  const preview = [...cols.filter((c) => FIRST.includes(c.name)).sort((p, q) => FIRST.indexOf(p.name) - FIRST.indexOf(q.name)), ...cols.filter((c) => !FIRST.includes(c.name))].slice(0, 16);

  const save = async (confirmed: boolean) => {
    setError(null);
    setDone(null);
    setBusy(true);
    try {
      const lib = caslib.trim();
      const nm = name.trim();
      const srv = (await listCasServers())[0]?.name;
      if (!srv) throw new Error('No CAS server is available.');
      const exists = Number((await casAction(srv, 'table.tableExists', { caslib: lib, name: nm }))?.results?.exists ?? 0) > 0;
      if (exists && !replace) throw new Error(`${lib}.${nm} already exists. Tick “Replace it if it exists” or choose another name.`);
      if (exists && !confirmed) {
        setConfirm(true);
        return;
      }
      setConfirm(false);
      await saveExportTable(lib, nm, cols, rows, replace);
      setDone(`Saved ${formatStat(rows.length)} rows as ${lib}.${nm}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const download = () => saveTextFile(toExportCsv(cols, rows), `${name.trim() || 'PROFILE_HISTORY'}.csv`, 'text/csv;charset=utf-8');

  return (
    <Modal
      size="wide"
      title="Save profile history as a CAS table"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={download}><span aria-hidden="true">⤓ </span>Download as CSV</Button>
          <Button variant="tertiary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</Button>
          <Button onClick={() => void save(false)} loading={busy} disabled={!!problem || rows.length === 0}>Save</Button>
        </>
      }
    >
      <p className="tprof-note">
        One row per analysis and column, plus one table row per analysis (COLUMN_NAME _TABLE_). Chart it in SAS Visual Analytics, or keep it longer than the
        catalog keeps its versions. It is written as you, to the caslib you choose.
      </p>
      <div className="tprof-form">
        <label className="tprof-field" htmlFor={`${id}-lib`}>
          <span>Caslib</span>
          <select
            id={`${id}-lib`}
            className="sas-input"
            value={caslib}
            aria-describedby={`${id}-lib-help`}
            onChange={(e) => { setCaslib(e.target.value); setConfirm(false); setDone(null); }}
          >
            {libOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <span id={`${id}-lib-help`} className={libError ? 'tgov__error' : 'tprof-note'}>
            {libError ? `Could not list the caslibs: ${libError}` : caslibs ? 'You need write access to it.' : 'Loading caslibs…'}
          </span>
        </label>
        <label className="tprof-field tprof-field--grow" htmlFor={`${id}-name`}>
          <span>Table name</span>
          <input
            id={`${id}-name`}
            className="sas-input"
            value={name}
            aria-invalid={!!tableNameProblem(name.trim())}
            aria-describedby={`${id}-name-help`}
            onChange={(e) => setName(e.target.value)}
          />
          <span id={`${id}-name-help`} className={tableNameProblem(name.trim()) ? 'tgov__error' : 'tprof-note'}>
            {tableNameProblem(name.trim()) ?? 'Up to 32 letters, digits or underscores.'}
          </span>
        </label>
      </div>
      <label className="tview__check tprof-replace">
        <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace it if it exists
      </label>
      {confirm && (
        <Alert variant="warning" title={`${caslib.trim()}.${name.trim()} already exists.`}>
          Saving replaces it for everyone who uses it.{' '}
          <Button size="small" variant="danger" onClick={() => void save(true)} loading={busy}>Replace it</Button>{' '}
          <Button size="small" variant="tertiary" onClick={() => setConfirm(false)}>Keep it</Button>
        </Alert>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {done && <Alert variant="success">{done}</Alert>}
      <h3 className="tprof-sub__title">
        Preview <span className="tprof-badge tprof-badge--muted">{formatStat(rows.length)} rows × {cols.length} columns</span>
      </h3>
      <p className="tprof-note">
        {cat.analyses.length} {cat.analyses.length === 1 ? 'analysis' : 'analyses'} × (1 table row + one row per column). Classification, terms and notes
        are the current ones; the catalog does not keep them per analysis. First 8 rows, first {preview.length} columns:
      </p>
      <div className="tprof-scroll">
        <table className="tprof-table tprof-preview">
          <caption className="sr-only">Preview of the history table</caption>
          <thead>
            <tr>
              {preview.map((c) => <th key={c.name} scope="col" title={c.label}>{c.name}</th>)}
              <th scope="col"><span aria-hidden="true">…</span><span className="sr-only">more columns</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 8).map((r, i) => (
              <tr key={i}>
                {preview.map((c) => {
                  const v = r[c.name];
                  return (
                    <td key={c.name} className={typeof v === 'number' ? 'tprof-num' : undefined} title={v === null || v === undefined ? '' : String(v)}>
                      {v === null || v === undefined ? '' : c.name === 'ANALYSED_AT' ? formatWhen(String(v)) : typeof v === 'number' ? formatStat(v) : String(v)}
                    </td>
                  );
                })}
                <td>…</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="tprof-details">
        <summary>All {cols.length} column names</summary>
        <p className="tprof-mono tprof-small tprof-wrap">{cols.map((c) => c.name).join(', ')}</p>
      </details>
    </Modal>
  );
};
