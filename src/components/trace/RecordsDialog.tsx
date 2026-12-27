// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useDeferredValue, useId, useMemo, useState } from 'react';
import { Button, ClampedText, Modal } from '../common';
import { NODE_TYPE_LABELS } from '../../flow/constants';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch } from '../../utils/trace/playerStore';
import { findTraceValue, isTraceVariableName, parseTrace } from '../../utils/trace/contract';
import { replayTrace, traceNodeLabel, type FlowGraph } from '../../utils/trace/replay';
import { reasonText } from '../../utils/trace/explain';
import { saveTextFile, safeFilename } from '../../utils/download';
import { toCsv } from '../../utils/scrInputs';
import { outcomeValue, type RecordSelection } from './TracePopulation';
import CompareWithRest from './CompareWithRest';

interface RecordsDialogProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  graph: FlowGraph;
  selection: RecordSelection;
  /** Play one record; `list` is the list shown, for previous and next in the player. */
  onPlay: (record: number, list: number[], nodeId: string | null) => void;
  /** Save the ticked records as scenarios; absent when the batch does not know its module. */
  onSaveScenarios?: (records: number[]) => void;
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
  const label = (id: string) => { const n = graph.nodes.find((x) => x.id === id); return n ? traceNodeLabel(n.data) : id; };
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
      return { title: `Rule ${f?.rule ?? ''}${node ? ` in ${traceNodeLabel(node.data)}` : ''}`, records: f?.records ?? [], nodeId: node?.id ?? null };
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

const collator = new Intl.Collator(undefined, { numeric: true });

/** Records by a key: numbers by size, anything else as text; equal keys in record order. */
export function sortRecords(records: readonly number[], key: (record: number) => string | number, dir: 1 | -1): number[] {
  // Each key is read once: a list can hold tens of thousands of records.
  const keyed = records.map((i) => {
    const value = key(i);
    return { i, value, text: String(value) };
  });
  keyed.sort((a, b) => {
    const c = typeof a.value === 'number' && typeof b.value === 'number' ? a.value - b.value : collator.compare(a.text, b.text);
    return c * dir || a.i - b.i;
  });
  return keyed.map((k) => k.i);
}

type SortKey = { by: 'row' | 'path' | `out:${string}`; dir: 1 | -1 };

/**
 * The records behind a count: one row per record with its path and outputs
 * and, when the list belongs to a node, what the record did there. Chips
 * narrow the list (by the way out, or by the rule that fired); rows can be
 * searched, sorted, ticked to download or save as scenarios, and played.
 */
export const RecordsDialog: React.FC<RecordsDialogProps> = ({ batch, aggregate, graph, selection, onPlay, onSaveScenarios, onClose }) => {
  const searchId = useId();
  const tabsId = useId();
  const [tab, setTab] = useState<'records' | 'compare'>('records');
  const { title, records, nodeId } = useMemo(
    () => resolveSelection(selection, batch, aggregate, graph),
    [selection, batch, aggregate, graph],
  );
  const node = nodeId ? graph.nodes.find((n) => n.id === nodeId) : undefined;

  // Chips: at a rule set, the rule that fired there; at a node with several ways out, the way taken.
  const chips = useMemo(() => {
    if (!nodeId) return [];
    if (node?.data.nodeType === 'ruleset') {
      const byRule = new Map<string, { id: string; label: string; records: number[] }>();
      const none: number[] = [];
      for (const i of records) {
        const visit = aggregate.visitsOf[i]?.find((v) => v.nodeId === nodeId);
        if (!visit?.ruleSetTraced) continue;
        if (visit.rules.length === 0) none.push(i);
        for (const r of new Set(visit.rules.map((x) => x.id))) {
          const k = r.toLowerCase();
          const c = byRule.get(k) ?? byRule.set(k, { id: `rule:${k}`, label: r, records: [] }).get(k)!;
          c.records.push(i);
        }
      }
      const list = [...byRule.values()].sort((a, b) => b.records.length - a.records.length);
      if (none.length > 0) list.push({ id: 'rule:-', label: 'No rule fired', records: none });
      return list;
    }
    return graph.edges
      .filter((e) => e.source === nodeId)
      .map((e) => {
        const on = new Set(aggregate.edgeRecords.get(e.id) ?? []);
        const tn = graph.nodes.find((n) => n.id === e.target);
        const target = tn ? traceNodeLabel(tn.data) : e.target;
        return { id: e.id, label: e.label ? String(e.label) : target, records: records.filter((r) => on.has(r)) };
      })
      .filter((s) => s.records.length > 0);
  }, [nodeId, node, graph, aggregate, records]);
  const [chip, setChip] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // Typing stays responsive on a long list; matching follows.
  const deferredQuery = useDeferredValue(query);
  const [sort, setSort] = useState<SortKey>({ by: 'row', dir: 1 });
  const [shown, setShown] = useState(PAGE);
  const [ticked, setTicked] = useState<Set<number>>(new Set());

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

  const pathText = (i: number) => {
    const p = aggregate.pathOf[i];
    return p >= 0 ? aggregate.paths[p].label : batch.records[i]?.error ? `Failed: ${batch.records[i].error}` : 'No trace';
  };
  const outText = (i: number, name: string) => {
    const rec = batch.records[i];
    return rec.outputs ? outcomeValue(rec.outputs.find((o) => o.name === name)?.value) : '';
  };

  // The records the chip shows, search aside: also the group compared with the rest.
  const group = useMemo(() => (chip ? (chips.find((c) => c.id === chip)?.records ?? records) : records), [chip, chips, records]);
  const sorted = useMemo(() => {
    const key = (i: number): string | number => {
      if (sort.by === 'row') return batch.records[i].row;
      if (sort.by === 'path') return pathText(i);
      const v = batch.records[i].outputs?.find((o) => o.name === sort.by.slice(4))?.value;
      return typeof v === 'number' ? v : outcomeValue(v);
    };
    return sortRecords(group, key, sort.dir);
    // pathText reads only batch and aggregate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, sort, batch, aggregate]);
  const list = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((i) => {
      if (String(batch.records[i].row) === q) return true;
      if (pathText(i).toLowerCase().includes(q)) return true;
      return outputNames.some((n) => outText(i, n).toLowerCase().includes(q));
    });
    // pathText and outText read only batch and aggregate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorted, deferredQuery, batch, aggregate, outputNames]);
  const page = useMemo(() => list.slice(0, shown), [list, shown]);

  // What each shown record did at the node: replayed for the visible rows only.
  const here = useMemo(() => {
    const out = new Map<number, string>();
    if (!nodeId) return out;
    for (const i of page) {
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
  }, [nodeId, page, batch, graph]);

  const playable = selection.kind !== 'untraced';
  const tickable = list.filter((i) => batch.records[i].outputs);
  const allTicked = tickable.length > 0 && tickable.every((i) => ticked.has(i));
  const toggle = (i: number) =>
    setTicked((t) => {
      const next = new Set(t);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const sortBy = (by: SortKey['by']) => setSort((s) => ({ by, dir: s.by === by ? (s.dir === 1 ? -1 : 1) : 1 }));
  const header = (by: SortKey['by'], text: string) => (
    <th className="sas-table__th" aria-sort={sort.by === by ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="trace-records__sort" onClick={() => sortBy(by)}>
        {text}
        <span aria-hidden="true">{sort.by === by ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</span>
      </button>
    </th>
  );

  const download = () => {
    const chosen = ticked.size > 0 ? list.filter((i) => ticked.has(i)) : list;
    const inputs = [...new Set(chosen.flatMap((i) => Object.keys(batch.records[i].inputs ?? {})))];
    const outputs = [
      ...new Set(chosen.flatMap((i) => (batch.records[i].outputs ?? []).map((o) => o.name).filter((n) => !isTraceVariableName(n)))),
    ];
    const outColumn = (n: string) => (inputs.includes(n) ? `out_${n}` : n);
    const columns = ['Row', ...inputs, ...outputs.map(outColumn), 'Path'];
    const rows = chosen.map((i) => {
      const rec = batch.records[i];
      const row: Record<string, unknown> = { Row: rec.row, Path: pathText(i) };
      for (const n of inputs) row[n] = rec.inputs?.[n];
      for (const n of outputs) row[outColumn(n)] = rec.outputs?.find((o) => o.name === n)?.value;
      return row;
    });
    saveTextFile(toCsv(columns, rows), `${safeFilename(`${batch.moduleName}-${title}`)}.csv`, 'text/csv;charset=utf-8');
  };

  return (
    <Modal
      title={`${title} — ${records.length.toLocaleString()} record${records.length === 1 ? '' : 's'}, ${pct(records.length, aggregate.total)}`}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <span className="trace-records__note">
            {ticked.size > 0 ? `${ticked.size.toLocaleString()} ticked.` : ''}
          </span>
          <Button variant="secondary" onClick={download}>
            Download CSV ({(ticked.size > 0 ? ticked.size : list.length).toLocaleString()})
          </Button>
          {onSaveScenarios && (
            <Button
              variant="secondary"
              disabled={ticked.size === 0}
              onClick={() => onSaveScenarios(list.filter((i) => ticked.has(i)))}
              title={ticked.size === 0 ? 'Tick the records to save' : undefined}
            >
              Save as scenarios{ticked.size > 0 ? ` (${ticked.size.toLocaleString()})` : ''}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {node && <p className="trace-pop__muted">{NODE_TYPE_LABELS[node.data.nodeType] ?? node.data.nodeType}</p>}
      <div className="trace-records__tools">
        {chips.length > 1 && (
          <div
            className="trace-pop__chips"
            role="group"
            aria-label={node?.data.nodeType === 'ruleset' ? 'Split by the rule that fired' : 'Split by the way out'}
          >
            <button
              type="button"
              className="trace-pop__chip"
              aria-pressed={chip === null}
              onClick={() => {
                setChip(null);
                setShown(PAGE);
              }}
            >
              <span className="trace-pop__chip-label">All</span>
              <span className="trace-pop__chip-count">{records.length.toLocaleString()}</span>
            </button>
            {chips.map((s) => (
              <button
                key={s.id}
                type="button"
                className="trace-pop__chip"
                aria-pressed={chip === s.id}
                onClick={() => {
                  setChip(s.id);
                  setShown(PAGE);
                }}
              >
                <span className="trace-pop__chip-label">{s.label}</span>
                <span className="trace-pop__chip-count">{s.records.length.toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
        {tab === 'records' && (
          <label className="trace-pop__field" htmlFor={searchId}>
            <span>Search</span>
            <input
              id={searchId}
              type="search"
              className="sas-input"
              value={query}
              placeholder="Row, value or path"
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(PAGE);
              }}
            />
          </label>
        )}
        {/* Always there: a live region added together with its text may not be announced. */}
        {tab === 'records' && (
          <span className="trace-pop__muted trace-records__matches" role="status">
            {query && `${list.length.toLocaleString()} match${list.length === 1 ? '' : 'es'}`}
          </span>
        )}
      </div>
      <div className="segtree-tabs" role="tablist" aria-label="Rows or comparison">
        {(
          [
            ['records', 'Records'],
            ['compare', 'Compare with the rest'],
          ] as const
        ).map(([id, text]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${tabsId}-${id}`}
            aria-selected={tab === id}
            aria-controls={`${tabsId}-panel`}
            tabIndex={tab === id ? 0 : -1}
            className={`segtree-tabs__tab${tab === id ? ' segtree-tabs__tab--on' : ''}`}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              const next = tab === 'records' ? 'compare' : 'records';
              setTab(next);
              document.getElementById(`${tabsId}-${next}`)?.focus();
            }}
          >
            {text}
          </button>
        ))}
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`}>
        {tab === 'compare' ? (
          <CompareWithRest batch={batch} aggregate={aggregate} group={group} nodeId={nodeId} />
        ) : (
          <>
            {playable && (
              <p className="trace-records__intro">
                <span className="trace-records__play-icon" aria-hidden="true">▶</span>{' '}
                Select a row number to play that row: the player steps it through the decision one step at a time,
                and moves to the previous and next row of this list.
              </p>
            )}
            <div className="sas-table__wrapper trace-records__table">
              <table className="sas-table">
                <thead className="sas-table__head">
                  <tr>
                    <th className="sas-table__th trace-records__tick">
                      <input
                        type="checkbox"
                        aria-label={allTicked ? 'Untick all records in the list' : 'Tick all records in the list'}
                        checked={allTicked}
                        disabled={tickable.length === 0}
                        onChange={() => setTicked(allTicked ? new Set() : new Set(tickable))}
                      />
                    </th>
                    {header('row', 'Row')}
                    {here.size > 0 && <th className="sas-table__th">Here</th>}
                    {outputNames.map((n) => (
                      <React.Fragment key={n}>{header(`out:${n}`, n)}</React.Fragment>
                    ))}
                    {header('path', 'Path')}
                  </tr>
                </thead>
                <tbody>
                  {page.map((i) => {
                    const rec = batch.records[i];
                    return (
                      <tr key={i} className="sas-table__row">
                        <td className="sas-table__td trace-records__tick">
                          {rec.outputs && (
                            <input type="checkbox" aria-label={`Tick row ${rec.row}`} checked={ticked.has(i)} onChange={() => toggle(i)} />
                          )}
                        </td>
                        <td className="sas-table__td">
                          {playable ? (
                            <button
                              type="button"
                              className="trace-records__play"
                              aria-label={`Play row ${rec.row}${rec.label ? `, ${rec.label}` : ''}`}
                              title={`Play row ${rec.row} step by step`}
                              onClick={() => onPlay(i, list, nodeId)}
                            >
                              <span className="trace-records__play-icon" aria-hidden="true">▶</span>
                              {rec.row}
                            </button>
                          ) : (
                            rec.row
                          )}
                          {rec.label && <span className="trace-records__label">{rec.label}</span>}
                        </td>
                        {here.size > 0 && <td className="sas-table__td">{here.get(i) ?? ''}</td>}
                        {outputNames.map((n) => (
                          <td key={n} className="sas-table__td trace-records__value">
                            {(() => {
                              const text = outText(i, n);
                              return text.length > 120 ? <ClampedText text={text} label={`${n} of row ${rec.row}`} /> : text;
                            })()}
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
          </>
        )}
      </div>
    </Modal>
  );
};

export default RecordsDialog;
