// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What the trace views need besides the records: the rule set versions a
 * decision revision uses (rule coverage, the Sankey views, the funnel) and a
 * run's replay as player frames. Shared by the flow page and the views on the
 * execution screens, so both read a trace the same way.
 */

import { useEffect, useMemo, useState } from 'react';
import { getRuleSetBundle, getRuleSetRevisionBundle, type RuleSetBundle } from '../../api/rulesets';
import { findTraceValue, parseTrace } from '../../utils/trace/contract';
import { isMarkerRuleSet, replayTrace, type FlowGraph, type ReplayResult } from '../../utils/trace/replay';
import { isOrRule, isTraceOnlyRule } from '../../utils/trace/generator';
import { explainReplay } from '../../utils/trace/explain';
import { loadRuleSetRevisions } from '../../utils/trace/loadTrace';
import { buildFrames, type PlayFrame } from '../../utils/trace/player';
import type { RuleSetCoverageInput } from './TracePopulation';
import type { TraceBatch } from '../../utils/trace/playerStore';

/** Outputs as name and value, from a MAS output list or an SCR output object. */
export function outputList(
  outputs: ReadonlyArray<{ name: string; value: unknown }> | Record<string, unknown> | null | undefined,
): Array<{ name: string; value: unknown }> {
  if (!outputs) return [];
  const list = Array.isArray(outputs)
    ? outputs.map((o) => ({ name: o.name, value: o.value }))
    : Object.entries(outputs).map(([name, value]) => ({ name, value }));
  // A grid can arrive as JSON text (SCR); the trace reader takes the parsed grid.
  return list.map((o) => {
    if (typeof o.value !== 'string' || !o.value.trimStart().startsWith('[')) return o;
    try {
      return { name: o.name, value: JSON.parse(o.value) as unknown };
    } catch {
      return o;
    }
  });
}

/**
 * The decision revision a trace names in its decision row, as a revision
 * URI; null when the trace has no such row. An SCR endpoint has no link to
 * the decision it was published from, so this is how its trace finds it.
 */
export function traceSourceOf(outputs: ReadonlyArray<{ name: string; value: unknown }>): string | null {
  const value = findTraceValue(outputs);
  if (!value) return null;
  const row = parseTrace(value).rows.find((r) => r.kind === 'decision');
  if (!row?.id || !row.ver) return null;
  return `/decisions/flows/${encodeURIComponent(row.id)}/revisions/${encodeURIComponent(row.ver)}`;
}

/**
 * The rule sets of a decision graph with the rules of the versions it uses,
 * for rule coverage, and the same versions' bundles for the Sankey views and
 * the funnel. A rule set used by several nodes is counted once; rules that
 * only write trace rows are not rules under test, and a rule set made of
 * nothing else is a hand-made trace step. An OR rule is counted as the rule
 * above it, whose actions its matches run.
 */
export function useCoverageRuleSets(
  graph: FlowGraph | null,
  enabled: boolean,
): { ruleSets: RuleSetCoverageInput[]; bundles: ReadonlyMap<string, RuleSetBundle> } {
  const [ruleSets, setRuleSets] = useState<RuleSetCoverageInput[]>([]);
  const [bundles, setBundles] = useState<ReadonlyMap<string, RuleSetBundle>>(new Map());
  useEffect(() => {
    if (!enabled || !graph) return;
    let active = true;
    const seen = new Set<string>();
    const nodes = graph.nodes.filter((n) => {
      const rs = n.data.nodeType === 'ruleset' && !isMarkerRuleSet(n.data.step) ? n.data.step?.ruleset : null;
      if (!rs) return false;
      const k = `${rs.id}|${rs.versionId ?? ''}`.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const base: RuleSetCoverageInput[] = nodes.map((n) => ({
      nodeId: n.id, ruleSetId: n.data.step!.ruleset!.id, label: n.data.label, rules: null,
    }));
    setRuleSets(base);
    setBundles(new Map());
    void Promise.allSettled(
      nodes.map((n) => {
        const rs = n.data.step!.ruleset!;
        return rs.versionId ? getRuleSetRevisionBundle(rs.id, rs.versionId) : getRuleSetBundle(rs.id);
      }),
    ).then((results) => {
      if (!active) return;
      setRuleSets(
        base
          .map((b, i) => {
            const r = results[i];
            if (r.status !== 'fulfilled') return b;
            const real = r.value.rules.filter((x) => !isTraceOnlyRule(x) && !isOrRule(x));
            return real.length === 0 && r.value.rules.length > 0 ? null : { ...b, rules: [...new Set(real.map((x) => x.name))] };
          })
          .filter((b): b is RuleSetCoverageInput => b !== null),
      );
      const loaded = new Map<string, RuleSetBundle>();
      results.forEach((r, i) => { if (r.status === 'fulfilled') loaded.set(base[i].ruleSetId, r.value); });
      setBundles(loaded);
    });
    return () => { active = false; };
  }, [graph, enabled]);
  return { ruleSets, bundles };
}

/** A run's trace replayed on the graph, as the player's frames. */
export function useTracePlayback(
  outputs: ReadonlyArray<{ name: string; value: unknown }> | null,
  graph: FlowGraph | null,
): { replayResult: ReplayResult | null; frames: PlayFrame[] } {
  const traceRows = useMemo(() => {
    const value = outputs ? findTraceValue(outputs) : null;
    return value ? parseTrace(value).rows : null;
  }, [outputs]);

  const replayResult = useMemo(
    () => (traceRows && graph ? replayTrace(graph, traceRows) : null),
    [traceRows, graph],
  );

  // Rule set revisions the trace names, for checking rule names.
  const [bundles, setBundles] = useState<Map<string, RuleSetBundle>>(new Map());
  useEffect(() => {
    if (!replayResult) return;
    let active = true;
    void loadRuleSetRevisions(replayResult).then((b) => { if (active) setBundles(b); });
    return () => { active = false; };
  }, [replayResult]);

  const frames = useMemo(
    () => (replayResult ? buildFrames(replayResult, explainReplay(replayResult, bundles)) : []),
    [replayResult, bundles],
  );
  return { replayResult, frames };
}

/** A record scored outside MAS (an SCR endpoint), for scrTraceBatch. */
export interface ScoredRecord {
  row: number;
  inputs: Record<string, unknown> | null;
  /** Null when the request failed. */
  outputs: Record<string, unknown> | null;
  error?: string;
}

/**
 * SCR results as a traced batch on the decision revision their traces name;
 * null when no record is traced. Records whose trace names another revision
 * (two images behind one endpoint, say) keep their outputs without the trace,
 * so they count as records without a trace rather than as wrong paths.
 */
export function scrTraceBatch(name: string, records: readonly ScoredRecord[], source: string, at: number): TraceBatch | null {
  const lists = records.map((r) => (r.outputs ? outputList(r.outputs) : null));
  const sources = lists.map((l) => (l ? traceSourceOf(l) : null));
  const counts = new Map<string, number>();
  for (const s of sources) if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
  const sourceURI = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!sourceURI) return null;
  return {
    key: '',
    sourceURI,
    decisionId: decodeURIComponent(sourceURI.split('/')[3]),
    moduleName: name,
    at,
    source,
    records: records.map((r, i) => ({
      row: r.row,
      inputs: r.inputs ?? {},
      outputs: lists[i] ? (sources[i] === sourceURI ? lists[i] : lists[i]!.filter((o) => findTraceValue([o]) === null)) : null,
      error: r.error,
    })),
  };
}
