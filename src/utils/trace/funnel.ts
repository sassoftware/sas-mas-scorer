// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The funnel of a traced batch: in the order the rules ran, how many
 * records each rule took out, where "out" is a value of an output chosen by
 * the user (such as DECLINE).
 *
 * A record that ended with that value is credited to its knock-out rules:
 * the fired rules whose assignment gives the output that value, read from
 * the rule set metadata. When none is known that way, the rule that decided
 * the output (the last fired rule assigning it) stands in. Nothing is
 * evaluated: a record is credited only to rules the trace says fired.
 */

import type { TraceAggregate } from './aggregate';
import { assignedConstant, deciderOf, firingLabel, writersOf, type Firing, type RuleLookup } from './decider';
import { graphRanks } from './sankey';
import { traceNodeLabel, type FlowGraph } from './replay';

export interface FunnelStep {
  /** `<rule set ID>|<rule name>` in lower case, or "unknown". */
  key: string;
  rule: string;
  ruleSet: string;
  nodeId: string | null;
  /** The reason most of its rows gave, or the rule's name. */
  label: string;
  /** Records this rule took out. */
  records: number[];
  /** First hit only: records still in after this step. */
  remaining: number;
}

export interface FunnelModel {
  /** Traced records: the top of the funnel. */
  total: number;
  steps: FunnelStep[];
  /** Records that did not end with the value: the bottom of the funnel. */
  passed: number[];
  /** Records that ended with the value but no fired rule is known to have set it. */
  unexplained: number[];
}

const normal = (v: string): string => v.trim().toLowerCase();

export function buildFunnel(
  agg: TraceAggregate,
  graph: FlowGraph,
  variable: string,
  outValue: string,
  outcomeOf: (record: number) => string,
  lookup: RuleLookup,
  mode: 'first' | 'every',
  /** A rule's position in its rule set, for ordering the rules of one rule set. */
  ruleIndex: (ruleSetId: string, rule: string) => number = () => 0,
): FunnelModel {
  const ranks = graphRanks(graph);
  const labelOf = new Map(graph.nodes.map((n) => [n.id, traceNodeLabel(n.data)]));
  const steps = new Map<string, FunnelStep & { order: [number, number]; reasons: Map<string, number> }>();
  const passed: number[] = [];
  const unexplained: number[] = [];
  let total = 0;

  agg.visitsOf.forEach((visits, i) => {
    if (!visits) return;
    total++;
    if (normal(outcomeOf(i)) !== normal(outValue)) {
      passed.push(i);
      return;
    }
    let hits: Firing[] = writersOf(visits, variable, lookup).filter((f) => {
      const c = assignedConstant(f.rule, variable);
      return c !== null && normal(c) === normal(outValue);
    });
    if (hits.length === 0) {
      const d = deciderOf(visits, variable, lookup);
      hits = d ? [d] : [];
    }
    if (hits.length === 0) {
      unexplained.push(i);
      return;
    }
    for (const f of mode === 'first' ? hits.slice(0, 1) : hits) {
      const key = `${f.ruleSetId.toLowerCase()}|${f.row.id.toLowerCase()}`;
      let s = steps.get(key);
      if (!s) {
        const index = ruleIndex(f.ruleSetId, f.row.id);
        s = {
          key, rule: f.row.id, ruleSet: labelOf.get(f.nodeId) ?? f.ruleSetId, nodeId: f.nodeId, label: '',
          records: [], remaining: 0, order: [ranks.get(f.nodeId) ?? 0, index], reasons: new Map(),
        };
        steps.set(key, s);
      }
      if (s.records[s.records.length - 1] !== i) s.records.push(i);
      const why = firingLabel(f);
      s.reasons.set(why, (s.reasons.get(why) ?? 0) + 1);
    }
  });

  const ordered = [...steps.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || b.records.length - a.records.length);
  let left = total;
  const out: FunnelStep[] = ordered.map(({ order: _o, reasons, ...s }) => {
    left -= s.records.length;
    const label = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? s.rule;
    return { ...s, label, remaining: left };
  });
  return { total, steps: out, passed, unexplained };
}

