// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * What one batch row's trace says, in words, in the row's details: the same
 * lines as the Decision trace card of a single run, read from the rows the
 * runtime returned and the decision's metadata, nothing worked out.
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { RuleSetBundle } from '../../api/rulesets';
import { Badge, Button, Loading } from '../common';
import { findTraceValue, parseTrace } from '../../utils/trace/contract';
import { replayTrace, type FlowGraph } from '../../utils/trace/replay';
import { explainReplay } from '../../utils/trace/explain';
import { loadRuleSetRevisions } from '../../utils/trace/loadTrace';

interface RowTraceExplainProps {
  outputs: Array<{ name: string; value: unknown }>;
  /** The decision revision's graph the batch was replayed on. */
  graph: FlowGraph;
  /** Plays the row on the decision; left out where there is no player. */
  onPlay?: () => void;
}

export const RowTraceExplain: React.FC<RowTraceExplainProps> = ({ outputs, graph, onPlay }) => {
  const replay = useMemo(() => {
    const value = findTraceValue(outputs);
    return value ? replayTrace(graph, parseTrace(value).rows) : null;
  }, [outputs, graph]);
  const [bundles, setBundles] = useState<Map<string, RuleSetBundle> | null>(null);

  useEffect(() => {
    if (!replay) return;
    let active = true;
    setBundles(null);
    // The rule texts come from the rule set versions the trace names; without
    // them the lines still say which rules fired, by name.
    loadRuleSetRevisions(replay)
      .then((b) => { if (active) setBundles(b); })
      .catch(() => { if (active) setBundles(new Map()); });
    return () => { active = false; };
  }, [replay]);

  const lines = useMemo(() => (replay && bundles ? explainReplay(replay, bundles) : []), [replay, bundles]);

  if (!replay) return null;

  return (
    <section className="batch-results__trace" aria-label="What the trace says">
      <div className="batch-results__trace-head">
        <h5>What the trace says</h5>
        <Badge variant={replay.status === 'complete' ? 'success' : 'warning'}>
          {replay.status === 'complete' ? 'Path complete' : 'Path stops'}
        </Badge>
        {onPlay && (
          <Button variant="tertiary" size="small" onClick={onPlay}>
            Play this row
          </Button>
        )}
      </div>
      {!bundles ? (
        <Loading size="small" message="Reading the rule sets the trace names…" />
      ) : (
        <ol className="trace-panel__explain">
          {lines.map((l, i) => (
            <li key={i} className={l.tone === 'warn' ? 'trace-panel__line trace-panel__line--warn' : 'trace-panel__line'}>
              {l.tone === 'warn' && <span className="trace-panel__line-tag">Note</span>}
              {l.text}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};

export default RowTraceExplain;
