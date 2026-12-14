// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Many traced records at once: each record is replayed on the flow graph,
 * and only what the population views need is kept — its path, the nodes
 * and edges it passed, and the rules that fired. Records that took the
 * same path share one entry, so a batch of thousands stays light; the full
 * steps of a record are rebuilt (replayTrace) only when it is opened.
 *
 * Like the replay, nothing here evaluates decision logic: counts are of
 * what the trace rows say happened.
 */

import type { SidNodeType } from '../../types/sid';
import type { TraceRow } from './contract';
import { replayTrace, type FlowGraph, type ReplayStop } from './replay';

/** One record of a batch, with its trace rows; null rows when it has none (failed, or not traced). */
export interface TraceRecordInput {
  rows: readonly TraceRow[] | null;
}

export interface RuleFireCount {
  ruleSetId: string;
  /** The rule's name as the trace wrote it (first spelling seen). */
  rule: string;
  records: number[];
}

export interface TracePath {
  /** Edge IDs in order: the same path, the same signature. */
  signature: string;
  /** The visible nodes in order (Start, End and trace markers left out). */
  nodeIds: string[];
  /** Every node passed, markers included. */
  allNodeIds: string[];
  edgeIds: string[];
  /** Short text, e.g. "Score › Offer". */
  label: string;
  status: 'complete' | 'stopped';
  stop: ReplayStop | null;
  /** Record positions (in the input list) that took this path, in order. */
  records: number[];
}

/** What a record did at one node of its path (trace markers left out). */
export interface RecordVisit {
  nodeId: string;
  nodeType: SidNodeType;
  label: string;
  /** The rule set of a rule set node, else null. */
  ruleSetId: string | null;
  /** The rule set wrote its row: the rules below are what fired (none fired when empty). */
  ruleSetTraced: boolean;
  /** Rule rows, in firing order. */
  rules: readonly TraceRow[];
  /** Value rows written after this node. */
  values: readonly TraceRow[];
}

export interface TraceAggregate {
  total: number;
  /** Records with trace rows. */
  traced: number;
  /** Records without trace rows (failed, or the trace was off). */
  untraced: number[];
  /** Distinct paths, most records first. */
  paths: TracePath[];
  /** For each record: its path's position in `paths`, or -1 when it has no trace. */
  pathOf: number[];
  /** For each record: the number of rules that fired. */
  rulesFiredOf: number[];
  /** Record positions per node and per edge, in record order. */
  nodeRecords: Map<string, number[]>;
  edgeRecords: Map<string, number[]>;
  /** Rule firings, keyed by `<rule set ID>|<rule name>` in lower case. */
  ruleFires: Map<string, RuleFireCount>;
  /** For each record: what it did at each node of its path, in order; null when it has no trace. */
  visitsOf: Array<RecordVisit[] | null>;
}

export const ruleFireKey = (ruleSetId: string, rule: string): string => `${ruleSetId.toLowerCase()}|${rule.toLowerCase()}`;

const SKIP_IN_LABEL = new Set(['start', 'end']);

export function aggregateTraces(graph: FlowGraph, records: readonly TraceRecordInput[]): TraceAggregate {
  const pathsBySig = new Map<string, TracePath>();
  const pathOfSig: string[] = [];
  const rulesFiredOf: number[] = [];
  const untraced: number[] = [];
  const ruleFires = new Map<string, RuleFireCount>();
  const visitsOf: Array<RecordVisit[] | null> = [];

  records.forEach((rec, i) => {
    if (!rec.rows || rec.rows.length === 0) {
      untraced.push(i);
      pathOfSig.push('');
      rulesFiredOf.push(0);
      visitsOf.push(null);
      return;
    }
    const r = replayTrace(graph, rec.rows);
    visitsOf.push(
      r.steps
        .filter((s) => !s.marker)
        .map((s) => ({
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          label: s.label,
          ruleSetId: s.ruleset?.id ?? null,
          ruleSetTraced: !!s.ruleset?.row,
          rules: s.ruleset?.rules ?? [],
          values: s.values,
        })),
    );
    let fired = 0;
    for (const s of r.steps) {
      if (!s.ruleset?.row) continue;
      for (const row of s.ruleset.rules) {
        fired++;
        const key = ruleFireKey(s.ruleset.id, row.id);
        const entry = ruleFires.get(key);
        if (entry) entry.records.push(i);
        else ruleFires.set(key, { ruleSetId: s.ruleset.id, rule: row.id, records: [i] });
      }
    }
    rulesFiredOf.push(fired);

    const edgeIds = r.steps.map((s) => s.edgeId).filter((e): e is string => !!e);
    // A stopped walk ends at a node with no edge taken; keep that node in the signature.
    const last = r.steps[r.steps.length - 1];
    const signature = `${edgeIds.join(',')}${r.status === 'stopped' ? `|stop:${last?.nodeId ?? ''}:${r.stop?.kind ?? ''}` : ''}`;
    pathOfSig.push(signature);
    const known = pathsBySig.get(signature);
    if (known) {
      known.records.push(i);
      return;
    }
    const visible = r.steps.filter((s) => !s.marker);
    pathsBySig.set(signature, {
      signature,
      nodeIds: visible.map((s) => s.nodeId),
      allNodeIds: r.steps.map((s) => s.nodeId),
      edgeIds,
      label: pathLabel(visible.filter((s) => !SKIP_IN_LABEL.has(s.nodeType)).map((s) => ({ label: s.label, nodeType: s.nodeType, edge: s.branch?.edgeLabel ?? null, ref: s.branch?.row.ref ?? null }))) + (r.status === 'stopped' ? ' › (stops)' : ''),
      status: r.status,
      stop: r.stop,
      records: [i],
    });
  });

  const paths = [...pathsBySig.values()].sort((a, b) => b.records.length - a.records.length || a.records[0] - b.records[0]);
  const indexOf = new Map(paths.map((p, i) => [p.signature, i]));
  const pathOf = pathOfSig.map((sig) => (sig ? (indexOf.get(sig) ?? -1) : -1));

  // Per node and edge: the records of every path through it, in record order.
  const nodeRecords = new Map<string, number[]>();
  const edgeRecords = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, recs: number[]) => {
    const list = map.get(key);
    if (list) list.push(...recs);
    else map.set(key, [...recs]);
  };
  for (const p of paths) {
    for (const n of new Set(p.allNodeIds)) add(nodeRecords, n, p.records);
    for (const e of new Set(p.edgeIds)) add(edgeRecords, e, p.records);
  }
  for (const list of [...nodeRecords.values(), ...edgeRecords.values()]) list.sort((a, b) => a - b);

  return {
    total: records.length,
    traced: records.length - untraced.length,
    untraced,
    paths,
    pathOf,
    rulesFiredOf,
    nodeRecords,
    edgeRecords,
    ruleFires,
    visitsOf,
  };
}

/**
 * A path in a few words: the rule sets, code files, models and
 * sub-decisions in order, and each branch with the arm its branch row
 * chose — the condition for Yes, "condition: No", "default" for a
 * multi-way branch's default arm, or the A/B test case. Case nodes passed
 * over on the way to the case taken say nothing.
 */
function pathLabel(steps: Array<{ label: string; nodeType: string; edge: string | null; ref: string | null }>): string {
  const parts: string[] = [];
  for (const s of steps) {
    if (s.nodeType === 'condition' || s.nodeType === 'cond_expr' || s.nodeType === 'abtest') {
      if (!s.edge) continue;
      if (/^default$/i.test(s.ref ?? '')) parts.push('default');
      else if (s.edge === 'Yes') parts.push(s.label);
      else parts.push(`${s.label}: ${s.edge}`);
      continue;
    }
    parts.push(s.label);
  }
  return parts.length > 0 ? parts.join(' › ') : '(no steps)';
}
