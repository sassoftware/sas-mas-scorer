// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * "Load traces from a table" on the decision flows list: reads traced
 * records from a CAS table and opens them on the decision they belong to, in
 * the same views as a batch. The decision and the revision that ran are read
 * from the table: the scorer's records table names them in its _decision and
 * _ver columns, and every trace starts with a decision row that names them.
 *
 * Only tables that can hold traces are offered: one CASL program in CAS
 * lists the caslib's loaded tables with the columns the layouts look for.
 * The scorer's own records table, an "Upload to CAS" results table and a UI
 * app's run log are mapped without questions; other tables name their trace
 * column here.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Alert } from '../common/Alert';
import { useCasCatalog } from '../../hooks/useCasCatalog';
import { getCasTables } from '../../api/cas';
import { getDecision, getDecisionRevisionLabels } from '../../api/decisions';
import {
  countValues, fetchTableRows, readTableColumns, scanCaslibTables,
  type ScannedTable, type TableRef, type ValueCount,
} from '../../api/traceTable';
import {
  detectLayout, mappedColumns, rowToRecord, traceDecisionOf, traceLayoutOf,
  type ColumnMapping, type TableColumn, type TableLayout,
} from '../../utils/trace/tableLayout';
import { saveTraceBatch, type TraceBatchRecord } from '../../utils/trace/playerStore';

interface TraceTableLoaderProps {
  /** The decisions to choose from when the traces do not name theirs. */
  flows: ReadonlyArray<{ id: string; name: string }>;
  onLoaded: (decisionId: string, batchKey: string) => void;
  onClose: () => void;
}

const LAYOUT_TEXT: Record<TableLayout, string> = {
  pair: 'A records table saved by MAS Scorer: the trace, the inputs, the outputs, the decision and the version that ran are read as they are.',
  upload: 'Batch results sent with Upload to CAS: the trace is the Output_decisionTrace column.',
  runlog: 'A UI app run log: the trace is read from the outputs JSON of each run.',
  other: 'Choose the column with the trace (the serialized decisionTrace DataGrid). The other columns are read as inputs.',
};

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const DEFAULT_CAP = 50_000;
/** Rows whose traces are read to find the decision, when no column names it. */
const SAMPLE = 200;

interface FoundDecision {
  id: string;
  count: number;
  /** Versions seen in the traces (decisions read from the traces only). */
  versions: ValueCount[];
}

type DecisionSource = 'column' | 'traces' | 'none';

const tally = (counts: Map<string, number>): ValueCount[] =>
  [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);

export const TraceTableLoader: React.FC<TraceTableLoaderProps> = ({ flows, onLoaded, onClose }) => {
  const [server, setServer] = useState('');
  const [caslib, setCaslib] = useState('');
  const { servers, caslibs, loadingServers, loadingCaslibs, error: casError } = useCasCatalog(server);
  const [scan, setScan] = useState<{ tables: ScannedTable[]; partial: boolean } | null>(null);
  /** The scan failed: every table of the caslib is listed, unchecked. */
  const [unchecked, setUnchecked] = useState<string[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [table, setTable] = useState('');
  const [columns, setColumns] = useState<TableColumn[] | null>(null);
  const [layout, setLayout] = useState<TableLayout | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [decisions, setDecisions] = useState<{ source: DecisionSource; list: FoundDecision[]; sampled: number } | null>(null);
  const [decisionId, setDecisionId] = useState('');
  const [names, setNames] = useState<Map<string, string | null>>(new Map());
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
    if (!server && servers.length > 0) setServer(servers[0].name);
  }, [servers, server]);

  // The personal caslib first, where Save scored records puts tables by default.
  useEffect(() => {
    if (caslib || caslibs.length === 0) return;
    const own = caslibs.find((c) => /^CASUSER(\(.*\))?$/i.test(c.name));
    if (own) setCaslib(own.name);
  }, [caslibs, caslib]);

  const ref: TableRef | null = useMemo(() => (caslib && table ? { server: server || undefined, caslib, name: table } : null), [server, caslib, table]);

  // The caslib's loaded tables, with the columns that tell whether they can hold traces.
  useEffect(() => {
    setScan(null);
    setUnchecked(null);
    setTable('');
    if (!server || !caslib) return;
    let active = true;
    scanCaslibTables(server, caslib)
      .then((r) => active && setScan(r))
      .catch(() => {
        getCasTables(server, caslib, 0, 1000)
          .then((r) => active && setUnchecked(r.items.map((t) => t.name)))
          .catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
      });
    return () => { active = false; };
  }, [server, caslib]);

  const traceTables = useMemo(() => (scan ? scan.tables.filter((t) => traceLayoutOf(t.columns) !== null) : []), [scan]);
  const tableChoices: string[] = scan ? (showAll ? scan.tables : traceTables).map((t) => t.name) : (unchecked ?? []);
  const listing = !!scan || !!unchecked;

  // Columns and layout of the table, and the runs it holds.
  useEffect(() => {
    setColumns(null);
    setLayout(null);
    setMapping(null);
    setRuns(null);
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
      if (d.layout === 'pair' && cols.some((c) => c.name.toLowerCase() === '_run')) {
        const r = await countValues(ref, '_run');
        if (active) setRuns(r.values);
      }
    })().catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => { active = false; };
  }, [ref]);

  // The decisions the table holds: from its _decision column, or from the
  // decision row the traces of its first rows start with.
  const decisionKey = mapping ? `${mapping.decision ?? ''}|${mapping.trace}|${mapping.outputsJson}` : '';
  useEffect(() => {
    setDecisions(null);
    setDecisionId('');
    if (!ref || !mapping || (!mapping.decision && !mapping.trace)) return;
    let active = true;
    const m = mapping;
    (async () => {
      if (m.decision) {
        const v = await countValues(ref, m.decision);
        if (!active) return;
        const list = v.values.filter((x) => x.value).map((x) => ({ id: x.value, count: x.count, versions: [] }));
        setDecisions({ source: list.length > 0 ? 'column' : 'none', list, sampled: 0 });
        setDecisionId(list[0]?.id ?? '');
        return;
      }
      const vars = [m.trace, ...(m.inputsJson ? [m.inputsJson] : [])];
      const { rows } = await fetchTableRows(ref, { vars, cap: SAMPLE });
      if (!active) return;
      const byDecision = new Map<string, { count: number; versions: Map<string, number> }>();
      rows.forEach((row, i) => {
        const rec = rowToRecord(row, { ...m, inputs: [], outputs: [] }, i + 1).record;
        const named = rec ? traceDecisionOf(rec) : null;
        if (!named) return;
        const entry = byDecision.get(named.id) ?? { count: 0, versions: new Map<string, number>() };
        entry.count++;
        entry.versions.set(named.ver, (entry.versions.get(named.ver) ?? 0) + 1);
        byDecision.set(named.id, entry);
      });
      const list = [...byDecision]
        .map(([id, e]) => ({ id, count: e.count, versions: tally(e.versions) }))
        .sort((a, b) => b.count - a.count);
      setDecisions({ source: list.length > 0 ? 'traces' : 'none', list, sampled: rows.length });
      setDecisionId(list[0]?.id ?? '');
    })().catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => { active = false; };
  }, [ref, decisionKey]); // eslint-disable-line react-hooks/exhaustive-deps -- read again only when the columns that name the decision change

  // The names of the decisions found; null when the server has no such decision.
  useEffect(() => {
    if (!decisions) return;
    let active = true;
    const missing = decisions.list.slice(0, 20).filter((d) => !names.has(d.id));
    if (missing.length === 0) return;
    Promise.all(
      missing.map((d) => {
        const known = flows.find((f) => f.id === d.id);
        if (known) return Promise.resolve([d.id, known.name] as const);
        return getDecision(d.id).then((f) => [d.id, f.name] as const, () => [d.id, null] as const);
      }),
    ).then((found) => {
      if (active) setNames((prev) => new Map([...prev, ...found]));
    });
    return () => { active = false; };
  }, [decisions, flows]); // eslint-disable-line react-hooks/exhaustive-deps -- names already read are kept

  // The revisions of the decision chosen, to name the versions.
  useEffect(() => {
    setRevisionLabels(new Map());
    if (!decisionId) return;
    let active = true;
    getDecisionRevisionLabels(decisionId)
      .then((m) => active && setRevisionLabels(m))
      .catch(() => undefined); // the IDs are shown instead
    return () => { active = false; };
  }, [decisionId]);
  const versionText = (v: string): string =>
    !v ? '(none)' : revisionLabels.has(v) ? `revision ${revisionLabels.get(v)}` : `${v} (not a revision of this decision)`;

  // The versions of the decision chosen: counted in CAS from the _ver column,
  // or as seen in the traces read.
  const chosen = decisions?.list.find((d) => d.id === decisionId) ?? null;
  const byColumn = decisions?.source === 'column';
  useEffect(() => {
    setVersions(null);
    setVersion('');
    if (!ref || !mapping || !decisionId) return;
    if (!mapping.ver) {
      const seen = (chosen?.versions ?? []).filter((v) => v.value);
      setVersions(seen.length > 0 ? seen : null);
      setVersion(seen[0]?.value ?? '');
      return;
    }
    let active = true;
    countValues(ref, mapping.ver, byColumn && mapping.decision ? `${mapping.decision} = ${quote(decisionId)}` : undefined)
      .then((v) => {
        if (!active) return;
        setVersions(v.values);
        setVersion(v.values[0]?.value ?? '');
      })
      .catch((e) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => { active = false; };
  }, [ref, mapping, decisionId, chosen, byColumn]);

  const whereClause = useMemo(() => {
    const parts: string[] = [];
    if (byColumn && mapping?.decision && decisionId) parts.push(`${mapping.decision} = ${quote(decisionId)}`);
    if (mapping?.ver && version) parts.push(`${mapping.ver} = ${quote(version)}`);
    if (run) parts.push(`_run = ${quote(run)}`);
    if (where.trim()) parts.push(`(${where.trim()})`);
    return parts.join(' and ');
  }, [mapping, byColumn, decisionId, version, run, where]);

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

  const decisionName = decisionId ? names.get(decisionId) : undefined;
  const unknownDecision = decisions?.source !== 'none' && decisionName === null;

  const handleLoad = useCallback(async () => {
    if (!ref || !mapping?.trace || !decisionId) return;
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
      // Decisions named only in the traces are picked out here, row by row.
      const byTrace = decisions?.source === 'traces';
      const records: TraceBatchRecord[] = [];
      let damaged = 0;
      let other = 0;
      rows.forEach((row, i) => {
        const m = rowToRecord(row, mapping, i + 1);
        if (m.damaged || !m.record) {
          damaged++;
          return;
        }
        if (byTrace) {
          const named = traceDecisionOf(m.record);
          if (!named || named.id !== decisionId || (version && named.ver !== version)) {
            other++;
            return;
          }
        }
        records.push(m.record);
      });
      if (records.length === 0) {
        setError(
          damaged > 0 && other === 0
            ? `None of the ${damaged.toLocaleString()} rows read had a trace that could be read.`
            : other > 0
              ? `None of the ${rows.length.toLocaleString()} rows read has a trace of this decision version.`
              : 'The filter leaves no rows.',
        );
        return;
      }
      const source =
        `${caslib}.${table}: ${rows.length.toLocaleString()} of ${total.toLocaleString()} row${total === 1 ? '' : 's'} read` +
        `${stopped ? ' (stopped)' : rows.length < total ? ` (the cap is ${cap.toLocaleString()})` : ''}` +
        `${other > 0 ? `, ${other.toLocaleString()} of another decision or version left out` : ''}` +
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
      onLoaded(decisionId, key);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }, [ref, mapping, whereClause, cap, caslib, table, version, decisionId, decisions, onLoaded]);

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
          <Button variant="primary" onClick={handleLoad} disabled={!mapping?.trace || !decisionId || unknownDecision || busy} loading={busy}>Load</Button>
        </>
      }
    >
      <div className="cas-upload-dialog__fields save-records">
        <p className="cas-upload-dialog__description">
          Reads traced records from a CAS table and opens them on the decision they belong to, like a batch: the flow
          of records, the Sankey views, the funnel and the rule coverage. The decision and the version that ran are
          read from the table.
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
            <select id="ttl-table" className="sas-input" value={table} onChange={(e) => setTable(e.target.value)} disabled={busy || !listing} aria-describedby="ttl-table-hint">
              <option value="">{caslib && !listing ? 'Looking for tables with traces...' : tableChoices.length === 0 && listing ? 'No tables to choose' : 'Choose…'}</option>
              {tableChoices.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>
        {caslib && listing && (
          <div className="ttl-tables">
            <p className="cas-upload-dialog__hint" id="ttl-table-hint" role="status">
              {scan
                ? showAll
                  ? `All ${scan.tables.length.toLocaleString()} loaded table${scan.tables.length === 1 ? '' : 's'} of ${caslib} are listed; ${traceTables.length.toLocaleString()} of them have a column a trace can be read from.`
                  : traceTables.length === 0
                    ? `None of the ${scan.tables.length.toLocaleString()} loaded table${scan.tables.length === 1 ? '' : 's'} of ${caslib} has a column a trace can be read from.`
                    : `Only tables with a column a trace can be read from are listed: ${traceTables.length.toLocaleString()} of the ${scan.tables.length.toLocaleString()} loaded table${scan.tables.length === 1 ? '' : 's'} of ${caslib}.`
                : `The tables of ${caslib} could not be checked for a trace column, so all of them are listed.`}
              {scan?.partial && ' Only the first 300 tables were checked.'}
            </p>
            {scan && (
              <label className="cas-upload-dialog__checkbox-label">
                <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} disabled={busy} />
                Show all loaded tables
              </label>
            )}
          </div>
        )}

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

            {decisions && (
              <div className="cas-upload-dialog__field">
                <label className="cas-upload-dialog__label" htmlFor="ttl-decision">Decision</label>
                {decisions.source === 'none' ? (
                  <select id="ttl-decision" className="sas-input" value={decisionId} onChange={(e) => setDecisionId(e.target.value)} disabled={busy}>
                    <option value="">Choose…</option>
                    {flows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                ) : (
                  <select id="ttl-decision" className="sas-input" value={decisionId} onChange={(e) => setDecisionId(e.target.value)} disabled={busy || decisions.list.length < 2}>
                    {decisions.list.map((d) => {
                      const name = names.get(d.id);
                      return (
                        <option key={d.id} value={d.id}>
                          {name === undefined ? d.id : name === null ? `${d.id} (not a decision on this server)` : name}: {d.count.toLocaleString()} record{d.count === 1 ? '' : 's'}
                        </option>
                      );
                    })}
                  </select>
                )}
                <span className="cas-upload-dialog__hint">
                  {decisions.source === 'column'
                    ? 'Named by the _decision column.'
                    : decisions.source === 'traces'
                      ? `Named by the decision row the traces start with, read from the first ${decisions.sampled.toLocaleString()} row${decisions.sampled === 1 ? '' : 's'}; rows of another decision or version are left out when loading.`
                      : 'The traces do not name their decision: choose the one they come from.'}
                </span>
                {unknownDecision && (
                  <Alert variant="warning">
                    The table names a decision this server does not have, so its records cannot be drawn. It may come from another
                    SAS Viya, or the decision was deleted.
                  </Alert>
                )}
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
            {decisionId && !version && (
              <p className="cas-upload-dialog__hint">
                The table does not name the version that ran: the records are drawn on the current revision of the decision.
                Paths of another version may not fit.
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

export default TraceTableLoader;
