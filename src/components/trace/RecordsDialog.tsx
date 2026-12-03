// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState } from 'react';
import { Button, Modal } from '../common';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import { findTraceValue, isTraceVariableName, parseTrace } from '../../utils/trace/contract';
import { replayTrace, type FlowGraph } from '../../utils/trace/replay';
import { reasonText } from '../../utils/trace/explain';
import { outcomeValue, type RecordSelection } from './TracePopulation';

interface RecordsDialogProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  selection: RecordSelection;
  /** Play one record; `list` is the list shown, for previous and next in the player. */
  onPlay: (record: number, list: number[], nodeId: string | null) => void;
  onClose: () => void;
}

const PAGE = 50;
/** Output columns shown beside the path. */
const MAX_OUTPUT_COLUMNS = 4;

const pct = (n: number, total: number): string =>
  total > 0 ? `${n === total ? 100 : Math.min(99.9, Math.round((n / total) * 1000) / 10)}%` : '0%';

/** The records a selection stands for, in record order, and a title for them. */
export function resolveSelection(
  sel: RecordSelection,
  batch: TraceBatch,
  agg: TraceAggregate,
  graph: FlowGraph,
): { title: string; records: number[]; nodeId: string | null } {
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.data.label ?? id;
  switch (sel.kind) {
    case 'node':
      return { title: label(sel.nodeId), records: agg.nodeRecords.get(sel.nodeId) ?? [], nodeId: sel.nodeId };
    case 'edge': {
      const e = graph.edges.find((x) => x.id === sel.edgeId);
      const title = e ? `${label(e.source)} → ${label(e.target)}${e.label ? ` (${String(e.label)})` : ''}` : sel.edgeId;
      return { title, records: agg.edgeRecords.get(sel.edgeId) ?? [], nodeId: e?.target ?? null };
    }
    case 'path':
      if (sel.index < 0) {
        return { title: 'All traced records', records: agg.pathOf.flatMap((p, i) => (p >= 0 ? [i] : [])), nodeId: null };
      }
      return { title: `Path: ${agg.paths[sel.index]?.label ?? ''}`, records: agg.paths[sel.index]?.records ?? [], nodeId: null };
    case 'rule': {
      const f = agg.ruleFires.get(sel.key);
      const node = graph.nodes.find((n) => n.data.step?.ruleset?.id.toLowerCase() === f?.ruleSetId.toLowerCase());
      return { title: `Rule ${f?.rule ?? ''}${node ? ` in ${node.data.label}` : ''}`, records: f?.records ?? [], nodeId: node?.id ?? null };
    }
    case 'outcome':
      return {
        title: `${sel.variable} = ${sel.value}`,
        records: batch.records.flatMap((r, i) =>
          outcomeValue(r.outputs?.find((o) => o.name === sel.variable)?.value) === sel.value && r.outputs ? [i] : [],
        ),
        nodeId: null,
      };
    case 'untraced':
      return { title: 'Records without a trace', records: agg.untraced, nodeId: null };
    case 'records':
      return { title: sel.title, records: sel.records, nodeId: sel.nodeId };
  }
}

/**
 * The records behind a count: one row per record with its path and outputs
 * and, for a node, what the record did there. Selecting a record plays it.
 */
export const RecordsDialog: React.FC<RecordsDialogProps> = ({ batch, aggregate, graph, selection, onPlay, onClose }) => {
  const { title, records, nodeId } = useMemo(
    () => resolveSelection(selection, batch, aggregate, graph),
    [selection, batch, aggregate, graph],
  );

  // A node with several ways out splits its records by the edge they took.
  const splits = useMemo(() => {
    if (!nodeId || selection.kind !== 'node') return [];
    return graph.edges
      .filter((e) => e.source === nodeId)
      .map((e) => {
        const on = new Set(aggregate.edgeRecords.get(e.id) ?? []);
        const target = graph.nodes.find((n) => n.id === e.target)?.data.label ?? e.target;
        return { id: e.id, label: e.label ? String(e.label) : target, records: records.filter((r) => on.has(r)) };
      })
      .filter((s) => s.records.length > 0);
  }, [nodeId, selection.kind, graph, aggregate, records]);
  const [split, setSplit] = useState<string | null>(null);
  const list = useMemo(
    () => (split ? (splits.find((s) => s.id === split)?.records ?? records) : records),
    [split, splits, records],
  );
  const [shown, setShown] = useState(PAGE);

  const outputNames = useMemo(() => {
    const names: string[] = [];
    for (const r of batch.records) {
      for (const o of r.outputs ?? []) {
        if (!isTraceVariableName(o.name) && !names.includes(o.name) && !Array.isArray(o.value)) names.push(o.name);
      }
      if (names.length >= MAX_OUTPUT_COLUMNS) break;
    }
    return names.slice(0, MAX_OUTPUT_COLUMNS);
  }, [batch]);

  // What each shown record did at the node: replayed for the visible rows only.
  const here = useMemo(() => {
    const out = new Map<number, string>();
    if (!nodeId) return out;
    for (const i of list.slice(0, shown)) {
      const value = batch.records[i]?.outputs ? findTraceValue(batch.records[i].outputs!) : null;
      if (!value) continue;
      const step = replayTrace(graph, parseTrace(value).rows).steps.find((s) => s.nodeId === nodeId);
      if (!step) continue;
      const parts: string[] = [];
      if (step.ruleset?.row) {
        parts.push(
          step.ruleset.rules.length === 0
            ? 'no rule fired'
            : step.ruleset.rules.map((r) => (reasonText(r) ? `${r.id} — ${reasonText(r)}` : r.id)).join('; '),
        );
      }
      if (step.branch) parts.push(/^default$/i.test(step.branch.row.ref ?? '') ? 'default' : step.branch.edgeLabel);
      for (const v of step.values) parts.push(`${v.id} = ${v.num ?? (v.chr !== null ? `'${v.chr}'` : 'missing')}`);
      out.set(i, parts.join(' · '));
    }
    return out;
  }, [nodeId, list, shown, batch, graph]);

  const playable = selection.kind !== 'untraced';
  const pathText = (i: number) => {
    const p = aggregate.pathOf[i];
    return p >= 0 ? aggregate.paths[p].label : batch.records[i]?.error ? `Failed: ${batch.records[i].error}` : 'No trace';
  };

  return (
    <Modal
      title={`${title} — ${records.length.toLocaleString()} record${records.length === 1 ? '' : 's'}, ${pct(records.length, aggregate.total)}`}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <span className="trace-records__note">{playable ? 'Select a row number to play the record on the flow.' : ''}</span>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {splits.length > 1 && (
        <div className="trace-pop__chips" role="group" aria-label="Split by the way out">
          <button type="button" className="trace-pop__chip" aria-pressed={split === null} onClick={() => setSplit(null)}>
            <span className="trace-pop__chip-label">All</span>
            <span className="trace-pop__chip-count">{records.length.toLocaleString()}</span>
          </button>
          {splits.map((s) => (
            <button key={s.id} type="button" className="trace-pop__chip" aria-pressed={split === s.id} onClick={() => setSplit(s.id)}>
              <span className="trace-pop__chip-label">{s.label}</span>
              <span className="trace-pop__chip-count">{s.records.length.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}
      <div className="sas-table__wrapper trace-records__table">
        <table className="sas-table">
          <thead className="sas-table__head">
            <tr>
              <th className="sas-table__th">Row</th>
              {here.size > 0 && <th className="sas-table__th">Here</th>}
              {outputNames.map((n) => (
                <th key={n} className="sas-table__th">
                  {n}
                </th>
              ))}
              <th className="sas-table__th">Path</th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, shown).map((i) => {
              const rec = batch.records[i];
              return (
                <tr key={i} className="sas-table__row">
                  <td className="sas-table__td">
                    {playable ? (
                      <button
                        type="button"
                        className="trace-pop__link"
                        aria-label={`Play row ${rec.row}`}
                        onClick={() => onPlay(i, list, nodeId)}
                      >
                        {rec.row}
                      </button>
                    ) : (
                      rec.row
                    )}
                  </td>
                  {here.size > 0 && <td className="sas-table__td">{here.get(i) ?? ''}</td>}
                  {outputNames.map((n) => (
                    <td key={n} className="sas-table__td trace-records__value">
                      {rec.outputs ? outcomeValue(rec.outputs.find((o) => o.name === n)?.value) : ''}
                    </td>
                  ))}
                  <td className="sas-table__td trace-records__path">{pathText(i)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length > shown && (
        <Button variant="secondary" size="small" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, list.length - shown)} more of {(list.length - shown).toLocaleString()}
        </Button>
      )}
    </Modal>
  );
};

export default RecordsDialog;
