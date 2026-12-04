// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * "Load traces from a table" on the flow page: reads traced records from a
 * CAS table and opens them in the same views as a batch. The scorer's own
 * records table, an "Upload to CAS" results table and a UI app's run log
 * are mapped without questions; other tables name their trace column here.
 * A table with records of several decision versions is read one version at
 * a time, each on its own revision.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Alert } from '../common/Alert';
import { useCasCatalog } from '../../hooks/useCasCatalog';
import { getCasTables, type CasTableInfo } from '../../api/cas';
import { getDecisionRevisionLabels } from '../../api/decisions';
import { countValues, fetchTableRows, readTableColumns, type TableRef, type ValueCount } from '../../api/traceTable';
import { detectLayout, mappedColumns, rowToRecord, type ColumnMapping, type TableColumn, type TableLayout } from '../../utils/trace/tableLayout';
import { saveTraceBatch, type TraceBatchRecord } from '../../utils/trace/playerStore';

interface TraceTableLoaderProps {
  decisionId: string;
  /** The revision shown on the page, used for tables that do not name the version that ran. */
  shownRevisionLabel: string;
  onLoaded: (batchKey: string) => void;
  onClose: () => void;
}

const LAYOUT_TEXT: Record<TableLayout, string> = {
  pair: 'A records table saved by MAS Scorer: the trace, the inputs, the outputs and the version that ran are read as they are.',
  upload: 'Batch results sent with Upload to CAS: the trace is the Output_decisionTrace column.',
  runlog: 'A UI app run log: the trace is read from the outputs JSON of each run.',
  other: 'Choose the column with the trace (the serialized decisionTrace DataGrid). The other columns are read as inputs.',
};

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const DEFAULT_CAP = 50_000;

export const TraceTableLoader: React.FC<TraceTableLoaderProps> = ({ decisionId, shownRevisionLabel, onLoaded, onClose }) => {
  const [server, setServer] = useState('');
  const [caslib, setCaslib] = useState('');
  const { servers, caslibs, loadingServers, loadingCaslibs, error: casError } = useCasCatalog(server);
  const [tables, setTables] = useState<CasTableInfo[] | null>(null);
  const [table, setTable] = useState('');
  const [columns, setColumns] = useState<TableColumn[] | null>(null);
  const [layout, setLayout] = useState<TableLayout | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [versions, setVersions] = useState<ValueCount[] | null>(null);
  const [version, setVersion] = useState('');
  const [runs, setRuns] = useState<ValueCount[] | null>(null);
  const [run, setRun] = useState('');
  const [where, setWhere] = useState('');
  const [cap, setCap] = useState(DEFAULT_CAP);
  const [paths, setPaths] = useState<{ values: ValueCount[]; rows: number } | null>(null);
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [revisionLabels, setRevisionLabels] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    let active = true;
    getDecisionRevisionLabels(decisionId)
      .then((m) => active && setRevisionLabels(m))
      .catch(() => undefined); // the IDs are shown instead
    return () => { active = false; };
  }, [decisionId]);
  const versionText = (v: string): string =>
    !v ? '(none)' : revisionLabels.has(v) ? `revision ${revisionLabels.get(v)}` : `${v} (not a revision of this decision)`;

  useEffect(() => {
    if (!server && servers.length > 0) setServer(servers[0].name);
  }, [servers, server]);

  // The personal caslib first, where Save scored records puts tables by default.
  useEffect(() => {
    if (caslib || caslibs.length === 0) return;
    const own = caslibs.find((c) => /^CASUSER(\(.*\))?$/i.test(c.name));
    if (own) setCaslib(own.name);
  }, [caslibs, caslib]);

  const ref: TableRef | null = useMemo(() => (caslib && table ? { server: server || undefined, caslib, name: table } : null), [server, caslib, table]);

  // Tables of the caslib.
  useEffect(() => {
    setTables(null);
    setTable('');
    if (!server || !caslib) return;
    let active = true;
    getCasTables(server, caslib, 0, 1000)
      .then((r) => active && setTables(r.items))
      .catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => { active = false; };
  }, [server, caslib]);

  // Columns and layout of the table, then the versions and runs it holds.
  useEffect(() => {
    setColumns(null);
    setLayout(null);
    setMapping(null);
    setVersions(null);
    setRuns(null);
    setVersion('');
    setRun('');
    setPaths(null);
    if (!ref) return;
    let active = true;
    setError(null);
    (async () => {
      const cols = await readTableColumns(ref);
      if (!active) return;
      const d = detectLayout(cols);
      setColumns(cols);
      setLayout(d.layout);
      setMapping(d.mapping);
      if (d.mapping.ver) {
        const v = await countValues(ref, d.mapping.ver);
        if (!active) return;
        setVersions(v.values);
        setVersion(v.values[0]?.value ?? '');
      }
      if (d.layout === 'pair' && cols.some((c) => c.name.toLowerCase() === '_run')) {
        const r = await countValues(ref, '_run');
        if (active) setRuns(r.values);
      }
    })().catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => { active = false; };
  }, [ref]);

  const whereClause = useMemo(() => {
    const parts: string[] = [];
    if (mapping?.ver && version) parts.push(`${mapping.ver} = ${quote(version)}`);
    if (run) parts.push(`_run = ${quote(run)}`);
    if (where.trim()) parts.push(`(${where.trim()})`);
    return parts.join(' and ');
  }, [mapping, version, run, where]);

  // Path counts in CAS, for the filter as it stands.
  useEffect(() => {
    setPaths(null);
    if (!ref || !mapping?.path) return;
    let active = true;
    const timer = setTimeout(() => {
      countValues(ref, mapping.path!, whereClause || undefined)
        .then((p) => active && setPaths(p))
        .catch(() => active && setPaths(null));
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [ref, mapping, whereClause]);

  const handleLoad = useCallback(async () => {
    if (!ref || !mapping?.trace) return;
    setBusy(true);
    setError(null);
    setProgress(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const { rows, total, stopped } = await fetchTableRows(ref, {
        vars: mappedColumns(mapping),
        where: whereClause || undefined,
        sortBy: mapping.time ?? mapping.key,
        cap,
        signal: controller.signal,
        onProgress: setProgress,
      });
      const records: TraceBatchRecord[] = [];
      let damaged = 0;
      rows.forEach((row, i) => {
        const m = rowToRecord(row, mapping, i + 1);
        if (m.damaged || !m.record) damaged++;
        else records.push(m.record);
      });
      if (records.length === 0) {
        setError(damaged > 0 ? `None of the ${damaged.toLocaleString()} rows read had a trace that could be read.` : 'The filter leaves no rows.');
        return;
      }
      const source =
        `${caslib}.${table}: ${rows.length.toLocaleString()} of ${total.toLocaleString()} row${total === 1 ? '' : 's'} read` +
        `${stopped ? ' (stopped)' : rows.length < total ? ` (the cap is ${cap.toLocaleString()})` : ''}` +
        `${damaged > 0 ? `, ${damaged.toLocaleString()} with a damaged trace skipped` : ''}`;
      const key = saveTraceBatch({
        sourceURI: version ? `/decisions/flows/${decisionId}/revisions/${version}` : `/decisions/flows/${decisionId}`,
        decisionId,
        moduleName: table,
        fromTable: true,
        at: Date.now(),
        source,
        records,
      });
      onLoaded(key);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }, [ref, mapping, whereClause, cap, caslib, table, version, decisionId, onLoaded]);

  const traceChoices = (columns ?? []).filter((c) => c.type === 'varchar');
  const top = paths?.values[0];

  return (
    <Modal
      title="Load traces from a table"
      size="large"
      onClose={() => !busy && onClose()}
      closeOnBackdropClick={!busy}
      footer={
        <>
          <Button variant="tertiary" onClick={() => (busy ? abortRef.current?.abort() : onClose())}>{busy ? 'Stop' : 'Cancel'}</Button>
          <Button variant="primary" onClick={handleLoad} disabled={!mapping?.trace || busy} loading={busy}>Load</Button>
        </>
      }
    >
      <div className="cas-upload-dialog__fields save-records">
        <p className="cas-upload-dialog__description">
          Reads traced records from a CAS table and shows them on this decision like a batch: the flow of records, the
          Sankey views, the funnel and the rule coverage.
        </p>
        <div className="save-records__target">
          <div className="cas-upload-dialog__field">
            <label className="cas-upload-dialog__label" htmlFor="ttl-server">CAS server</label>
            {loadingServers ? <span role="status">Loading servers...</span> : (
              <select id="ttl-server" className="sas-input" value={server} onChange={(e) => { setServer(e.target.value); setCaslib(''); }} disabled={busy}>
                {servers.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
              </select>
            )}
          </div>
          <div className="cas-upload-dialog__field">
            <label className="cas-upload-dialog__label" htmlFor="ttl-caslib">Caslib</label>
            {loadingCaslibs ? <span role="status">Loading caslibs...</span> : (
              <select id="ttl-caslib" className="sas-input" value={caslib} onChange={(e) => setCaslib(e.target.value)} disabled={busy || !server}>
                <option value="">Choose…</option>
                {caslibs.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            )}
          </div>
          <div className="cas-upload-dialog__field">
            <label className="cas-upload-dialog__label" htmlFor="ttl-table">Table</label>
            <select id="ttl-table" className="sas-input" value={table} onChange={(e) => setTable(e.target.value)} disabled={busy || !tables}>
              <option value="">{caslib && !tables ? 'Loading tables...' : 'Choose…'}</option>
              {(tables ?? []).map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
            </select>
          </div>
        </div>

        {layout && mapping && (
          <>
            <p className="cas-upload-dialog__hint" role="status">{LAYOUT_TEXT[layout]}</p>
            {layout === 'other' && (
              <div className="save-records__target">
                <div className="cas-upload-dialog__field">
                  <label className="cas-upload-dialog__label" htmlFor="ttl-trace">Trace column</label>
                  <select
                    id="ttl-trace"
                    className="sas-input"
                    value={mapping.trace}
                    onChange={(e) => setMapping({ ...mapping, trace: e.target.value, inputs: (columns ?? []).filter((c) => c.name !== e.target.value && c.name !== mapping.key).map((c) => ({ column: c.name, name: c.name })) })}
                    disabled={busy}
                  >
                    <option value="">Choose…</option>
                    {traceChoices.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                </div>
                <div className="cas-upload-dialog__field">
                  <label className="cas-upload-dialog__label" htmlFor="ttl-key">Record key (optional)</label>
                  <select
                    id="ttl-key"
                    className="sas-input"
                    value={mapping.key ?? ''}
                    onChange={(e) => setMapping({ ...mapping, key: e.target.value || null })}
                    disabled={busy}
                  >
                    <option value="">Row number</option>
                    {(columns ?? []).filter((c) => c.name !== mapping.trace).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                </div>
                <div className="cas-upload-dialog__field">
                  <label className="cas-upload-dialog__label" htmlFor="ttl-time">Order by (optional)</label>
                  <select
                    id="ttl-time"
                    className="sas-input"
                    value={mapping.time ?? ''}
                    onChange={(e) => setMapping({ ...mapping, time: e.target.value || null })}
                    disabled={busy}
                  >
                    <option value="">Table order</option>
                    {(columns ?? []).filter((c) => c.name !== mapping.trace).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                </div>
              </div>
            )}

            {versions && versions.length > 0 && (
              <div className="cas-upload-dialog__field">
                <label className="cas-upload-dialog__label" htmlFor="ttl-ver">Decision version</label>
                <select id="ttl-ver" className="sas-input" value={version} onChange={(e) => setVersion(e.target.value)} disabled={busy}>
                  {versions.map((v) => (
                    <option key={v.value} value={v.value}>{versionText(v.value)}: {v.count.toLocaleString()} record{v.count === 1 ? '' : 's'}</option>
                  ))}
                </select>
                <span className="cas-upload-dialog__hint">
                  {versions.length > 1
                    ? 'The table holds records of several versions. Each version is read on its own and drawn on the revision that ran.'
                    : 'The records are drawn on the revision that ran.'}
                </span>
              </div>
            )}
            {!mapping.ver && (
              <p className="cas-upload-dialog__hint">
                The table does not name the version that ran: the records are drawn on the revision shown ({shownRevisionLabel}). Paths of
                another version may not fit.
              </p>
            )}
            {runs && runs.length > 1 && (
              <div className="cas-upload-dialog__field">
                <label className="cas-upload-dialog__label" htmlFor="ttl-run">Run</label>
                <select id="ttl-run" className="sas-input" value={run} onChange={(e) => setRun(e.target.value)} disabled={busy}>
                  <option value="">All runs</option>
                  {runs.map((r) => <option key={r.value} value={r.value}>{r.value}: {r.count.toLocaleString()} record{r.count === 1 ? '' : 's'}</option>)}
                </select>
              </div>
            )}
            <div className="save-records__target">
              <div className="cas-upload-dialog__field">
                <label className="cas-upload-dialog__label" htmlFor="ttl-where">Filter (optional CAS WHERE expression)</label>
                <input id="ttl-where" className="sas-input" value={where} onChange={(e) => setWhere(e.target.value)} placeholder="e.g. _status = 'ok'" spellCheck={false} disabled={busy} />
              </div>
              <div className="cas-upload-dialog__field">
                <label className="cas-upload-dialog__label" htmlFor="ttl-cap">Rows to read at most</label>
                <input id="ttl-cap" type="number" min={1} step={1000} className="sas-input" value={cap} onChange={(e) => setCap(Math.max(1, Math.floor(Number(e.target.value)) || DEFAULT_CAP))} disabled={busy} />
              </div>
            </div>
            {paths && paths.rows > 0 && (
              <p className="cas-upload-dialog__hint" role="status">
                Counted in CAS over all {paths.rows.toLocaleString()} matching record{paths.rows === 1 ? '' : 's'}: {paths.values.length.toLocaleString()}{' '}
                distinct path{paths.values.length === 1 ? '' : 's'}
                {top ? `; the most common is taken by ${top.count.toLocaleString()} (${Math.round((top.count / paths.rows) * 100)}%)` : ''}.
                {paths.rows > cap ? ` The views will rest on the first ${cap.toLocaleString()} rows read.` : ''}
              </p>
            )}
          </>
        )}

        {progress && (
          <div className="cas-upload-dialog__status" role="status">
            {busy && <span className="sas-spinner" aria-hidden="true" />}
            <span>{progress.loaded.toLocaleString()} of {Math.min(progress.total, cap).toLocaleString()} rows read</span>
          </div>
        )}
        {(error ?? casError) && <Alert variant="error">{error ?? casError}</Alert>}
      </div>
    </Modal>
  );
};
