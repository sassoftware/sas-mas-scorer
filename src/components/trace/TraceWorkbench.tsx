// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The trace views on an execution screen, under the results: the decision
 * revision that ran, drawn as on the flow page, with a single run's path in
 * the player, or a batch's records as bands with the summary, the Sankey
 * views, the funnel, rule coverage and the records lists. The flow page shows
 * the same with room to work; this saves the trip for a look.
 *
 * Loaded on its own (React.lazy): the diagram library comes with it.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Loading } from '../common';
import FlowDiagram, {
  type DiagramGraph, type DiagramPopulation, type DiagramReplay, type FocusRequest, type SelectVia,
} from '../flows/FlowDiagram';
import type { SidNodeData } from '../../types/sid';
import { findTraceValue, parseTrace } from '../../utils/trace/contract';
import { aggregateTraces } from '../../utils/trace/aggregate';
import { isMarkerNode, type FlowGraph } from '../../utils/trace/replay';
import { loadTraceFlow, type TraceFlow } from '../../utils/trace/loadTrace';
import type { TraceBatch, TraceRun } from '../../utils/trace/playerStore';
import TracePlayer from './TracePlayer';
import TracePopulation, { type RecordSelection } from './TracePopulation';
import RecordsDialog from './RecordsDialog';
import TraceScenarioSave from './TraceScenarioSave';
import RuleSetPanel, { type RuleSetVisit } from './RuleSetPanel';
import { useCoverageRuleSets, useTracePlayback } from './useTraceViews';

export interface TraceWorkbenchProps {
  /** The decision revision that ran, as a revision URI. */
  sourceURI: string;
  /** A single run: its path is played. */
  run?: TraceRun;
  /** A batch: its records are drawn as bands, with the views under the diagram. */
  batch?: TraceBatch;
  /** Opens the same on the flow page. */
  onOpenFlowPage?: () => void;
  /**
   * Shown inside another card (the batch results' "Paths on the decision"
   * view): no card, header or Hide button of its own.
   */
  bare?: boolean;
  /**
   * A batch record to play, by position in the batch, with the records
   * previous and next move through (every traced record when left out); a
   * new seq plays it again.
   */
  playRequest?: { record: number; list?: number[]; seq: number } | null;
  /** Where a play asked for by playRequest goes back to (the batch results table), with the row last played. */
  onBackToTable?: (record: number) => void;
  /** A single run: move the player to this node's step; a new seq moves it again. */
  stepRequest?: { nodeId: string; seq: number } | null;
  /** Opens the Sankey view "Inside a rule set" on a rule set, where the Sankey is a view of its own (bare). */
  onOpenInsideSankey?: (ruleSetId: string) => void;
}

type Load = { state: 'loading' } | { state: 'done'; trace: TraceFlow } | { state: 'failed'; message: string };

const NO_REFS: ReadonlySet<string> = new Set();

export const TraceWorkbench: React.FC<TraceWorkbenchProps> = ({ sourceURI, run, batch, onOpenFlowPage, bare = false, playRequest = null, onBackToTable, stepRequest = null, onOpenInsideSankey }) => {
  const bodyId = useId();
  const [open, setOpen] = useState(true);
  const [load, setLoad] = useState<Load>({ state: 'loading' });

  useEffect(() => {
    let active = true;
    setLoad({ state: 'loading' });
    loadTraceFlow(sourceURI)
      .then((trace) => { if (active) setLoad({ state: 'done', trace }); })
      .catch((e: unknown) => { if (active) setLoad({ state: 'failed', message: e instanceof Error ? e.message : String(e) }); });
    return () => { active = false; };
  }, [sourceURI]);

  const trace = load.state === 'done' ? load.trace : null;
  const unavailableRefs = useMemo<ReadonlySet<string>>(() => (trace ? new Set(trace.unavailable) : NO_REFS), [trace]);

  // The graph as the diagram drew it: the replays walk the same nodes.
  const [graph, setGraph] = useState<DiagramGraph | null>(null);
  const flowGraph = useMemo<FlowGraph | null>(() => (graph ? { nodes: graph.nodes, edges: graph.edges } : null), [graph]);
  const traceStepCount = useMemo(() => graph?.nodes.filter((n) => isMarkerNode(n.data)).length ?? 0, [graph]);
  const [showTraceSteps, setShowTraceSteps] = useState(false);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const reveal = useCallback((id: string) => setFocusRequest((prev) => ({ id, mode: 'reveal', seq: (prev?.seq ?? 0) + 1 })), []);

  /* ---- Batch ---- */

  const batchRows = useMemo(
    () =>
      batch?.records.map((r) => {
        const value = r.outputs ? findTraceValue(r.outputs) : null;
        return { rows: value ? parseTrace(value).rows : null };
      }) ?? null,
    [batch],
  );
  const aggregate = useMemo(() => (batchRows && flowGraph ? aggregateTraces(flowGraph, batchRows) : null), [batchRows, flowGraph]);
  const { ruleSets, bundles } = useCoverageRuleSets(flowGraph, !!batch);

  const [recordsSelection, setRecordsSelection] = useState<RecordSelection | null>(null);
  const [scenarioSave, setScenarioSave] = useState<{ records: number[]; from: RecordSelection } | null>(null);
  const [playing, setPlaying] = useState<{
    list: number[]; pos: number; nodeId: string | null; from: RecordSelection | null;
    /** Asked for from the table: the player closes back to it. */
    fromTable?: boolean;
    /** A new number for every play asked for: the player takes the focus. */
    focusSeq: number;
  } | null>(null);
  const focusSeq = useRef(0);
  // The play request that already took the focus: hiding and showing the card
  // makes a new player, which must not take it again.
  const focusedSeq = useRef<number | null>(null);
  const handleFocused = useCallback((request: number) => { focusedSeq.current = request; }, []);
  useEffect(() => { setPlaying(null); setRecordsSelection(null); setScenarioSave(null); }, [batch]);
  // Replay in the table, for a row or the ticked rows: play it, with previous
  // and next record through the ticked rows, or else all traced rows.
  useEffect(() => {
    if (!batch || !playRequest) return;
    const traced = (i: number) => {
      const outputs = batch.records[i]?.outputs;
      return !!outputs && !!findTraceValue(outputs);
    };
    const list = (playRequest.list ?? batch.records.map((_, i) => i)).filter(traced);
    const pos = list.indexOf(playRequest.record);
    if (pos < 0) return;
    setRecordsSelection(null);
    setPlaying({ list, pos, nodeId: null, from: null, fromTable: true, focusSeq: ++focusSeq.current });
  }, [batch, playRequest]);

  const batchRun = useMemo<TraceRun | null>(() => {
    if (!batch || !playing) return null;
    const rec = batch.records[playing.list[playing.pos]];
    if (!rec?.outputs) return null;
    return {
      key: '', sourceURI: batch.sourceURI, decisionId: batch.decisionId,
      moduleName: `${batch.moduleName}, row ${rec.row}`, at: batch.at, inputs: rec.inputs, outputs: rec.outputs,
    };
  }, [batch, playing]);
  const activeRun = run ?? batchRun;

  const population = useMemo<DiagramPopulation | null>(() => {
    if (!aggregate || playing) return null;
    const nodeCounts = new Map([...aggregate.nodeRecords].map(([k, v]) => [k, v.length]));
    const edgeCounts = new Map([...aggregate.edgeRecords].map(([k, v]) => [k, v.length]));
    return { nodeCounts, edgeCounts, total: aggregate.traced };
  }, [aggregate, playing]);

  /* ---- Player ---- */

  const { replayResult, frames } = useTracePlayback(activeRun?.outputs ?? null, flowGraph);
  const [playIndex, setPlayIndex] = useState(0);
  useEffect(() => setPlayIndex(0), [run]);
  // A record opened from a node starts at that node.
  useEffect(() => {
    if (!playing) return;
    const at = playing.nodeId ? frames.findIndex((f) => f.nodeId === playing.nodeId) : -1;
    setPlayIndex(at >= 0 ? at : 0);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps -- only another record moves the player; new frames of the same one keep its place
  const frame = frames.length > 0 ? frames[Math.min(playIndex, frames.length - 1)] : null;
  const diagramReplay = useMemo<DiagramReplay | null>(
    () => (frame ? { visited: frame.visited, current: frame.nodeId, edges: frame.edges } : null),
    [frame],
  );

  // A line of the Decision trace card: go to its step.
  useEffect(() => {
    if (!stepRequest) return;
    const at = frames.findIndex((f) => f.nodeId === stepRequest.nodeId);
    if (at < 0) return;
    setPlayIndex(at);
    reveal(stepRequest.nodeId);
  }, [stepRequest]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new request moves the player

  const handlePlayIndex = useCallback((index: number) => {
    const at = Math.max(0, Math.min(index, frames.length - 1));
    const next = frames[at];
    if (!next) return;
    setPlayIndex(at);
    reveal(next.nodeId);
  }, [frames, reveal]);

  const playerFocus = playing?.focusSeq ?? stepRequest?.seq;

  const playRecord = useCallback((record: number, list: number[], nodeId: string | null) => {
    setPlaying({ list, pos: Math.max(0, list.indexOf(record)), nodeId, from: recordsSelection, focusSeq: ++focusSeq.current });
    setRecordsSelection(null);
  }, [recordsSelection]);

  const backToRecords = useCallback(() => {
    if (playing?.fromTable && onBackToTable) {
      const record = playing.list[playing.pos];
      setPlaying(null);
      onBackToTable(record);
      return;
    }
    setRecordsSelection(playing?.from ?? null);
    setPlaying(null);
  }, [playing, onBackToTable]);
  const closeLabel = playing?.fromTable && onBackToTable ? 'Back to the table' : playing?.from ? 'Back to the list' : 'Stop playing';

  /* ---- Rule set panel ---- */

  // The rule set step a node stands for, when it is one (trace steps left out).
  const ruleSetNode = useCallback((nodeId: string) => {
    const n = flowGraph?.nodes.find((x) => x.id === nodeId);
    const rs = n && n.data.nodeType === 'ruleset' && !isMarkerNode(n.data) ? n.data.step?.ruleset : null;
    return n && rs ? { nodeId, label: n.data.label, ruleSetId: rs.id, versionId: rs.versionId ?? null } : null;
  }, [flowGraph]);
  const [panel, setPanel] = useState<{ nodeId: string; focusSeq: number } | null>(null);
  const [followPlayer, setFollowPlayer] = useState(true);
  const [sankeyFocus, setSankeyFocus] = useState<{ ruleSetId: string; seq: number } | null>(null);
  useEffect(() => { setPanel(null); }, [batch, run]);
  // While following, the panel shows the rule set step the player is at.
  const panelNodeId = panel
    ? (followPlayer && frame && ruleSetNode(frame.nodeId) ? frame.nodeId : panel.nodeId)
    : null;
  const panelInfo = panelNodeId ? ruleSetNode(panelNodeId) : null;
  const panelPlayed = useMemo(() => {
    if (!panelNodeId || !replayResult || !activeRun) return null;
    const visits: RuleSetVisit[] = replayResult.steps
      .filter((st) => st.nodeId === panelNodeId)
      .map((st) => ({ traced: !!st.ruleset?.row, rules: st.ruleset?.rules ?? [], values: st.values }));
    const rec = playing && batch ? batch.records[playing.list[playing.pos]] : null;
    return { label: rec ? `Row ${rec.row}` : 'This run', visits };
  }, [panelNodeId, replayResult, activeRun, playing, batch]);
  const openPanel = useCallback((nodeId: string) => {
    setPanel((prev) => ({ nodeId, focusSeq: (prev?.focusSeq ?? 0) + 1 }));
  }, []);
  const openInside = useCallback((ruleSetId: string) => {
    if (onOpenInsideSankey) onOpenInsideSankey(ruleSetId);
    else {
      // The views are hidden while a row plays.
      setPlaying(null);
      setSankeyFocus((prev) => ({ ruleSetId, seq: (prev?.seq ?? 0) + 1 }));
    }
  }, [onOpenInsideSankey]);

  // A rule set node opens its panel (and moves a played run there). Another
  // node: a batch lists its records; a run moves the player to it.
  const handleNodeSelect = useCallback((_data: SidNodeData, nodeId: string, via: SelectVia) => {
    if (via !== 'pointer' && via !== 'keyboard') return;
    if (ruleSetNode(nodeId)) {
      openPanel(nodeId);
      if (!population) {
        const at = frames.findIndex((f) => f.nodeId === nodeId);
        if (at >= 0) setPlayIndex(at);
      }
      return;
    }
    if (population) {
      setRecordsSelection({ kind: 'node', nodeId });
      return;
    }
    const at = frames.findIndex((f) => f.nodeId === nodeId);
    if (at >= 0) setPlayIndex(at);
  }, [population, frames, ruleSetNode, openPanel]);

  const playingRecord = playing && batch ? batch.records[playing.list[playing.pos]] : null;
  const revision = trace ? `${trace.flow.majorRevision}.${trace.flow.minorRevision}` : '';

  const body = (
    <>
      {load.state === 'loading' && <Loading message="Reading the decision revision that ran…" />}
      {load.state === 'failed' && (
        <Alert variant="warning" title="The decision revision that ran could not be read">
          {load.message} The trace rows above are still shown as returned.
        </Alert>
      )}
      {trace && (
        <>
          <p className="trace-bench__note">
            Revision {revision} of {trace.flow.name}: the one {batch ? 'these rows' : 'this run'} ran on.{' '}
            {batch
              ? 'Select a node or a link to list its rows, and play one from the list; select a rule set to see its rules.'
              : 'Step through the path with the player, or select a node on it; select a rule set to see its rules.'}
            {traceStepCount > 0 && ' The steps Add tracing put in are hidden unless Show trace steps is on.'}
          </p>
          {open && (
            <div className="trace-bench__diagram">
              <FlowDiagram
                flow={trace.flow}
                subDecisionCache={trace.subDecisions}
                unavailableRefs={unavailableRefs}
                cacheVersion={1}
                focusRequest={focusRequest}
                replay={diagramReplay}
                population={population}
                onEdgeSelect={(edgeId) => setRecordsSelection({ kind: 'edge', edgeId })}
                hideTraceSteps={!showTraceSteps}
                onNodeSelect={handleNodeSelect}
                onGraphChange={setGraph}
                toolbarExtra={(
                  <>
                    {traceStepCount > 0 && (
                      <label className="flow-detail__trace-steps" title="Show the nodes Add tracing put into the decision to write the trace">
                        <input type="checkbox" checked={showTraceSteps} onChange={(e) => setShowTraceSteps(e.target.checked)} />
                        Show trace steps <span className="flow-detail__trace-steps-count">({traceStepCount})</span>
                      </label>
                    )}
                    {activeRun && replayResult && frames.length > 0 && (
                      <TracePlayer
                        run={activeRun}
                        frames={frames}
                        status={replayResult.status}
                        index={Math.min(playIndex, frames.length - 1)}
                        onIndex={handlePlayIndex}
                        onClose={playing ? backToRecords : undefined}
                        closeLabel={playing ? closeLabel : undefined}
                        focusRequest={playerFocus === focusedSeq.current ? undefined : playerFocus}
                        onFocused={handleFocused}
                        strip={playing && batch && playingRecord ? {
                          label: `Row ${playingRecord.row}${playingRecord.label ? ` (${playingRecord.label})` : ''} · ${playing.pos + 1} of ${playing.list.length}`,
                          onPrevious: playing.pos > 0 ? () => setPlaying({ ...playing, pos: playing.pos - 1 }) : undefined,
                          onNext: playing.pos < playing.list.length - 1 ? () => setPlaying({ ...playing, pos: playing.pos + 1 }) : undefined,
                        } : undefined}
                      />
                    )}
                  </>
                )}
              />
            </div>
          )}
          {panelInfo && (
            <RuleSetPanel
              {...panelInfo}
              aggregate={batch ? aggregate : null}
              played={panelPlayed}
              focusSeq={panel?.focusSeq}
              follow={followPlayer}
              onFollow={setFollowPlayer}
              onShowRecords={batch && aggregate ? setRecordsSelection : undefined}
              onOpenInside={batch && aggregate ? openInside : undefined}
              onClose={() => setPanel(null)}
            />
          )}
          {batch && aggregate && flowGraph && (
            <div hidden={!!playing}>
              <TracePopulation
                batch={batch}
                aggregate={aggregate}
                graph={flowGraph}
                bundles={bundles}
                ruleSets={ruleSets}
                revision={revision}
                onShowRecords={setRecordsSelection}
                onJumpToNode={reveal}
                hideSankey={bare}
                sankeyFocus={sankeyFocus}
              />
            </div>
          )}
        </>
      )}
    </>
  );

  const dialogs = (
    <>
      {batch && aggregate && flowGraph && recordsSelection && (
        <RecordsDialog
          batch={batch}
          aggregate={aggregate}
          graph={flowGraph}
          selection={recordsSelection}
          onPlay={playRecord}
          onSaveScenarios={batch.moduleId && batch.stepId ? (records) => {
            setScenarioSave({ records, from: recordsSelection });
            setRecordsSelection(null);
          } : undefined}
          onClose={() => setRecordsSelection(null)}
        />
      )}
      {batch && scenarioSave && (
        <TraceScenarioSave
          batch={batch}
          records={scenarioSave.records}
          onClose={() => {
            setRecordsSelection(scenarioSave.from);
            setScenarioSave(null);
          }}
        />
      )}
    </>
  );

  if (bare) {
    return (
      <div className="trace-bench trace-bench--bare">
        {body}
        {dialogs}
      </div>
    );
  }

  return (
    <Card className="trace-bench">
      <CardHeader
        actions={(
          <>
            {onOpenFlowPage && (
              <Button variant="tertiary" size="small" onClick={onOpenFlowPage}>
                Open on the flow page
              </Button>
            )}
            <Button variant="tertiary" size="small" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
              {open ? 'Hide' : 'Show'}
            </Button>
          </>
        )}
      >
        <div className="trace-panel__header">
          <h2>{batch ? 'Paths on the decision' : 'Path on the decision'}</h2>
          {trace && <Badge variant="default">Revision {revision}</Badge>}
        </div>
      </CardHeader>
      <div id={bodyId} hidden={!open}>
        <CardBody>
          {body}
        </CardBody>
      </div>

      {dialogs}
    </Card>
  );
};

export default TraceWorkbench;
