// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A traced batch as a Sankey on the batch results, in place of the table:
 * the Sankey views, with any record played through the view shown. A node
 * or link lists its records; playing one steps it along its way with the
 * same player as the flow diagram, its band drawn up to where it has got.
 *
 * Loaded on its own (React.lazy), with the rest of the trace views.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../common';
import type { TraceAggregate } from '../../utils/trace/aggregate';
import type { TraceBatch, TraceRun } from '../../utils/trace/playerStore';
import type { FlowGraph } from '../../utils/trace/replay';
import TraceSankey from './TraceSankey';
import TracePlayer from './TracePlayer';
import RecordsDialog from './RecordsDialog';
import { outcomeChoicesOf, type RecordSelection } from './TracePopulation';
import type { SankeyHighlight } from './SankeyDiagram';
import { useCoverageRuleSets, useTracePlayback } from './useTraceViews';

interface BatchSankeyProps {
  batch: TraceBatch;
  aggregate: TraceAggregate;
  /** The decision revision's graph the records were replayed on. */
  graph: FlowGraph;
  /** Asks for "Inside a rule set" on this rule set; a new seq asks again. */
  focus?: { ruleSetId: string; seq: number } | null;
}

interface Playing {
  /** Record positions in the list it was opened from, and the one played. */
  list: number[];
  pos: number;
  /** The flow node the player starts at. */
  nodeId: string | null;
  from: RecordSelection | null;
  /** A new number for every play asked for: the player takes the focus. */
  focusSeq: number;
}

export const BatchSankey: React.FC<BatchSankeyProps> = ({ batch, aggregate, graph, focus = null }) => {
  const { ruleSets, bundles } = useCoverageRuleSets(graph, true);
  const outcomes = useMemo(() => outcomeChoicesOf(batch).map(([name]) => name), [batch]);
  const [selection, setSelection] = useState<RecordSelection | null>(null);
  const [playing, setPlaying] = useState<Playing | null>(null);
  const focusSeq = useRef(0);
  useEffect(() => {
    setPlaying(null);
    setSelection(null);
  }, [batch]);

  const record = playing ? playing.list[playing.pos] : null;
  const rec = record !== null ? batch.records[record] : null;
  const run = useMemo<TraceRun | null>(
    () =>
      rec?.outputs
        ? {
            key: '', sourceURI: batch.sourceURI, decisionId: batch.decisionId,
            moduleName: `${batch.moduleName}, row ${rec.row}`, at: batch.at, inputs: rec.inputs, outputs: rec.outputs,
          }
        : null,
    [batch, rec],
  );
  const { replayResult, frames } = useTracePlayback(run?.outputs ?? null, graph);
  const [index, setIndex] = useState(0);
  // A record opened from a node starts at that node.
  useEffect(() => {
    if (!playing) return;
    const at = playing.nodeId ? frames.findIndex((f) => f.nodeId === playing.nodeId) : -1;
    setIndex(at >= 0 ? at : 0);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps -- only another record moves the player; new frames of the same one keep its place
  const last = frames.length - 1;
  const frame = frames.length > 0 ? frames[Math.min(index, last)] : null;

  const highlight = useMemo<SankeyHighlight | null>(
    () => (record !== null && frame ? { record, visited: frame.visited, done: index >= last } : null),
    [record, frame, index, last],
  );

  const play = useCallback((r: number, list: number[], nodeId: string | null) => {
    setPlaying({ list, pos: Math.max(0, list.indexOf(r)), nodeId, from: selection, focusSeq: ++focusSeq.current });
    setSelection(null);
  }, [selection]);

  const backToRecords = useCallback(() => {
    setSelection(playing?.from ?? null);
    setPlaying(null);
  }, [playing]);

  return (
    <div className={`batch-sankey${playing ? ' batch-sankey--playing' : ''}`}>
      <div className="batch-sankey__main" role="group" aria-label="Sankey of the rows" tabIndex={-1} data-trace-view>
        <TraceSankey
          batch={batch}
          aggregate={aggregate}
          graph={graph}
          bundles={bundles}
          ruleSets={ruleSets}
          outcomes={outcomes}
          onSelect={(s) => setSelection({ kind: 'records', ...s })}
          highlight={highlight}
          focus={focus}
        />
        <p className="trace-pop__hint">
          Select a node or a link to list its rows, and play one from the list to follow it through the view.
        </p>
        <div>
          <Button variant="tertiary" size="small" onClick={() => setSelection({ kind: 'path', index: -1 })}>
            Play a row…
          </Button>
        </div>
      </div>
      {playing && run && replayResult && frames.length > 0 && rec && (
        <aside className="batch-sankey__player" aria-label={`Row ${rec.row} played through the Sankey`}>
          <TracePlayer
            run={run}
            frames={frames}
            status={replayResult.status}
            index={Math.min(index, last)}
            onIndex={(i) => setIndex(Math.max(0, Math.min(i, last)))}
            onClose={backToRecords}
            closeLabel={playing.from ? 'Back to the list' : 'Stop playing'}
            focusRequest={playing.focusSeq}
            strip={{
              label: `Row ${rec.row}${rec.label ? ` (${rec.label})` : ''} · ${playing.pos + 1} of ${playing.list.length}`,
              onPrevious: playing.pos > 0 ? () => setPlaying({ ...playing, pos: playing.pos - 1, nodeId: null }) : undefined,
              onNext: playing.pos < playing.list.length - 1 ? () => setPlaying({ ...playing, pos: playing.pos + 1, nodeId: null }) : undefined,
            }}
          />
        </aside>
      )}
      {selection && (
        <RecordsDialog
          batch={batch}
          aggregate={aggregate}
          graph={graph}
          selection={selection}
          onPlay={play}
          onClose={() => setSelection(null)}
        />
      )}
    </div>
  );
};

export default BatchSankey;
