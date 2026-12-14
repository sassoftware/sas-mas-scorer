// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * "Save scored records": writes a traced batch to the stored records pair
 * in CAS (<base> and <base>_TRACE), under masks, drop rules and a keep-for
 * period that are kept beside the table (<base>_SETTINGS). A table that
 * exists brings its own rules; changing them here changes them for every
 * later writer.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Alert } from '../common/Alert';
import { useCasCatalog } from '../../hooks/useCasCatalog';
import {
  checkTarget,
  ColumnMismatchError,
  MAX_BASE_LENGTH,
  casLibRef,
  purgeOlder,
  readPolicy,
  writeStoredPair,
  type PairTarget,
  type WriteOutcome,
} from '../../api/traceStore';
import {
  defaultPolicy,
  retentionCutoff,
  type DropAction,
  type DropRule,
  type MaskRule,
  type RecordPolicy,
} from '../../utils/trace/recordPolicy';
import {
  buildStoredPair,
  columnTypeOf,
  newRunId,
  revisionOfSource,
  type StoredColumn,
  type StoredRecordInput,
} from '../../utils/trace/storedTable';
import { findTraceValue, isTraceLevelInputName, isTraceVariableName, parseTrace } from '../../utils/trace/contract';
import { loadTraceFlow } from '../../utils/trace/loadTrace';

interface SaveRecordsDialogProps {
  records: StoredRecordInput[];
  /** The decision revision the module was published from. */
  sourceURI: string;
  moduleName: string;
  inputs: ReadonlyArray<{ name: string; type?: string }>;
  outputs: ReadonlyArray<{ name: string; type?: string }>;
  onClose: () => void;
}

type MaskKind = MaskRule['kind'];

interface Variable {
  name: string;
  numeric: boolean;
  where: string;
}

const defaultBase = (moduleName: string): string => {
  const stem = moduleName.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]+/, '').slice(0, MAX_BASE_LENGTH - 4).replace(/_+$/, '');
  return stem ? `${stem}_REC`.toUpperCase() : 'SCORED_REC';
};

type Existing = { state: 'idle' | 'checking' } | { state: 'found'; policy: RecordPolicy } | { state: 'none' } | { state: 'error'; message: string };

export const SaveRecordsDialog: React.FC<SaveRecordsDialogProps> = ({ records, sourceURI, moduleName, inputs, outputs, onClose }) => {
  const [server, setServer] = useState('');
  const [caslib, setCaslib] = useState('');
  const [base, setBase] = useState(() => defaultBase(moduleName));
  const { servers, caslibs, loadingServers, loadingCaslibs, error: casError } = useCasCatalog(server);
  const [policy, setPolicy] = useState<RecordPolicy>(defaultPolicy);
  const [existing, setExisting] = useState<Existing>({ state: 'idle' });
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<(WriteOutcome & { withoutTrace: number; dropped: number; damaged: number; masked: string[] }) | null>(null);
  const [purged, setPurged] = useState<string | null>(null);

  useEffect(() => {
    if (!server && servers.length > 0) setServer(servers[0].name);
  }, [servers, server]);
  useEffect(() => {
    if (caslib || caslibs.length === 0) return;
    setCaslib(caslibs.find((c) => c.name.toUpperCase() === 'CASUSER')?.name ?? caslibs[0].name);
  }, [caslibs, caslib]);

  const target: PairTarget = useMemo(() => ({ server: server || undefined, caslib: casLibRef(caslib), base }), [server, caslib, base]);
  const targetProblem = caslib ? checkTarget(target) : null;

  // A table that exists brings its rules.
  useEffect(() => {
    if (!caslib || targetProblem) {
      setExisting({ state: 'idle' });
      return;
    }
    let active = true;
    setExisting({ state: 'checking' });
    const timer = setTimeout(() => {
      readPolicy(target)
        .then((p) => {
          if (!active) return;
          if (p) {
            setExisting({ state: 'found', policy: p });
            setPolicy(p);
          } else setExisting({ state: 'none' });
        })
        .catch((e) => active && setExisting({ state: 'error', message: e instanceof Error ? e.message : String(e) }));
    }, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [target, caslib, targetProblem]);

  // The variables a mask can apply to: inputs, outputs and watched values.
  const variables = useMemo<Variable[]>(() => {
    const out: Variable[] = [];
    const seen = new Set<string>();
    const add = (name: string, numeric: boolean, where: string) => {
      const key = name.toLowerCase();
      if (seen.has(key) || isTraceVariableName(name)) return;
      seen.add(key);
      out.push({ name, numeric, where });
    };
    inputs.forEach((v) => !isTraceLevelInputName(v.name) && add(v.name, columnTypeOf(v.type) === 'double', 'input'));
    outputs.forEach((v) => add(v.name, columnTypeOf(v.type) === 'double', 'output'));
    for (const r of records.slice(0, 500)) {
      const grid = r.outputs ? findTraceValue(r.outputs) : null;
      if (!grid) continue;
      for (const row of parseTrace(grid).rows) if (row.kind === 'value') add(row.id, row.num !== null, 'watched value');
    }
    return out;
  }, [inputs, outputs, records]);

  const setMask = (name: string, kind: MaskKind) => {
    const masks = { ...policy.masks };
    const key = name.toLowerCase();
    if (kind === 'keep') delete masks[key];
    else if (kind === 'band') masks[key] = { kind: 'band', width: 10 };
    else masks[key] = { kind };
    setPolicy({ ...policy, masks });
  };
  const setBandWidth = (name: string, width: number) => {
    if (!(width > 0)) return;
    setPolicy({ ...policy, masks: { ...policy.masks, [name.toLowerCase()]: { kind: 'band', width } } });
  };

  const ruleOf = <W extends DropRule['when']>(when: W) => policy.drop.find((d) => d.when === when) as Extract<DropRule, { when: W }> | undefined;
  const setRule = (when: DropRule['when'], rule: DropRule | null) =>
    setPolicy({ ...policy, drop: [...policy.drop.filter((d) => d.when !== when), ...(rule ? [rule] : [])] });

  const failedRule = ruleOf('failed');
  const flagRule = ruleOf('flag');
  const sampleRule = ruleOf('sample');

  const handleSave = useCallback(async () => {
    setBusy(true);
    setError(null);
    setPurged(null);
    try {
      setStatus('Reading the decision flow...');
      const graph = await loadTraceFlow(sourceURI).then((f) => f.graph).catch(() => null);
      setStatus('Applying the rules...');
      const now = Date.now();
      const col = (v: { name: string; type?: string }): StoredColumn => ({ name: v.name, type: columnTypeOf(v.type) });
      const pair = await buildStoredPair(
        records,
        {
          runId: newRunId(now),
          scoredAt: new Date(now).toISOString(),
          moduleName,
          decisionId: sourceURI.match(/^\/decisions\/flows\/([^/]+)/)?.[1] ?? '',
          ver: revisionOfSource(sourceURI),
          inputs: inputs.map(col),
          outputs: outputs.map(col),
          graph,
        },
        policy,
      );
      const result = await writeStoredPair(target, pair, policy, {
        cutoff: retentionCutoff(policy, now),
        save,
        onStatus: setStatus,
      });
      setOutcome({ ...result, ...pair.stats });
    } catch (e) {
      setError(e instanceof ColumnMismatchError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setStatus('');
    }
  }, [records, sourceURI, moduleName, inputs, outputs, policy, target, save]);

  const handlePurge = useCallback(async () => {
    const cutoff = retentionCutoff(policy, Date.now());
    if (!cutoff) return;
    setBusy(true);
    setError(null);
    try {
      const r = await purgeOlder(target, cutoff);
      setPurged(`Removed ${r.records.toLocaleString()} record${r.records === 1 ? '' : 's'} and ${r.trace.toLocaleString()} trace row${r.trace === 1 ? '' : 's'} scored before ${cutoff.slice(0, 10)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [policy, target]);

  const close = () => !busy && onClose();
  const canSave = !!caslib && !targetProblem && !busy && existing.state !== 'checking' && records.length > 0;
  const actionSelect = (id: string, value: DropAction, onChange: (a: DropAction) => void) => (
    <select id={id} className="sas-input save-records__inline" value={value} onChange={(e) => onChange(e.target.value as DropAction)} disabled={busy}>
      <option value="noTrace">store without the trace</option>
      <option value="drop">do not store</option>
    </select>
  );

  return (
    <Modal
      title="Save scored records"
      size="large"
      onClose={close}
      closeOnBackdropClick={!busy}
      footer={
        outcome ? (
          <Button variant="primary" onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={close} disabled={busy}>Cancel</Button>
            <Button variant="primary" onClick={handleSave} disabled={!canSave} loading={busy}>
              {existing.state === 'found' ? 'Append' : 'Save'}
            </Button>
          </>
        )
      }
    >
      {outcome ? (
        <div className="save-records__done">
          <Alert variant="success">
            {outcome.appended ? 'Appended' : 'Saved'} {outcome.records.toLocaleString()} record{outcome.records === 1 ? '' : 's'} to{' '}
            <code>{caslib}.{base}</code> and {outcome.traceRows.toLocaleString()} trace row{outcome.traceRows === 1 ? '' : 's'} to{' '}
            <code>{caslib}.{base}_TRACE</code>.
          </Alert>
          <ul className="save-records__facts">
            {outcome.withoutTrace > 0 && <li>{outcome.withoutTrace.toLocaleString()} stored without their trace by a drop rule.</li>}
            {outcome.dropped > 0 && <li>{outcome.dropped.toLocaleString()} not stored by a drop rule.</li>}
            {outcome.damaged > 0 && <li>{outcome.damaged.toLocaleString()} had a trace that could not be read; stored without trace rows.</li>}
            {outcome.masked.length > 0 && <li>Masked: {outcome.masked.join(', ')} (listed per record in <code>_masked</code>).</li>}
            {outcome.removed && (
              <li>
                Keep-for period: removed {outcome.removed.records.toLocaleString()} older record{outcome.removed.records === 1 ? '' : 's'} and{' '}
                {outcome.removed.trace.toLocaleString()} trace row{outcome.removed.trace === 1 ? '' : 's'}.
              </li>
            )}
            <li>
              {outcome.saved
                ? 'Saved to the library’s data source, so the tables survive a CAS restart.'
                : 'Kept in memory only: a CAS restart drops the tables unless they are saved.'}
            </li>
          </ul>
        </div>
      ) : (
        <div className="cas-upload-dialog__fields save-records">
          <p className="cas-upload-dialog__description">
            {records.length.toLocaleString()} scored record{records.length === 1 ? '' : 's'} go into two CAS tables: one row per record (inputs,
            outputs and the trace) and one row per trace row, joined by <code>_rec</code>. The rules below apply in the browser, before anything
            is sent.
          </p>

          <div className="save-records__target">
            <div className="cas-upload-dialog__field">
              <label className="cas-upload-dialog__label" htmlFor="save-rec-server">CAS server</label>
              {loadingServers ? (
                <span className="cas-upload-dialog__loading" role="status">Loading servers...</span>
              ) : (
                <select id="save-rec-server" className="sas-input" value={server} onChange={(e) => { setServer(e.target.value); setCaslib(''); }} disabled={busy}>
                  {servers.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                </select>
              )}
            </div>
            <div className="cas-upload-dialog__field">
              <label className="cas-upload-dialog__label" htmlFor="save-rec-caslib">Caslib</label>
              {loadingCaslibs ? (
                <span className="cas-upload-dialog__loading" role="status">Loading caslibs...</span>
              ) : (
                <select id="save-rec-caslib" className="sas-input" value={caslib} onChange={(e) => setCaslib(e.target.value)} disabled={busy || !server}>
                  {caslibs.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
              )}
            </div>
            <div className="cas-upload-dialog__field">
              <label className="cas-upload-dialog__label" htmlFor="save-rec-base">Table</label>
              <input
                id="save-rec-base"
                className="sas-input"
                value={base}
                maxLength={MAX_BASE_LENGTH}
                onChange={(e) => setBase(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))}
                disabled={busy}
                aria-describedby="save-rec-base-hint"
              />
            </div>
          </div>
          <p className="cas-upload-dialog__hint" id="save-rec-base-hint" role="status">
            {targetProblem
              ? targetProblem
              : existing.state === 'checking'
                ? 'Checking the table...'
                : existing.state === 'found'
                  ? `${base} exists: the records are appended, and the rules below are its own. Changing them changes them for every later writer.`
                  : existing.state === 'error'
                    ? `The table could not be checked: ${existing.message}`
                    : `New tables: ${base}, ${base}_TRACE and ${base}_SETTINGS (the rules).`}
          </p>

          <fieldset className="save-records__group">
            <legend>Masks</legend>
            <p className="cas-upload-dialog__hint">
              Applied to the inputs, the outputs and the trace&apos;s watched values alike. A hash keeps equal values equal (so a key still
              joins) but is a pseudonym, not anonymous: short or guessable values can be found again.
            </p>
            <div className="sas-table__wrapper save-records__masks">
              <table className="sas-table sas-table--compact">
                <thead className="sas-table__head">
                  <tr>
                    <th scope="col" className="sas-table__th">Variable</th>
                    <th scope="col" className="sas-table__th">From</th>
                    <th scope="col" className="sas-table__th">Stored as</th>
                  </tr>
                </thead>
                <tbody>
                  {variables.map((v) => {
                    const rule = policy.masks[v.name.toLowerCase()] ?? { kind: 'keep' as const };
                    const id = `save-rec-mask-${v.name}`;
                    return (
                      <tr key={v.name} className="sas-table__row">
                        <td className="sas-table__td"><label htmlFor={id}><code>{v.name}</code></label></td>
                        <td className="sas-table__td">{v.where}</td>
                        <td className="sas-table__td">
                          <select id={id} className="sas-input save-records__inline" value={rule.kind} onChange={(e) => setMask(v.name, e.target.value as MaskKind)} disabled={busy}>
                            <option value="keep">As it is</option>
                            {v.numeric && <option value="band">Banded</option>}
                            <option value="hash">Hashed</option>
                            <option value="omit">Left out</option>
                          </select>
                          {rule.kind === 'band' && (
                            <label className="save-records__band">
                              <span>to multiples of</span>
                              <input
                                type="number"
                                min={0.0001}
                                step="any"
                                className="sas-input save-records__number"
                                value={rule.width}
                                onChange={(e) => setBandWidth(v.name, Number(e.target.value))}
                                disabled={busy}
                                aria-label={`Band width for ${v.name}`}
                              />
                            </label>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <label className="cas-upload-dialog__checkbox-label">
              <input type="checkbox" checked={policy.reasons === 'omit'} onChange={(e) => setPolicy({ ...policy, reasons: e.target.checked ? 'omit' : 'keep' })} disabled={busy} />
              <span>Leave out the reasons and the figures of rules and branches</span>
            </label>
            {policy.reasons === 'keep' && Object.values(policy.masks).some((m) => m.kind !== 'keep') && (
              <p className="cas-upload-dialog__hint">
                Reasons and figures are kept as written: a rule whose reason or figure quotes a masked variable stores that value as it is.
              </p>
            )}
          </fieldset>

          <fieldset className="save-records__group">
            <legend>Drop rules</legend>
            <div className="save-records__rule">
              <label htmlFor="save-rec-failed">Failed calls:</label>
              <select
                id="save-rec-failed"
                className="sas-input save-records__inline"
                value={failedRule?.action ?? 'keep'}
                onChange={(e) => setRule('failed', e.target.value === 'keep' ? null : { when: 'failed', action: e.target.value as DropAction })}
                disabled={busy}
              >
                <option value="keep">store them</option>
                <option value="drop">do not store</option>
              </select>
            </div>
            <div className="save-records__rule">
              <label htmlFor="save-rec-flag">Test records, marked by the input</label>
              <select
                id="save-rec-flag"
                className="sas-input save-records__inline"
                value={flagRule?.column ?? ''}
                onChange={(e) => setRule('flag', e.target.value ? { when: 'flag', column: e.target.value, action: flagRule?.action ?? 'drop' } : null)}
                disabled={busy}
              >
                <option value="">(none)</option>
                {inputs.filter((v) => !isTraceLevelInputName(v.name)).map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
              </select>
              {flagRule && (
                <>
                  <span>:</span>
                  {actionSelect('save-rec-flag-action', flagRule.action, (a) => setRule('flag', { ...flagRule, action: a }))}
                </>
              )}
            </div>
            <div className="save-records__rule">
              <label htmlFor="save-rec-sample">Keep one record in</label>
              <input
                id="save-rec-sample"
                type="number"
                min={2}
                step={1}
                className="sas-input save-records__number"
                value={sampleRule?.every ?? ''}
                placeholder="all"
                onChange={(e) => {
                  const every = Math.floor(Number(e.target.value));
                  setRule('sample', every >= 2 ? { when: 'sample', every, action: sampleRule?.action ?? 'noTrace' } : null);
                }}
                disabled={busy}
              />
              {sampleRule && (
                <>
                  <span>; the others:</span>
                  {actionSelect('save-rec-sample-action', sampleRule.action, (a) => setRule('sample', { ...sampleRule, action: a }))}
                </>
              )}
            </div>
          </fieldset>

          <fieldset className="save-records__group">
            <legend>Keep for</legend>
            <div className="save-records__rule">
              <label htmlFor="save-rec-days">Remove rows scored more than</label>
              <input
                id="save-rec-days"
                type="number"
                min={1}
                step={1}
                className="sas-input save-records__number"
                value={policy.keepDays ?? ''}
                placeholder="never"
                onChange={(e) => {
                  const d = Math.floor(Number(e.target.value));
                  setPolicy({ ...policy, keepDays: d >= 1 ? d : null });
                }}
                disabled={busy}
              />
              <span>days ago, whenever the app writes.</span>
              {existing.state === 'found' && policy.keepDays && (
                <Button size="small" variant="secondary" onClick={handlePurge} disabled={busy}>Remove now</Button>
              )}
            </div>
            <p className="cas-upload-dialog__hint">No job runs in the background: a table nobody writes to is not cleaned.</p>
          </fieldset>

          <label className="cas-upload-dialog__checkbox-label">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} disabled={busy} />
            <span>Save the tables to the library&apos;s data source (otherwise they live in memory until CAS restarts)</span>
          </label>

          {purged && <Alert variant="success">{purged}</Alert>}
          {(error ?? casError) && <Alert variant="error">{error ?? casError}</Alert>}
          {busy && status && (
            <div className="cas-upload-dialog__status" role="status">
              <span className="sas-spinner" aria-hidden="true" />
              <span>{status}</span>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
