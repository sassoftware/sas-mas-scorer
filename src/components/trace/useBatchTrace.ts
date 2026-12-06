// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from 'react';
import { findTraceValue, parseTrace } from '../../utils/trace/contract';
import { aggregateTraces, type TraceAggregate } from '../../utils/trace/aggregate';
import { loadTraceFlow } from '../../utils/trace/loadTrace';
import type { FlowGraph } from '../../utils/trace/replay';

interface ScoredRow {
  output: { outputs?: Array<{ name: string; value: unknown }> } | null;
}

export interface BatchTrace {
  /** True when at least one row returned a decision trace. */
  traced: boolean;
  aggregate: TraceAggregate | null;
  /** The decision revision's graph the paths were replayed on. */
  graph: FlowGraph | null;
  loading: boolean;
  /** The decision revision could not be read; paths are not available. */
  error: string | null;
}

/**
 * The paths of a batch's traced rows, replayed on the decision revision the
 * module was published from. The revision is read once per source.
 */
export function useBatchTrace(sourceURI: string | null, results: readonly ScoredRow[]): BatchTrace {
  const rows = useMemo(
    () =>
      results.map((r) => {
        const value = r.output?.outputs ? findTraceValue(r.output.outputs) : null;
        return { rows: value ? parseTrace(value).rows : null };
      }),
    [results],
  );
  const traced = useMemo(() => rows.some((r) => r.rows !== null), [rows]);
  const isDecision = !!sourceURI?.startsWith('/decisions/flows/');

  const [graph, setGraph] = useState<{ source: string; graph: FlowGraph } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!traced || !isDecision || !sourceURI || graph?.source === sourceURI) return;
    let active = true;
    setLoading(true);
    setError(null);
    loadTraceFlow(sourceURI)
      .then((f) => { if (active) setGraph({ source: sourceURI, graph: f.graph }); })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [traced, isDecision, sourceURI, graph]);

  const aggregate = useMemo(
    () => (traced && graph && graph.source === sourceURI ? aggregateTraces(graph.graph, rows) : null),
    [traced, graph, sourceURI, rows],
  );

  const shownGraph = graph && graph.source === sourceURI ? graph.graph : null;
  return { traced, aggregate, graph: shownGraph, loading, error };
}
