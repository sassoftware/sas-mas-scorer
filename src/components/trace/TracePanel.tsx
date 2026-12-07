// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useState } from 'react';
import type { Variable } from '../../types';
import type { RuleSetBundle } from '../../api/rulesets';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Loading } from '../common';
import { DatagridTable } from '../scoring/DatagridTable';
import { findTraceValue, isTraceHelperName, parseTrace, type TraceProblem } from '../../utils/trace/contract';
import { replayTrace, ruleSetSequence, type ReplayResult } from '../../utils/trace/replay';
import { explainReplay, reasonText, valueText } from '../../utils/trace/explain';
import { loadRuleSetRevisions, loadTraceFlow, type TraceFlow } from '../../utils/trace/loadTrace';

interface TracePanelProps {
  outputs: Variable[];
  /** The module's sourceURI: the decision revision it was published from. */
  sourceURI: string | null;
  /** Opens the replay on the flow diagram; left out where there is no player. */
  onPlay?: (outputs: Variable[]) => void;
  /**
   * The path is also drawn on the page with a player (the "Path on the
   * decision" card): the step-by-step text is folded away, and each line
   * moves that player to its step.
   */
  onStepSelect?: (nodeId: string) => void;
}

/** The revision ID at the end of a decision revision URI. */
const revisionOf = (uri: string | null): string | null => uri?.match(/\/revisions\/([^/?]+)/)?.[1] ?? null;

function problemText(p: TraceProblem): string {
  switch (p.kind) {
    case 'noColumns':
      return p.detail;
    case 'unknownKind':
      return `Row ${p.index + 1}: unknown kind "${p.value}" — left out.`;
    case 'missingId':
      return `Row ${p.index + 1}: no id — left out.`;
    case 'badNumber':
      return `Row ${p.index + 1}: num "${p.value}" is not a number — read as missing.`;
  }
}

type Load =
  | { state: 'idle' | 'loading' }
  | { state: 'done'; flow: TraceFlow; replay: ReplayResult; bundles: Map<string, RuleSetBundle> }
  | { state: 'failed'; message: string };

/**
 * The trace of a single run: the path it took on the decision revision that
 * ran, in words, with the rows themselves underneath. Shown only when the
 * outputs include a decision trace.
 */
export const TracePanel: React.FC<TracePanelProps> = ({ outputs, sourceURI, onPlay, onStepSelect }) => {
  const value = useMemo(() => findTraceValue(outputs), [outputs]);
  const parsed = useMemo(() => (value ? parseTrace(value) : null), [value]);
  const helpers = useMemo(() => outputs.filter((o) => isTraceHelperName(o.name)), [outputs]);
  const [load, setLoad] = useState<Load>({ state: 'idle' });

  const isDecision = !!sourceURI?.startsWith('/decisions/flows/');

  useEffect(() => {
    if (!parsed || parsed.rows.length === 0 || !isDecision || !sourceURI) {
      setLoad({ state: 'idle' });
      return;
    }
    let active = true;
    setLoad({ state: 'loading' });
    (async () => {
      try {
        const flow = await loadTraceFlow(sourceURI);
        const replay = replayTrace(flow.graph, parsed.rows);
        const bundles = await loadRuleSetRevisions(replay);
        if (active) setLoad({ state: 'done', flow, replay, bundles });
      } catch (e) {
        if (active) setLoad({ state: 'failed', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      active = false;
    };
  }, [parsed, isDecision, sourceURI]);

  const lines = useMemo(
    () => (load.state === 'done' ? explainReplay(load.replay, load.bundles) : []),
    [load],
  );

  // Without branch rows the path stops at the first branch; the rule sets
  // that ran after it are still listed, in order.
  const sequence = useMemo(() => {
    if (load.state !== 'done' || !parsed || load.replay.stop?.kind !== 'unmarkedBranch') return [];
    return ruleSetSequence(load.flow.graph, parsed.rows.slice(load.replay.consumed));
  }, [load, parsed]);

  if (!value || !parsed) return null;

  const total = parsed.rows.length;
  const replay = load.state === 'done' ? load.replay : null;
  const ranRevision = replay?.decision?.ver ?? null;
  const publishedRevision = revisionOf(sourceURI);
  const revisionDiffers =
    !!ranRevision && !!publishedRevision && ranRevision.toLowerCase() !== publishedRevision.toLowerCase();

  let status: React.ReactNode = null;
  if (replay) {
    const last = replay.steps.filter((s) => !s.marker).pop();
    status =
      replay.status === 'complete'
        ? `Followed the path from Start to End; all ${total} rows placed.`
        : `Followed the path to "${last?.label ?? 'Start'}"; ${replay.consumed} of ${total} rows placed.`;
  }

  return (
    <Card className="trace-panel">
      <CardHeader
        actions={
          onPlay && replay ? (
            <Button variant="secondary" size="small" onClick={() => onPlay(outputs)}>
              Open on the flow page
            </Button>
          ) : undefined
        }
      >
        <div className="trace-panel__header">
          <h3>Decision trace</h3>
          <Badge variant="default">
            {total} row{total === 1 ? '' : 's'}
          </Badge>
          {replay && (
            <Badge variant={replay.status === 'complete' ? 'success' : 'warning'}>
              {replay.status === 'complete' ? 'Path complete' : 'Path stops'}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardBody>
        {total === 0 && (
          <p className="trace-panel__note">
            The decision returned an empty trace: the trace level is Off, or nothing traced ran for this record.
          </p>
        )}
        {total > 0 && !isDecision && (
          <p className="trace-panel__note">
            This module was not published from a decision, so the rows are listed without a path.
          </p>
        )}
        {load.state === 'loading' && <Loading size="small" message="Reading the decision revision that ran…" />}
        {load.state === 'failed' && (
          <Alert variant="warning" title="The decision could not be read">
            {load.message} The trace rows are listed below.
          </Alert>
        )}
        {status && (
          <p className="trace-panel__status" role="status">
            {status}
          </p>
        )}
        {revisionDiffers && (
          <Alert variant="warning" title="Another decision revision">
            The trace names decision revision {ranRevision}, but this module was published from {publishedRevision}.
            The path is drawn on the published revision.
          </Alert>
        )}
        {lines.length > 0 && !onStepSelect && (
          <ol className="trace-panel__explain">
            {lines.map((l, i) => (
              <li key={i} className={l.tone === 'warn' ? 'trace-panel__line trace-panel__line--warn' : 'trace-panel__line'}>
                {l.tone === 'warn' && <span className="trace-panel__line-tag">Note</span>}
                {l.text}
              </li>
            ))}
          </ol>
        )}
        {lines.length > 0 && onStepSelect && (
          <>
            {lines.some((l) => l.tone === 'warn') && (
              <ul className="trace-panel__explain trace-panel__notes" aria-label="Notes on the path">
                {lines.filter((l) => l.tone === 'warn').map((l, i) => (
                  <li key={i} className="trace-panel__line trace-panel__line--warn">
                    <span className="trace-panel__line-tag">Note</span>
                    {l.text}
                  </li>
                ))}
              </ul>
            )}
            <details className="trace-panel__details">
              <summary>What the trace says, step by step ({lines.length})</summary>
              <p className="trace-panel__note">Select a line to move the player in Path on the decision to that step.</p>
              <ol className="trace-panel__explain">
                {lines.map((l, i) => (
                  <li key={i} className={l.tone === 'warn' ? 'trace-panel__line trace-panel__line--warn' : 'trace-panel__line'}>
                    <button type="button" className="trace-panel__line-button" onClick={() => onStepSelect(l.nodeId)}>
                      {l.tone === 'warn' && <span className="trace-panel__line-tag">Note</span>}
                      {l.text}
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          </>
        )}
        {sequence.length > 0 && (
          <div className="trace-panel__sequence">
            <h4>Rule sets that ran after that, in order</h4>
            <ol>
              {sequence.map((v, i) => (
                <li key={i}>
                  <strong>{load.state === 'done' ? (load.flow.graph.nodes.find((n) => n.id === v.nodeIds[0])?.data.label ?? v.row.id) : v.row.id}</strong>
                  {v.nodeIds.length > 1 && <> (used by {v.nodeIds.length} nodes)</>}
                  {v.rules.length === 0
                    ? ': no rule fired'
                    : `: ${v.rules.map((r) => (reasonText(r) ? `${r.id} — ${reasonText(r)}` : r.id)).join('; ')}`}
                  {v.values.length > 0 && <> · {v.values.map(valueText).join(', ')}</>}
                </li>
              ))}
            </ol>
          </div>
        )}
        {parsed.problems.length > 0 && (
          <Alert variant="warning" title="Rows that could not be read">
            <ul className="trace-panel__problems">
              {parsed.problems.map((p, i) => (
                <li key={i}>{problemText(p)}</li>
              ))}
            </ul>
          </Alert>
        )}
        {helpers.length > 0 && (
          <details className="trace-panel__details">
            <summary>Trace working variables ({helpers.length})</summary>
            <ul className="trace-panel__helpers">
              {helpers.map((h) => (
                <li key={h.name}>
                  <code>{h.name}</code> = {h.value === null || h.value === undefined ? 'missing' : String(h.value)}
                </li>
              ))}
            </ul>
          </details>
        )}
        {total > 0 && (
          <details className="trace-panel__details">
            <summary>Trace rows ({total})</summary>
            <DatagridTable value={value} />
          </details>
        )}
      </CardBody>
    </Card>
  );
};

export default TracePanel;
